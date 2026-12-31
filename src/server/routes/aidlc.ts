import type { Request, Response } from "express";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { listSecretAccounts, validateProjectSecretAccounts } from "../../secrets.js";
import { getProject } from "../../store.js";
import type { ProjectRecord } from "../../types.js";
import type { AuthSession } from "../../auth.js";
import {
  aidlcProjectBindingsSchema,
  describeAidlcAutomations,
  desiredAidlcAutomations,
  doneByExisting,
  getProjectAidlcBindings,
  notificationsSchema,
  automationChanges,
  type AidlcProjectBindings,
  listManagedAidlcAutomations,
  reconcileProjectAidlcAutomations,
  setManagedHooks,
  setProjectAidlcBindings,
  type AidlcAutomationCommands,
} from "../../aidlc/automations.js";
import { classifyAidlcWork } from "../../aidlc/classify.js";
import { matchJobs, type ExistingAutomation } from "../../aidlc/existing.js";
import { AidlcStageChoiceError, catalog, chosenStages, stageChoices } from "../../aidlc/stages.js";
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
  AIDLC_AUTOMATION_SLOTS,
  AIDLC_ROLE_IDS,
  AIDLC_WORK_TYPE_IDS,
  aidlcCatalog,
  aidlcConfigSchema,
  recommendedAidlcConfig,
} from "../../aidlc/schema.js";
import { hasAssessment } from "../../aidlc/assessment.js";
import { getClusterNode } from "../../cluster.js";
import { requireAdmin } from "../admin.js";
import { aidlcSettings, aidlcSettingsSchema, recommendedDefaults } from "../../aidlc/settings.js";
import { fullAutoAgent } from "../../background-agent.js";
import { save, settingsDatabase } from "../../settings-store.js";
import { publishSystemAiSettings } from "../../system-ai-replication.js";
import { automaticReader, readerModelSchema, intakeState, readIntake, startIntake } from "../aidlc-intake.js";
import { FRAMEWORK_VERSION, frameworkStatus, frameworkWorking, pinFramework, updateFramework } from "../aidlc-framework.js";
import { connectAutomation, connectSavedAutomations, planWebhooks, removeHooks, whyNotConnectable, gitlabServer, serverProblems, suggestedCodeHost } from "../aidlc-hooks.js";
import { listProjectAutomations } from "../automation-peers.js";
import { listRuntimePeers } from "../runtime-peers.js";
import { sendError } from "../http-auth.js";
import { assertProjectEditable, projectView } from "../projects.js";
import { broadcastToProject, projectAudience } from "../realtime.js";
import { ProjectWorktreeError } from "../../project-worktrees.js";
import { AidlcWorkspaceError, openWorkspaceConversation, workspaceMembers, workspaceOrchestrator } from "../aidlc-workspace.js";
import { isHarnessId, type HarnessId } from "../../types.js";
import { app } from "../state.js";
import { defaultAutomationEngine } from "../webhooks.js";
import { runAutomationCommand } from "./automations.js";

const previewSchema = z.object({
  config: aidlcConfigSchema,
  bindings: aidlcProjectBindingsSchema.optional(),
  replaceLegacy: z.boolean().default(false),
}).strict();

const planSchema = previewSchema.extend({ connect: z.boolean().default(false) });

/** What an update is compared by, with the words the plan uses for it. */
const COMPARED: Array<[string, string]> = [
  ["name", "name"], ["description", "description"], ["context", "instructions"], ["trigger", "what starts it"], ["schedule", "schedule"],
  ["secretAccountIds", "accounts"], ["target", "agent"], ["maxConcurrent", "how many run at once"],
];

const applySchema = z.object({
  config: aidlcConfigSchema,
  bindings: aidlcProjectBindingsSchema.optional(),
  replaceLegacy: z.boolean().default(false),
  commit: z.boolean().default(true),
  /** Create the webhooks at GitHub or GitLab for the addresses this save makes. */
  connect: z.boolean().default(false),
}).strict();

