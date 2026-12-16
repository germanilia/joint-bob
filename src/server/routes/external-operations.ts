import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getClusterNode } from "../../cluster.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { resolveDataDirectory } from "../../data-directory.js";
import { relayTransportOf } from "../../relay/stream.js";
import { listWebhooks, WebhookError, webhookInputSchema, type Webhook } from "../../webhooks.js";
import {
  automationRevision, digest, editReplay, editSchema, executionQuery, externalAutomation, externalAutomationForEdit,
  externalChanges, externalExecutions, externalStatistics, grantsSchema, recordExternalChange, type ExternalGrant,
} from "../external-automation-data.js";

export const externalOperations = Router();
const project = "/projects/:projectId";

async function grantFor(request: Request): Promise<ExternalGrant> {
  const file = process.env.JOINT_BOB_EXTERNAL_API_GRANTS_FILE;
  if (!file || relayTransportOf(request.socket)) throw new WebhookError(404, "Not found");
  const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(request.header("Authorization") ?? "");
  if (!bearer) throw new WebhookError(401, "Unauthorized");
  const candidate = Buffer.from(digest(bearer[1]), "hex");
  const grants = grantsSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!grants.success) throw new WebhookError(503, "External API grants are misconfigured");
  const grant = grants.data.find(entry => timingSafeEqual(Buffer.from(entry.sha256, "hex"), candidate));
  if (!grant) throw new WebhookError(401, "Unauthorized");
  if (request.params.projectId && grant.projectId !== request.params.projectId) throw new WebhookError(404, "Project not found");
  return grant;
}

function requireScope(grant: ExternalGrant, scope: ExternalGrant["scopes"][number]): void {
  if (!grant.scopes.includes(scope)) throw new WebhookError(403, "Insufficient grant permissions");
}

function route(operation: (request: Request, grant: ExternalGrant) => Promise<unknown>) {
  return async (request: Request, response: Response, next: (error?: unknown) => void) => {
    try {
      response.json(await operation(request, await grantFor(request)));
    } catch (error) {
      if (error instanceof WebhookError) {
        response.status(error.statusCode).json({ error: error.message });
      } else if (error instanceof z.ZodError) {
        response.status(400).json({ error: "Invalid external API input" });
      } else {
        next(error);
      }
    }
  };
}

externalOperations.get("/projects", route(async (_request, grant) => ({ projects: [{ id: grant.projectId }] })));
externalOperations.get(project + "/automations", route(async (_request, grant) => {
  requireScope(grant, "automations:read");
  const db = await clusterV2Database();
  const automations = listWebhooks(db).filter(hook => hook.target.projectId === grant.projectId && !hook.reply);
  return { automations: automations.map(hook => externalAutomation(grant, hook)), automationChanges: externalChanges(db, grant.projectId) };
}));
externalOperations.get(project + "/automations/:automationId", route(async (request, grant) => {
  requireScope(grant, "automations:read");
  return { automation: externalAutomation(grant, externalAutomationForEdit(await clusterV2Database(), grant, request.params.automationId)) };
}));
externalOperations.get(project + "/executions", route(async (request, grant) => {
  requireScope(grant, "executions:read");
  return externalExecutions(await clusterV2Database(), grant, executionQuery.parse(request.query));
}));
externalOperations.get(project + "/statistics", route(async (_request, grant) => {
  requireScope(grant, "executions:read");
  return externalStatistics(await clusterV2Database(), grant.projectId);
}));
externalOperations.get(project + "/changes", route(async (_request, grant) => {
  requireScope(grant, "automations:read");
  return { automationChanges: externalChanges(await clusterV2Database(), grant.projectId) };
}));

// A local collector may publish additional project data to a file named by the node administrator.
externalOperations.get(project + "/snapshot", route(async (_request, grant) => {
  requireScope(grant, "snapshot:read");
  if (!grant.snapshotFile) throw new WebhookError(404, "No project snapshot is configured");
  const snapshot = JSON.parse(await readFile(grant.snapshotFile, "utf8"));
  snapshot.automations = [];
  snapshot.automationRuns = [];
  snapshot.automationChanges = [];
  snapshot.pendingChanges = [];
  snapshot.attention = snapshot.attention.filter((item: { kind: string }) =>
    item.kind !== "automation-failed" && item.kind !== "stuck");
  return snapshot;
}));
externalOperations.get("/system/health", route(async (_request, grant) => {
  requireScope(grant, "machine:read");
  const disk = await statfs(resolveDataDirectory());
  const [load1, load5, load15] = loadavg();
  return {
    load1, load5, load15, cpus: cpus().length, memoryTotalGb: Math.round(totalmem() / 1e8) / 10,
    memoryUsedPercent: Math.round(100 * (1 - freemem() / totalmem())),
    diskUsedPercent: Math.round(100 * (1 - disk.bavail / disk.blocks)),
  };
}));

externalOperations.patch(project + "/automations/:automationId", route(async (request, grant) => {
  const edit = editSchema.parse(request.body);
  if (edit.enabled !== undefined) requireScope(grant, "automations:toggle");
  if (edit.instructions !== undefined) requireScope(grant, "instructions:write");
  const key = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/).parse(request.header("Idempotency-Key"));
  const expected = /^"([a-f0-9]{64})"$/.exec(request.header("If-Match") ?? "")?.[1];
  if (!expected) throw new WebhookError(428, "A revision is required in If-Match");
  const id = request.params.automationId;
  const db = await clusterV2Database();
  const node = await getClusterNode();
  const check = () => {
    const hook = externalAutomationForEdit(db, grant, id);
    if (hook.ownerNodeId && hook.ownerNodeId !== node.id) throw new WebhookError(409, "Automation is owned by another machine");
    if (edit.instructions !== undefined && hook.executionMode !== "agent") {
      throw new WebhookError(422, "Only AI-agent instructions can be edited");
    }
    if (automationRevision(hook) !== expected) throw new WebhookError(412, "Automation changed. Refresh before editing.");
    return hook;
  };
  const fingerprint = digest(JSON.stringify({ id, expected, edit }));
  const replay = editReplay(db, grant, key, fingerprint);
  if (replay) return replay;
  const hook = check();
  const input = webhookInputSchema.parse({
    ...Object.fromEntries(Object.keys(webhookInputSchema.shape).map(field => [field, hook[field as keyof Webhook]])),
    context: edit.instructions ?? hook.context,
    enabled: edit.enabled ?? hook.enabled,
  });
  const { updateAutomationFromExternal } = await import("./automations.js");
  const requestedAt = new Date().toISOString();
  let result: ReturnType<typeof recordExternalChange> | undefined;
  await updateAutomationFromExternal(id, input, persist => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const concurrent = editReplay(db, grant, key, fingerprint);
      if (concurrent) {
        result = concurrent;
        db.exec("COMMIT");
        return undefined;
      }
      check();
      const saved = persist();
      result = recordExternalChange(db, grant, key, fingerprint, edit, randomUUID(), requestedAt, saved);
      db.exec("COMMIT");
      return saved;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
  if (!result) throw new Error("External edit did not return a result");
  return result;
}));

externalOperations.use((_request, response) => { response.status(404).json({ error: "Not found" }); });
