import type { Request, Response } from "express";
import { z } from "zod";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { validateProjectSecretAccounts } from "../../secrets.js";
import { getProject } from "../../store.js";
import type { ProjectRecord } from "../../types.js";
import type { AuthSession } from "../../auth.js";
import {
  aidlcProjectBindingsSchema,
  describeAidlcAutomations,
  desiredAidlcAutomations,
  getProjectAidlcBindings,
  listManagedAidlcAutomations,
  reconcileProjectAidlcAutomations,
  setProjectAidlcBindings,
  type AidlcAutomationCommands,
} from "../../aidlc/automations.js";
import { classifyAidlcWork } from "../../aidlc/classify.js";
import {
  buildAidlcConversationPrompt,
  buildHandoffIssuePayload,
} from "../../aidlc/launch.js";
import {
  AidlcRepoError,
  applyAidlcRepoPlan,
  buildAidlcRepoPlan,
  detectLegacyAidlc,
  readProjectAidlcConfig,
  retiredAidlcWorkflows,
} from "../../aidlc/repo-files.js";
import {
  AIDLC_ROLE_IDS,
  AIDLC_WORK_TYPE_IDS,
  aidlcCatalog,
  aidlcConfigSchema,
  recommendedAidlcConfig,
} from "../../aidlc/schema.js";
import { sendError } from "../http-auth.js";
import { assertProjectEditable, projectView } from "../projects.js";
import { broadcastToProject, projectAudience } from "../realtime.js";
import { app } from "../state.js";
import { defaultAutomationEngine } from "../webhooks.js";
import { runAutomationCommand } from "./automations.js";

const previewSchema = z.object({
  config: aidlcConfigSchema,
  bindings: aidlcProjectBindingsSchema.optional(),
  replaceLegacy: z.boolean().default(false),
}).strict();

const applySchema = z.object({
  config: aidlcConfigSchema,
  bindings: aidlcProjectBindingsSchema.optional(),
  replaceLegacy: z.boolean().default(false),
  commit: z.boolean().default(true),
}).strict();

const suggestSchema = z.object({
  initialSpecs: z.string().max(40_000).default(""),
}).strict();

const concreteWorkTypeSchema = z.enum(["feature", "bugfix", "hotfix", "refactor", "infra", "security_patch"]);

const launchPromptSchema = z.object({
  workType: z.enum(AIDLC_WORK_TYPE_IDS).default("auto"),
  roles: z.union([z.literal("auto"), z.array(z.enum(AIDLC_ROLE_IDS)).min(1)]).default("auto"),
  initialSpecs: z.string().max(40_000).default(""),
  suggestion: z.object({
    workType: concreteWorkTypeSchema,
    roles: z.array(z.enum(AIDLC_ROLE_IDS)).min(1),
    reason: z.string().max(1_000),
  }).strict().optional(),
}).strict();

const handoffSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(20_000),
  workType: concreteWorkTypeSchema,
  roles: z.array(z.enum(AIDLC_ROLE_IDS)).min(1),
  artifactPaths: z.array(z.string().trim().min(1).max(400)).max(50).default([]),
  userFacing: z.boolean().optional(),
  securityRelated: z.boolean().optional(),
}).strict();

/** The same create, change and delete as the Automations screen, on this machine. */
const automationCommands: AidlcAutomationCommands = {
  async create(input) {
    const saved = await runAutomationCommand(undefined, { action: "create", input }) as { automation: { id: string }; secret: string | null };
    return { id: saved.automation.id, secret: saved.secret };
  },
  async update(id, input) { await runAutomationCommand(undefined, { action: "update", id, input }); },
  async remove(id) { await runAutomationCommand(undefined, { action: "delete", id }); },
};

/** Saving creates webhooks and writes into the repository, so it needs what both of those need. Sends the refusal itself. */
async function mayConfigure(project: ProjectRecord, request: Request, response: Response): Promise<boolean> {
  const session = response.locals.authSession as AuthSession | undefined;
  if (!response.locals.machineAuth && session?.isRemoteLogin === true) {
    sendError(response, 403, "AI-DLC is set up on the machine you sign in at home");
    return false;
  }
  // The automations live on one machine; a second one saving would run every job twice.
  if ((await projectView(project)).locallyOwned === false) {
    sendError(response, 409, "Set up AI-DLC on the machine that owns this project");
    return false;
  }
  await assertProjectEditable(project);
  return true;
}

/** Settings the wizard sent that are not complete yet: answered with what is missing. Sends the refusal itself. */
function refusedSettings(error: unknown, response: Response): boolean {
  if (!(error instanceof z.ZodError)) return false;
  sendError(response, 400, error.issues[0].message);
  return true;
}