const suggestSchema = z.object({
  initialSpecs: z.string().max(40_000).default(""),
}).strict();

const concreteWorkTypeSchema = z.enum(["feature", "bugfix", "hotfix", "refactor", "infra", "security_patch", "poc"]);

const launchPromptSchema = z.object({
  /** Stages the person ticked themselves, instead of the ones AWS's matrix marks for the work type. */
  stages: z.array(z.string().min(1).max(60)).max(200).optional(),
  workType: z.enum(AIDLC_WORK_TYPE_IDS).default("auto"),
  roles: z.union([z.literal("auto"), z.array(z.enum(AIDLC_ROLE_IDS)).min(1)]).default("auto"),
  initialSpecs: z.string().max(40_000).default(""),
  /** A conversation in an orchestrator project: the workspace projects it works on. */
  workspace: z.object({ sessionId: z.string().uuid(), engine: z.string().refine(isHarnessId, "Unknown harness"), title: z.string().trim().max(200), projectIds: z.array(z.string().min(1).max(64)).min(1).max(20) }).strict().optional(),
  suggestion: z.object({
    workType: concreteWorkTypeSchema,
    roles: z.array(z.enum(AIDLC_ROLE_IDS)).min(1),
    reason: z.string().max(1_000),
  }).strict().optional(),
}).strict();

const handoffSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(20_000),
  // A PoC is a demo: it is never handed to the automations that deliver code.
  workType: concreteWorkTypeSchema.exclude(["poc"]),
  roles: z.array(z.enum(AIDLC_ROLE_IDS)).min(1),
  artifactPaths: z.array(z.string().trim().min(1).max(400)).max(50).default([]),
  userFacing: z.boolean().optional(),
  securityRelated: z.boolean().optional(),
}).strict();

/** The same create, change and delete as the Automations screen, on this machine. Webhooks the person has to remove go in `leftovers`. */
function automationCommands(project: ProjectRecord, leftovers: string[]): AidlcAutomationCommands {
  return {
    async create(input) {
      const saved = await runAutomationCommand(undefined, { action: "create", input }) as { automation: { id: string }; secret: string | null };
      return { id: saved.automation.id, secret: saved.secret };
    },
    async update(id, input) {
      const saved = await runAutomationCommand(undefined, { action: "update", id, input }) as { secret: string | null };
      return { secret: saved.secret };
    },
    async remove(id) { await runAutomationCommand(undefined, { action: "delete", id }); },
    async disconnect(hooks) { leftovers.push(...await removeHooks(project, hooks)); },
  };
}

async function regenerate(id: string): Promise<string> {
  return (await runAutomationCommand(undefined, { action: "regenerate", id }) as { secret: string }).secret;
}

/** Saving creates webhooks and writes into the repository, so it needs what both of those need. Sends the refusal itself. */
export async function mayConfigure(project: ProjectRecord, request: Request, response: Response): Promise<boolean> {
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
  return automations.map(({ slotKey, webhookId, webhook, hooks }) => ({
    slotKey, webhookId, webhook: { enabled: webhook.enabled, trigger: webhook.trigger },
    connectedTo: hooks.map((hook) => hook.repository),
  }));
}

async function saveAutomations(project: ProjectRecord, config: z.infer<typeof aidlcConfigSchema>, connect: boolean) {
  const db = await clusterV2Database();
  const leftovers: string[] = [];
  const commands = automationCommands(project, leftovers);
  const reconcile = await reconcileProjectAidlcAutomations(db, project, config, commands);
  broadcastToProject(project.id, { type: "aidlcChanged", projectId: project.id });
  const { connections, failed } = await connectSavedAutomations(project, config, getProjectAidlcBindings(db, project.id), reconcile, connect, { ...commands, regenerate });
  return {
    reconcile: { createdCount: reconcile.created.length, updatedCount: reconcile.updated.length, deletedCount: reconcile.deleted.length },
    connections,
    leftovers,
    failed: [...reconcile.failed, ...failed],
    managedAutomations: managedSummary(listManagedAidlcAutomations(db, project.id)),
  };
}