/** Only what the wizard shows: an automation's address and sender list stay out. */
function managedSummary(automations: ReturnType<typeof listManagedAidlcAutomations>) {
  return automations.map(({ slotKey, webhookId, webhook }) => ({ slotKey, webhookId, webhook: { enabled: webhook.enabled } }));
}

async function saveAutomations(project: ProjectRecord, config: z.infer<typeof aidlcConfigSchema>) {
  const db = await clusterV2Database();
  const reconcile = await reconcileProjectAidlcAutomations(db, project, config, automationCommands);
  broadcastToProject(project.id, { type: "aidlcChanged", projectId: project.id });
  return {
    reconcile: { createdCount: reconcile.created.length, updatedCount: reconcile.updated.length, deletedCount: reconcile.deleted.length, newAddresses: reconcile.newAddresses },
    managedAutomations: managedSummary(reconcile.automations),
  };
}

app.get("/api/aidlc/catalog", (_request, response) => {
  response.json(aidlcCatalog());
});

app.get("/api/projects/:projectId/aidlc", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const [config, legacyPaths, db] = await Promise.all([
      readProjectAidlcConfig(project.path),
      detectLegacyAidlc(project.path),
      clusterV2Database(),
    ]);
    const bindings = getProjectAidlcBindings(db, project.id);
    const managedAutomations = listManagedAidlcAutomations(db, project.id);
    response.json({
      enabled: Boolean(config),
      config: config ?? recommendedAidlcConfig(),
      legacyDetected: legacyPaths.length > 0,
      legacyPaths,
      bindings,
      managedAutomations: managedSummary(managedAutomations),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/preview", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const body = previewSchema.parse(request.body);
    const legacyPaths = body.replaceLegacy ? await detectLegacyAidlc(project.path) : [];
    const bindings = body.bindings ?? getProjectAidlcBindings(await clusterV2Database(), project.id);
    const plan = buildAidlcRepoPlan(body.config, legacyPaths, body.replaceLegacy);
    const retired = await retiredAidlcWorkflows(project.path, body.config);
    response.json({
      filesToWrite: plan.filesToWrite.map(({ path: filePath, summary }) => ({ path: filePath, summary })),
      pathsToDelete: [...plan.pathsToDelete, ...retired],
      automationsCount: desiredAidlcAutomations(project, body.config, bindings).length,
      automations: describeAidlcAutomations(project, body.config, bindings),
    });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/apply", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const body = applySchema.parse(request.body);
    const db = await clusterV2Database();
    // Everything that could refuse an automation is checked before the repository is touched.
    const requested = body.bindings ?? getProjectAidlcBindings(db, project.id);
    const desired = desiredAidlcAutomations(project, body.config, requested);
    for (const { input } of desired) validateProjectSecretAccounts(project.id, input.secretAccountIds);
    if (desired.length) defaultAutomationEngine();
    const repo = await applyAidlcRepoPlan(project.path, body.config, { replaceLegacy: body.replaceLegacy, commit: body.commit });
    const bindings = body.bindings ? setProjectAidlcBindings(db, project.id, body.bindings) : requested;
    const saved = await saveAutomations(project, body.config);
    (await projectAudience(project.id))({ type: "projectsChanged" });
    response.json({ enabled: true, config: body.config, bindings, repo, ...saved });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    if (error instanceof AidlcRepoError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/sync", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const config = await readProjectAidlcConfig(project.path);
    if (!config) { sendError(response, 404, "AI-DLC is not configured in this project repository"); return; }
    const bindings = getProjectAidlcBindings(await clusterV2Database(), project.id);
    response.json({ enabled: true, config, bindings, ...await saveAutomations(project, config) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/suggest", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const config = (await readProjectAidlcConfig(project.path)) ?? recommendedAidlcConfig();
    const { initialSpecs } = suggestSchema.parse(request.body);
    response.json(await classifyAidlcWork(initialSpecs, config));
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/launch-prompt", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const config = await readProjectAidlcConfig(project.path);
    if (!config) { sendError(response, 404, "AI-DLC is not enabled for this project"); return; }
    const launch = launchPromptSchema.parse(request.body);
    // The dialog sends the suggestion it showed, so the conversation starts with the same one.
    const suggestion = launch.suggestion ?? await classifyAidlcWork(launch.initialSpecs, config);
    const prompt = buildAidlcConversationPrompt(launch, config, suggestion);
    response.json({ prompt, suggestion });
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/handoff", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const config = await readProjectAidlcConfig(project.path);
    if (!config) { sendError(response, 404, "AI-DLC is not enabled for this project"); return; }
    const body = handoffSchema.parse(request.body);
    try {
      const payload = await buildHandoffIssuePayload(project.path, body, config);
      response.json({ payload });
    } catch (error) {
      sendError(response, 400, error instanceof Error ? error.message : String(error));
    }
  } catch (error) {
    next(error);
  }
});