app.get("/api/aidlc/settings", requireAdmin, async (_request, response, next) => {
  try {
    const { harnessId, provider, modelId } = await fullAutoAgent();
    response.json({ settings: aidlcSettings(), recommended: recommendedDefaults(), fullAuto: { harnessId, provider, modelId } });
  } catch (error) {
    next(error);
  }
});

app.put("/api/aidlc/settings", requireAdmin, async (request, response, next) => {
  try {
    const parsed = aidlcSettingsSchema.safeParse(request.body);
    if (!parsed.success) { sendError(response, 400, parsed.error.issues.map((issue) => issue.message).join(", ")); return; }
    save(settingsDatabase(), "aidlc", JSON.stringify(parsed.data));
    await publishSystemAiSettings(["aidlc"]);
    response.json({ settings: parsed.data });
  } catch (error) {
    next(error);
  }
});

app.get("/api/aidlc/catalog", (_request, response) => {
  response.json(aidlcCatalog());
});

/** The recommended settings, with code and tasks where the project's own remote is. */
async function firstConfig(project: ProjectRecord) {
  let recommended = recommendedAidlcConfig();
  const { defaults } = aidlcSettings();
  if (defaults) {
    const { autoUpdate, ...rest } = defaults;
    recommended = { ...recommended, ...rest, upstream: { ...recommended.upstream, autoUpdate } };
  }
  // A project of a workspace's AI-DLC starts from how the workspace works; its tools and modules stay its own.
  const orchestrator = await workspaceOrchestrator(project.type ?? "personal");
  if (orchestrator && (await workspaceMembers(orchestrator)).some((member) => member.id === project.id)) {
    const { rolesPool, enabledScopes, defaultDepth, allowSkipPerConversation, mergePolicy, labels } = (await readProjectAidlcConfig(orchestrator.path))!;
    recommended = { ...recommended, rolesPool, enabledScopes, defaultDepth, allowSkipPerConversation, mergePolicy, labels };
  }
  const provider = await suggestedCodeHost(project);
  return { ...recommended, connections: { ...recommended.connections, code: { ...recommended.connections.code, provider }, tasks: { ...recommended.connections.tasks, provider } } };
}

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
      config: config ?? await firstConfig(project),
      // In a project that is set up these are the framework it uses, not leftovers to delete.
      legacyDetected: !config && legacyPaths.length > 0,
      legacyPaths: config ? [] : legacyPaths,
      bindings,
      managedAutomations: managedSummary(managedAutomations),
      // The address is not a secret, and the person must see which server each account signs in to.
      gitlabServers: Object.fromEntries((await listSecretAccounts()).filter((account) => account.provider === "gitlab")
        .flatMap((account) => { const server = gitlabServer(account.id); return server ? [[account.id, server]] : []; })),
    });
  } catch (error) {
    next(error);
  }
});

const frameworkActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("update") }).strict(),
  z.object({ action: z.literal("pin"), version: z.string().trim().regex(FRAMEWORK_VERSION, "Fill in a version such as 2.12.0") }).strict(),
  z.object({ action: z.literal("unpin") }).strict(),
]);

app.get("/api/projects/:projectId/aidlc/framework", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    // While AWS's tool replaces itself its answers mean nothing.
    response.json(frameworkWorking() ? { working: true } : await frameworkStatus(project));
  } catch (error) {
    next(error);
  }
});

/**
 * Starts installing, updating, pinning or unpinning AWS's framework; it is not part of saving the settings. The
 * download can take minutes, longer than a relay keeps a request open, so the result is read with GET.
 */
app.post("/api/projects/:projectId/aidlc/framework", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const wanted = frameworkActionSchema.parse(request.body);
    if (frameworkWorking()) { sendError(response, 409, "AI-DLC is being changed already. Wait until that is done"); return; }
    const work = wanted.action === "update" ? updateFramework() : pinFramework(project, wanted.action === "pin" ? wanted.version : null);
    // The status keeps the reason for the person.
    work.catch((error) => console.warn("AI-DLC framework change failed", error));
    response.status(202).json({ working: true });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    next(error);
  }
});

/** Every automation of the project that AI-DLC did not create, on every machine, so none is duplicated or disturbed. */
async function otherAutomations(project: ProjectRecord) {
  const [{ automations, errors }, db] = await Promise.all([listProjectAutomations(project.id), clusterV2Database()]);
  const own = new Set(listManagedAidlcAutomations(db, project.id).map((item) => item.webhookId));
  return { others: [...new Map(automations.filter((item) => !own.has(item.id)).map((item) => [item.id, item])).values()], errors };
}

app.get("/api/projects/:projectId/aidlc/existing", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const [{ others, errors }, local, peers] = await Promise.all([otherAutomations(project), getClusterNode(), listRuntimePeers(project.id)]);
    const nodeNames = new Map([[local.id, local.name], ...peers.map((peer) => [peer.id, peer.name] as const)]);
    const { matches, byName } = await matchJobs(others);
    const existing: ExistingAutomation[] = others.map((item) => ({
      id: item.id, nodeId: item.nodeId, nodeName: nodeNames.get(item.nodeId) ?? "another machine", name: item.name, description: item.description ?? "", instructions: item.context,
      trigger: item.trigger, schedule: item.schedule, enabled: item.enabled, suggestedSlot: matches.get(item.id)!.slotKey, confidence: matches.get(item.id)!.confidence,
    }));
    response.json({ existing, byName, errors: errors.map(({ nodeId, error }) => `${nodeNames.get(nodeId) ?? "A machine"}: ${error}`) });
  } catch (error) {
    next(error);
  }
});

const intakeSchema = z.object({ text: z.string().trim().min(1, "Write something to read first").max(20_000), model: readerModelSchema.optional() }).strict();

/** Who would read the person's text if they pick nobody, for the picker to show. */
app.get("/api/projects/:projectId/aidlc/reader", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    try {
      const { harnessId, provider, modelId, fullAuto } = await automaticReader();
      response.json({ automatic: { harnessId, provider, modelId }, fullAuto });
    } catch (error) {
      // A summary writer that cannot run here must not take the picker away with it.
      console.warn("AI-DLC has no automatic model to read with", error instanceof Error ? error.message : error);
      response.json({ automatic: null });
    }
  } catch (error) {
    next(error);
  }
});

/** Starts reading the person's intake into wizard answers; the result is read with GET. */
app.post("/api/projects/:projectId/aidlc/intake", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const { text, model } = intakeSchema.parse(request.body);
    startIntake(project.id, async () => readIntake(project, text, (await otherAutomations(project)).others, await firstConfig(project), model));
    response.status(202).json({ working: true });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    next(error);
  }
});

app.get("/api/projects/:projectId/aidlc/intake", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const reading = intakeState(project.id);
    if (!reading) { sendError(response, 404, "Nothing is being read. Send your text again."); return; }
    response.json(reading);
  } catch (error) {
    next(error);
  }
});

/** Gives one automation a new address and creates the webhooks that call it. The old address stops working. */
app.post("/api/projects/:projectId/aidlc/automations/:slotKey/connect", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const config = await readProjectAidlcConfig(project.path);
    const db = await clusterV2Database();
    const managed = listManagedAidlcAutomations(db, project.id).find((item) => item.slotKey === request.params.slotKey && item.webhook.trigger === "webhook");
    if (!config || !managed) { sendError(response, 404, "Save this automation first"); return; }
    const bindings = getProjectAidlcBindings(db, project.id);
    const slotKey = managed.slotKey as (typeof AIDLC_AUTOMATION_SLOTS)[number];
    // Asked before the old address is replaced, so a refusal changes nothing.
    const refusal = await whyNotConnectable(project, config, bindings, slotKey);
    if (refusal) { sendError(response, 409, `No webhook was created and nothing changed. ${refusal}`); return; }
    const leftovers = await removeHooks(project, managed.hooks);
    setManagedHooks(db, managed.webhookId, [], "");
    const secret = await regenerate(managed.webhookId);
    const connection = await connectAutomation(project, config, bindings, { slotKey, webhookId: managed.webhookId }, secret, true);
    response.json({ connection, leftovers, managedAutomations: managedSummary(listManagedAidlcAutomations(db, project.id)) });
  } catch (error) {
    next(error);
  }
});

/** A notification channel still being filled in must not hide the automations. Saving still refuses it. */
function lookingBody<T>(schema: z.ZodType<T>, raw: unknown): { body: T; missing: string | null } {
  const sent = raw as { bindings?: { notifications?: unknown } };
  const channel = notificationsSchema.safeParse(sent.bindings?.notifications ?? {});
  return channel.success ? { body: schema.parse(sent), missing: null } : { body: schema.parse({ ...sent, bindings: { ...sent.bindings, notifications: undefined } }), missing: channel.error.issues[0].message };
}

/** Everything a save would do, for the person to approve. It changes nothing, here or at the provider. */
async function savePlan(project: ProjectRecord, config: z.infer<typeof aidlcConfigSchema>, bindings: AidlcProjectBindings, replaceLegacy: boolean, connect: boolean) {
  const db = await clusterV2Database();
  const local = !bindings.automate;
  const changes = local ? { save: [], remove: [] } : automationChanges(db, project, config, bindings);
  for (const { input } of changes.save) validateProjectSecretAccounts(project.id, input.secretAccountIds);
  if (changes.save.length) defaultAutomationEngine();
  const ownReviewer = !doneByExisting(bindings, "core.pr_reviewer");
  const legacyPaths = replaceLegacy ? await detectLegacyAidlc(project.path) : [];
  const repo = buildAidlcRepoPlan(config, legacyPaths, replaceLegacy, ownReviewer, local);
  const retired = local ? [] : await retiredAidlcWorkflows(project.path, config, ownReviewer);
  const changed = (existing: Record<string, unknown>, input: Record<string, unknown>) => COMPARED.filter(([key]) => !isDeepStrictEqual(existing[key], input[key])).map(([, label]) => label);
  return {
    local,
    files: { write: repo.filesToWrite.map((file) => file.path), remove: [...repo.pathsToDelete, ...retired] },
    automations: {
      save: changes.save.map(({ spec, existing, input }) => ({
        slotKey: spec.slotKey, name: input.name, trigger: input.trigger, schedule: input.schedule, accountIds: input.secretAccountIds,
        changes: existing ? changed(existing as unknown as Record<string, unknown>, input as unknown as Record<string, unknown>) : null,
      })),
      remove: changes.remove.filter((item) => item.existing).map(({ slotKey, existing }) => ({ slotKey, name: existing!.name })),
    },
    webhooks: local ? { create: [], manual: [], remove: [], keep: [] } : await planWebhooks(project, config, bindings, changes, connect),
    problems: local ? [] : await serverProblems(project, config, bindings),
  };
}

app.post("/api/projects/:projectId/aidlc/plan", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    if (!await mayConfigure(project, request, response)) return;
    const { body, missing } = lookingBody(planSchema, request.body);
    const bindings = body.bindings ?? getProjectAidlcBindings(await clusterV2Database(), project.id);
    response.json({ ...await savePlan(project, body.config, bindings, body.replaceLegacy, body.connect), missing });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    next(error);
  }
});

app.post("/api/projects/:projectId/aidlc/preview", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const { body, missing } = lookingBody(previewSchema, request.body);
    const legacyPaths = body.replaceLegacy ? await detectLegacyAidlc(project.path) : [];
    const bindings = body.bindings ?? getProjectAidlcBindings(await clusterV2Database(), project.id);
    const local = !bindings.automate;
    const plan = buildAidlcRepoPlan(body.config, legacyPaths, body.replaceLegacy, !doneByExisting(bindings, "core.pr_reviewer"), local);
    const retired = local ? [] : await retiredAidlcWorkflows(project.path, body.config, !doneByExisting(bindings, "core.pr_reviewer"));
    response.json({
      filesToWrite: plan.filesToWrite.map(({ path: filePath, summary }) => ({ path: filePath, summary })),
      pathsToDelete: [...plan.pathsToDelete, ...retired],
      automationsCount: local ? 0 : desiredAidlcAutomations(project, body.config, bindings).length,
      automations: local ? [] : describeAidlcAutomations(project, body.config, bindings),
      missing,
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
    if (hasAssessment(project.path)) { sendError(response, 409, "This project is an assessment. Set up software delivery in another project"); return; }
    const db = await clusterV2Database();
    // Everything that could refuse an automation is checked before the repository is touched.
    const requested = body.bindings ?? getProjectAidlcBindings(db, project.id);
    const desired = requested.automate ? desiredAidlcAutomations(project, body.config, requested) : [];
    for (const { input } of desired) validateProjectSecretAccounts(project.id, input.secretAccountIds);
    if (desired.length) defaultAutomationEngine();
    const repo = await applyAidlcRepoPlan(project.path, body.config, { replaceLegacy: body.replaceLegacy, commit: body.commit, ownReviewer: !doneByExisting(requested, "core.pr_reviewer"), local: !requested.automate });
    const bindings = body.bindings ? setProjectAidlcBindings(db, project.id, body.bindings) : requested;
    let saved;
    if (requested.automate) saved = await saveAutomations(project, body.config, body.connect);
    else {
      // Automations an earlier full setup made keep running as they are.
      broadcastToProject(project.id, { type: "aidlcChanged", projectId: project.id });
      saved = { reconcile: { createdCount: 0, updatedCount: 0, deletedCount: 0 }, connections: [], leftovers: [], failed: [], managedAutomations: managedSummary(listManagedAidlcAutomations(db, project.id)) };
    }
    (await projectAudience(project.id))({ type: "projectsChanged" });
    response.json({ enabled: true, config: body.config, bindings, repo, ...saved });
  } catch (error) {
    if (refusedSettings(error, response)) return;
    if (error instanceof AidlcRepoError) { sendError(response, 409, error.message); return; }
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

app.get("/api/projects/:projectId/aidlc/stages", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const data = catalog(project.path);
    response.json(data ? stageChoices(data) : { stages: [], tracks: {} });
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
    const projects = launch.workspace ? await openWorkspaceConversation(project, launch.workspace.projectIds, { ...launch.workspace, engine: launch.workspace.engine as HarnessId }) : [];
    const { automate } = getProjectAidlcBindings(await clusterV2Database(), project.id);
    const data = catalog(project.path);
    const track = launch.workType === "auto" ? suggestion.workType : launch.workType;
    if (launch.stages && !data) { sendError(response, 409, "AWS's AI-DLC is not installed on this machine, so stages cannot be chosen"); return; }
    const chosen = launch.stages ? chosenStages(data!, track, launch.stages) : null;
    const prompt = buildAidlcConversationPrompt(launch, config, suggestion, projects, !automate, data, chosen);
    response.json({ prompt, suggestion });
  } catch (error) {
    if (error instanceof AidlcWorkspaceError || error instanceof ProjectWorktreeError) { sendError(response, 409, error.message); return; }
    if (error instanceof AidlcStageChoiceError) { sendError(response, 400, error.message); return; }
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
