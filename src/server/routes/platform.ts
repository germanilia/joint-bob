import type { NextFunction, Request, Response } from "express";
import type { AuthSession } from "../../auth.js";
import { getHarnessRuntime, listHarnesses, listHarnessModels } from "../../harnesses.js";
import { addNtfyService, deleteNtfyService, getNtfyService, importNtfyService, listNtfyServices, setDefaultNtfyService, updateNtfyService } from "../../ntfy.js";
import { checkNtfyToken, createNtfyUser, deleteNtfyTopicAccess, deleteNtfyUser, listNtfyTopics, listNtfyUsers, ntfyPermission, ntfySince, ntfyTopicName, ntfyTopicPattern, ntfyUsername, readNtfyMessages, setNtfyTopicAccess } from "../../ntfy-admin.js";
import { isHarnessId, type HarnessId } from "../../types.js";
import { deletePushSubscription, getVapidPublicKey, savePushSubscription } from "../../push.js";
import { projectVisible } from "../../store.js";
import { actingAccount } from "../../account-context.js";
import { accountInCluster } from "../../cluster-accounts.js";
import { isNodeAdmin, requireAdmin } from "../admin.js";
import { antigravityLogins } from "../../harnesses/antigravity/login.js";
import { CodexLoginError, codexLogins } from "../../harnesses/codex/login.js";
import { sendError } from "../http-auth.js";
import { flushPushSubscriptionOutbox } from "../push-flush.js";
import { ntfyServiceSchema, pushSubscribeSchema, pushUnsubscribeSchema, sharedNtfyServiceSchema } from "../schemas.js";
import { app } from "../state.js";
import { GitReviewError } from "../../git-review.js";
import { DEFAULT_STORY_INSTRUCTIONS, KOKORO_VOICES, STORY_LOCATIONS, STORY_LOCATION_LABELS, getStorySettings, storySettingsSchema, updateStorySettings, voiceLabel } from "../../story-settings.js";
import { localVoiceStatus, replyEngine, startLocalVoiceInstall, testStoryVoice, updateLocalVoice } from "../story-voice.js";
import { getVoiceSettings, LISTEN_ENGINES, OPENAI_LISTEN_MODELS, OPENAI_VOICES, REPLY_ENGINES, updateVoiceSettings, voiceSettingsSchema } from "../../voice-settings.js";
import { isBrowserRecording, transcribeAudio, transcriptionEngine, transcriptionUnavailable } from "../speech-to-text.js";
import { getClusterNode } from "../../cluster.js";
import { isTrustedTwin, listSharingClusterMembers, listSharingMemberships } from "../../cluster-sharing-policy.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { harnessProblems } from "../harness-readiness.js";
import { forgetNtfyServiceSharing, ntfyServicesSharedWith, ntfyServiceSharingView, setNtfyServiceSharing, shareNtfyServiceNow } from "../ntfy-share.js";
import type { AgentCapabilityIdentity } from "../../agent-capabilities.js";
import { z } from "zod";
import { NtfyRequestError, ntfyAgentRequest, ntfyAgentRequestSchema, savedNtfyServer } from "../../ntfy-publish.js";
import { ErrorReportingSettingsError, getErrorReportingSettings, reportError, updateErrorReportingSettings } from "../../error-reporting.js";
import { ErrorWebhookSettingsError, errorWebhookSettings, updateErrorWebhookSettings } from "../../error-webhook.js";
import { publishSystemAiSettings } from "../../system-ai-replication.js";

app.get("/api/push/vapid-public-key", async (_request, response, next) => {
  try {
    response.json({ publicKey: await getVapidPublicKey() });
  } catch (error) {
    next(error);
  }
});

app.post("/api/push/subscribe", async (request, response, next) => {
  try {
    const payload = pushSubscribeSchema.parse(request.body);
    const authSession = response.locals.authSession as AuthSession;
    // Notifications are for conversations the person can open.
    if (payload.projectId !== "*" && !await projectVisible(payload.projectId)) { sendError(response, 404, "Project not found"); return; }
    await savePushSubscription(payload.subscription, authSession.userId, payload.projectId, payload.sessionPath, payload.title || "Conversation", authSession.accountId);
    flushPushSubscriptionOutbox().catch((error) => console.warn("Push subscription flush failed", error));
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

app.post("/api/push/unsubscribe", async (request, response, next) => {
  try {
    const payload = pushUnsubscribeSchema.parse(request.body);
    await deletePushSubscription(payload.endpoint);
    flushPushSubscriptionOutbox().catch((error) => console.warn("Push subscription flush failed", error));
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

app.post("/api/ntfy/agent", async (request, response, next) => {
  const identity = response.locals.ntfyAgent as AgentCapabilityIdentity | undefined;
  if (!identity) { sendError(response, 401, "Unauthorized"); return; }
  try {
    response.json(await ntfyAgentRequest(identity, ntfyAgentRequestSchema.parse(request.body)));
  } catch (error) {
    if (error instanceof NtfyRequestError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.get("/api/ntfy/services", (_request, response) => {
  response.json({ services: listNtfyServices().map((service) => ({ ...service, sharing: ntfyServiceSharingView(service.id) })) });
});

app.post("/api/ntfy/services", (request, response, next) => {
  try {
    const payload = ntfyServiceSchema.parse(request.body);
    response.status(201).json({ service: addNtfyService(payload.name, payload.url, payload.token ?? "") });
  } catch (error) {
    next(error);
  }
});

/** A new token is checked against the server first: one it does not recognize is never saved. */
app.put("/api/ntfy/services/:id", async (request, response, next) => {
  try {
    const payload = ntfyServiceSchema.partial().parse(request.body);
    const current = getNtfyService(request.params.id);
    if (!current) { sendError(response, 404, "ntfy service not found"); return; }
    const rawUrl = payload.url ?? current.url;
    let urlEnd = rawUrl.length;
    while (urlEnd > 0 && rawUrl.charCodeAt(urlEnd - 1) === 47) urlEnd -= 1;
    const account = payload.token ? await checkNtfyToken({ url: rawUrl.slice(0, urlEnd), token: payload.token }) : undefined;
    if (account?.status === "rejected") { sendError(response, 400, "The ntfy server does not recognize this token (HTTP 401), so it was not saved. Create it on the server with `ntfy token add <admin user>`."); return; }
    const service = updateNtfyService(request.params.id, payload);
    if (!service) { sendError(response, 404, "ntfy service not found"); return; }
    // Nodes this one shares the service with get the edit now; offline ones when either side restarts.
    const results = await shareNtfyServiceNow(request.params.id);
    response.json({ service, sharing: ntfyServiceSharingView(request.params.id), results, ...(account ? { account } : {}) });
  } catch (error) { next(error); }
});

/** Runs an admin call against a saved service, reporting ntfy's own refusal instead of a 500. */
function ntfyAdminRoute(handler: (request: Request, server: ReturnType<typeof savedNtfyServer>) => Promise<unknown>) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try { response.json(await handler(request, savedNtfyServer(String(request.params.id)))); }
    catch (error) {
      if (error instanceof NtfyRequestError) { sendError(response, error.status, error.message); return; }
      next(error);
    }
  };
}
const ntfyAccessSchema = z.object({ topic: ntfyTopicPattern, username: ntfyUsername, permission: ntfyPermission }).strict();
const ntfyRevokeSchema = z.object({ topic: ntfyTopicPattern, username: ntfyUsername.optional() }).strict();
const ntfyMessagesQuery = z.object({ topic: ntfyTopicName, since: ntfySince.optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).strict();
const ntfyUserSchema = z.object({ username: ntfyUsername.refine((value) => value !== "*"), password: z.string().min(1).max(200), tier: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() }).strict();

app.get("/api/ntfy/services/:id/topics", ntfyAdminRoute(async (_request, server) => ({ topics: await listNtfyTopics(server) })));
app.put("/api/ntfy/services/:id/topics", ntfyAdminRoute(async (request, server) => {
  const payload = ntfyAccessSchema.parse(request.body);
  return { topic: await setNtfyTopicAccess(server, payload.topic, payload.username, payload.permission) };
}));
app.delete("/api/ntfy/services/:id/topics", ntfyAdminRoute(async (request, server) => {
  const payload = ntfyRevokeSchema.parse(request.body);
  return deleteNtfyTopicAccess(server, payload.topic, payload.username);
}));
app.get("/api/ntfy/services/:id/messages", ntfyAdminRoute(async (request, server) => {
  const query = ntfyMessagesQuery.parse(request.query);
  return { topic: query.topic, messages: await readNtfyMessages(server, query.topic, query.since, query.limit) };
}));
app.get("/api/ntfy/services/:id/users", ntfyAdminRoute(async (_request, server) => ({ users: await listNtfyUsers(server) })));
app.post("/api/ntfy/services/:id/users", ntfyAdminRoute(async (request, server) => {
  const payload = ntfyUserSchema.parse(request.body);
  return createNtfyUser(server, payload.username, payload.password, payload.tier);
}));
app.delete("/api/ntfy/services/:id/users/:username", ntfyAdminRoute(async (request, server) => deleteNtfyUser(server, ntfyUsername.refine((value) => value !== "*").parse(request.params.username))));

app.put("/api/ntfy/services/:id/default", (request, response) => {
  if (!setDefaultNtfyService(request.params.id)) { sendError(response, 404, "ntfy service not found"); return; }
  response.json({ ok: true });
});

/** Records who should hold the service, then delivers; peers that are offline get it from the retry loop. */
app.post("/api/ntfy/services/:id/share", async (request, response, next) => {
  try {
    if (!getNtfyService(request.params.id)) { sendError(response, 404, "ntfy service not found"); return; }
    const payload = z.object({ includeTwins: z.boolean().default(true), clusterIds: z.array(z.string().uuid()).max(50).default([]) }).strict().parse(request.body ?? {});
    const db = await clusterV2Database(), local = await getClusterNode();
    // Twins are the admin's own machines, and a person shares only into clusters they joined.
    const actor = actingAccount(), admin = isNodeAdmin(response.locals.authSession as AuthSession | undefined);
    for (const clusterId of payload.clusterIds) {
      if (actor && !accountInCluster(db, actor.accountId, clusterId)) { sendError(response, 404, "Cluster not found"); return; }
      if (!listSharingClusterMembers(db, clusterId).some((member) => member.nodeId === local.id)) { sendError(response, 403, "You are not a member of a selected cluster"); return; }
    }
    setNtfyServiceSharing(request.params.id, { ...payload, includeTwins: payload.includeTwins && admin });
    const results = await shareNtfyServiceNow(request.params.id);
    response.json({ sharing: ntfyServiceSharingView(request.params.id), results });
  } catch (error) { next(error); }
});

app.post("/api/cluster/v2/ntfy/services", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const db = await clusterV2Database(), local = await getClusterNode();
    const sender = response.locals.machineNodeId as string;
    const sharesCluster = listSharingMemberships(db, local.id).some(({ clusterId }) =>
      listSharingClusterMembers(db, clusterId).some((member) => member.nodeId === sender));
    if (!isTrustedTwin(db, local.id, sender) && !sharesCluster) { sendError(response, 403, "ntfy servers can only be shared between twins or cluster members"); return; }
    response.status(201).json({ service: importNtfyService(sharedNtfyServiceSchema.parse(request.body)) });
  } catch (error) { next(error); }
});

/** A node that just started asks each peer what it shares with it; it was not there for the pushes. */
app.post("/api/cluster/v2/ntfy/services/pull", async (_request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json({ services: await ntfyServicesSharedWith(response.locals.machineNodeId as string) });
  } catch (error) { next(error); }
});

app.delete("/api/ntfy/services/:id", (request, response) => {
  if (!deleteNtfyService(request.params.id)) { sendError(response, 404, "ntfy service not found"); return; }
  forgetNtfyServiceSharing(request.params.id);
  response.status(204).send();
});

app.get("/api/error-reporting", (_request, response) => {
  response.json(getErrorReportingSettings());
});

app.put("/api/error-reporting", (request, response, next) => {
  try {
    response.json(updateErrorReportingSettings(request.body));
  } catch (error) {
    if (error instanceof ErrorReportingSettingsError) { sendError(response, 400, error.message); return; }
    next(error);
  }
});

app.get("/api/error-reporting/webhook", (_request, response) => {
  response.json(errorWebhookSettings());
});

app.put("/api/error-reporting/webhook", async (request, response, next) => {
  try {
    const settings = updateErrorWebhookSettings(request.body);
    // Twins report to the same destination.
    await publishSystemAiSettings(["errorWebhook"]);
    response.json(settings);
  }
  catch (error) {
    if (error instanceof ErrorWebhookSettingsError) { sendError(response, 400, error.message); return; }
    next(error);
  }
});

// Story mode: how stories look and which voices narrate them. Saved on this node.
function storySettingsView() {
  updateLocalVoice();
  return {
    settings: getStorySettings(),
    defaultInstructions: DEFAULT_STORY_INSTRUCTIONS,
    locations: STORY_LOCATIONS.map((id) => ({ id, label: STORY_LOCATION_LABELS[id] })),
    voices: KOKORO_VOICES.map((id) => ({ id, label: voiceLabel(id) })),
    voice: localVoiceStatus(),
  };
}

app.get("/api/story-settings", (_request, response) => {
  response.json(storySettingsView());
});

app.put("/api/story-settings", (request, response) => {
  const parsed = storySettingsSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, 400, `Invalid story settings: ${parsed.error.issues[0].path.join(".")} ${parsed.error.issues[0].message}`); return; }
  updateStorySettings(parsed.data);
  response.json(storySettingsView());
});

// Installs local voice in the background; the Settings tab polls the status above.
app.post("/api/story-settings/local-voice/install", async (_request, response, next) => {
  try {
    await startLocalVoiceInstall();
    response.status(202).json(storySettingsView());
  } catch (error) {
    if (error instanceof GitReviewError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

// Settings → Voice: how this machine listens to recordings and speaks replies. `projectId` shows what that project would use.
function voiceSettingsView(projectId: string | null) {
  updateLocalVoice();
  const settings = getVoiceSettings();
  return {
    settings,
    choices: { listen: LISTEN_ENGINES, reply: REPLY_ENGINES, openaiListenModels: OPENAI_LISTEN_MODELS, openaiVoices: OPENAI_VOICES },
    local: localVoiceStatus(),
    ...(projectId ? { project: { listen: transcriptionEngine(projectId, settings), reply: replyEngine(projectId, null, settings.reply) } } : {}),
  };
}
const projectQuery = (request: Request) => typeof request.query.projectId === "string" && request.query.projectId ? request.query.projectId : null;

app.get("/api/voice-settings", (request, response) => {
  response.json(voiceSettingsView(projectQuery(request)));
});

// The engines serve everyone on this machine and Telegram, so the machine's administrator chooses them.
app.put("/api/voice-settings", requireAdmin, async (request, response) => {
  const parsed = voiceSettingsSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, 400, `Invalid voice settings: ${parsed.error.issues[0].path.join(".")} ${parsed.error.issues[0].message}`); return; }
  const settings = updateVoiceSettings(parsed.data);
  // Choosing this computer's engine installs it right away, so it works without another step.
  const local = localVoiceStatus();
  if ((settings.listen === "local" || settings.reply === "kokoro") && local.allowed && !local.installed) await startLocalVoiceInstall().catch(() => undefined);
  response.json(voiceSettingsView(projectQuery(request)));
});

const VOICE_MAX_BYTES = 10 * 1024 * 1024;
const transcribeRequest = z.object({
  audio: z.string().min(1).max(Math.ceil(VOICE_MAX_BYTES / 3) * 4, "The recording is larger than 10 MB").regex(/^[A-Za-z0-9+/]*={0,2}$/, "The recording is not base64"),
  mimeType: z.string().min(1).max(100),
  projectId: z.string().min(1).max(200).nullable(),
}).strict();

// A recording from the message box, as words to edit and send. The open project's keys are used when it is on this machine.
app.post("/api/voice/transcribe", async (request, response, next) => {
  try {
    const parsed = transcribeRequest.safeParse(request.body);
    if (!parsed.success) { sendError(response, 400, parsed.error.issues[0].message); return; }
    const input = parsed.data, type = input.mimeType.split(";")[0].trim().toLowerCase(), audio = Buffer.from(input.audio, "base64");
    if (!isBrowserRecording(type, audio)) { sendError(response, 415, "The recording is not audio this box takes"); return; }
    const projectId = input.projectId && await projectVisible(input.projectId) ? input.projectId : "";
    let words: string | null;
    try { words = await transcribeAudio(projectId, audio, `voice.${type.split("/")[1]}`, type); }
    catch (error) { sendError(response, 502, `The recording could not be transcribed: ${error instanceof Error ? error.message : String(error)}`); return; }
    if (words === null) { sendError(response, 409, transcriptionUnavailable(projectId)); return; }
    if (!words.trim()) { sendError(response, 422, "No words were heard in the recording"); return; }
    response.json({ text: words.trim() });
  } catch (error) { next(error); }
});

const testVoiceRequest = z.object({ who: z.enum(["host", "cohost"]) }).strict();

app.post("/api/story-settings/test-voice", async (request, response, next) => {
  try {
    const audio = await testStoryVoice(testVoiceRequest.parse(request.body).who);
    response.type(audio.mime).send(audio.bytes);
  } catch (error) {
    if (error instanceof GitReviewError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

const clientErrorSchema = z.object({
  kind: z.enum(["error", "uncaught", "unhandled", "toast"]),
  message: z.string().min(1).max(64_000),
  page: z.string().max(500).optional(),
  failedRequests: z.array(z.object({ method: z.string().regex(/^[A-Z]{1,16}$/), path: z.string().max(256), status: z.number().int().min(0).max(599) }).strict()).max(20).optional(),
}).strict();

app.post("/api/client-errors", (request, response) => {
  const report = clientErrorSchema.parse(request.body);
  const [summary, ...detail] = report.message.split("\n");
  const session = response.locals.authSession as AuthSession | undefined;
  const userAgent = request.get("user-agent");
  const failures = report.failedRequests?.map(({ method, path, status }) => `${method} ${path.split(/[?#]/)[0]} (${status || "no response"})`) ?? [];
  const diagnostic = [...detail, ...(userAgent ? ["", `Browser: ${userAgent}`] : []), ...(failures.length ? ["", "Recent failed requests:", ...failures] : [])];
  if (report.kind !== "toast") console.warn(`Client ${report.kind} from ${session?.username ?? "unknown user"}: ${summary}`);
  void reportError("client", { summary, detail: diagnostic.join("\n"), source: report.page?.split(/[?#]/)[0], ntfySource: [report.page, session?.username].filter(Boolean).join(" · "), webhookOnly: report.kind === "toast" });
  response.status(202).json({ offerWebhookSetup: isNodeAdmin(session) && !errorWebhookSettings().enabled });
});

// `ready` means installed and signed in on this node; the UI offers only ready harnesses for new work.
app.get("/api/harnesses", async (request, response, next) => {
  try {
    // `checks=0` describes the agents without asking each one whether it is installed and signed in. Settings needs only
    // the description, and the checks took 4 s on average (Pi's sign-in check 4 s, Antigravity's 2.7 s) on 2026-12-10,
    // so the whole Settings page said "Loading settings…" that long each time it opened.
    const checks = request.query.checks !== "0";
    response.json({ harnesses: await Promise.all(listHarnesses().map(async ({ id, label, paths, configuration, defaults, runtime, fork }) => {
      // One harness that cannot load (a Pi package npm cannot install) is listed as not ready. It must not take the others down.
      const problems = !checks ? undefined : runtime
        ? await harnessProblems(id).catch((error: unknown) => [error instanceof Error ? error.message : String(error)])
        : ["No runtime on this node"];
      return {
        // `forks`: its conversations can be forked, moved or copied (all three snapshot the transcript).
        id, label, newSessionPath: paths.newSession, defaults, runtimeConfigured: Boolean(runtime), forks: Boolean(fork),
        ...(problems ? { ready: !problems.length } : {}), ...(problems?.length ? { unavailableReason: problems.join("\n") } : {}),
        ...(configuration ? { configuration: { fixedProvider: configuration.fixedProvider, thinkingLevels: configuration.thinkingLevels } } : {}),
      };
    })) });
  } catch (error) {
    next(error);
  }
});

const antigravityLoginPath = "/api/harnesses/antigravity/login";
app.get(antigravityLoginPath, requireAdmin, (_request, response) => {
  response.json({ login: antigravityLogins.status((response.locals.authSession as AuthSession).accountId) ?? null });
});
app.post(antigravityLoginPath, requireAdmin, async (request, response) => {
  try {
    z.object({}).strict().parse(request.body);
    response.json({ login: await antigravityLogins.start((response.locals.authSession as AuthSession).accountId) });
  } catch { sendError(response, 400, "Could not start Antigravity sign-in. Check installation or finish the current sign-in first."); }
});
app.put(antigravityLoginPath, requireAdmin, (request, response) => {
  try {
    const { answer } = z.object({ answer: z.string().min(1).max(8192) }).strict().parse(request.body);
    antigravityLogins.answer((response.locals.authSession as AuthSession).accountId, answer);
    response.json({ login: antigravityLogins.status((response.locals.authSession as AuthSession).accountId) });
  } catch { sendError(response, 400, "No pending Antigravity sign-in prompt, or invalid authorization response."); }
});
app.delete(antigravityLoginPath, requireAdmin, async (_request, response) => {
  try {
    await antigravityLogins.cancel((response.locals.authSession as AuthSession).accountId);
    response.json({ login: antigravityLogins.status((response.locals.authSession as AuthSession).accountId) });
  } catch { sendError(response, 400, "Could not cancel Antigravity sign-in on this node."); }
});

const codexLoginPath = "/api/harnesses/codex/login";
app.get(codexLoginPath, requireAdmin, async (_request, response) => {
  const login = codexLogins.status((response.locals.authSession as AuthSession).accountId);
  const { codexModels } = await import("../../harnesses/codex/runtime.js");
  response.set("Cache-Control", "no-store").json({ login, ready: login?.state === "waiting" ? undefined : (await codexModels()).length > 0 });
});
app.post(codexLoginPath, requireAdmin, async (request, response) => {
  if (!z.object({}).strict().safeParse(request.body).success) { sendError(response, 400, "Invalid Codex sign-in request."); return; }
  response.set("Cache-Control", "no-store");
  try { response.json({ login: await codexLogins.start((response.locals.authSession as AuthSession).accountId) }); }
  catch (error) { sendError(response, error instanceof CodexLoginError ? error.status : 502, error instanceof CodexLoginError ? error.message : "Could not start Codex. Check the installation in Settings → Updates."); }
});
app.delete(codexLoginPath, requireAdmin, async (_request, response) => {
  response.set("Cache-Control", "no-store");
  try { response.json({ login: await codexLogins.cancel((response.locals.authSession as AuthSession).accountId) }); }
  catch (error) { sendError(response, error instanceof CodexLoginError ? error.status : 502, error instanceof CodexLoginError ? error.message : "Could not cancel Codex sign-in on this node."); }
});

// The providers and models a harness can use on this node, for the Settings pickers.
app.get("/api/harnesses/:id/model-options", async (request, response, next) => {
  try {
    const id = request.params.id;
    if (!isHarnessId(id) || !listHarnesses().some((adapter) => adapter.id === id && adapter.runtime)) {
      response.status(404).json({ error: "Unknown harness" });
      return;
    }
    const runtime = await getHarnessRuntime(id);
    const [providers, models] = await Promise.all([runtime.providers(), listHarnessModels(id)]);
    response.json({ providers, models });
  } catch (error) {
    next(error);
  }
});

app.get("/api/models", async (request, response, next) => {
  try {
    const raw = request.query.harnessId;
    if (raw !== undefined && (typeof raw !== "string" || !isHarnessId(raw) || !listHarnesses().some(({ id }) => id === raw))) {
      response.status(400).json({ error: "Unknown harness" });
      return;
    }
    const adapters = raw ? listHarnesses().filter(({ id }) => id === raw) : listHarnesses();
    const groups = await Promise.all(adapters.filter(({ models }) => models).map(async ({ id }) =>
      (await listHarnessModels(id)).map((model) => ({ ...model, harnessId: id }))));
    response.json({ models: groups.flat() });
  } catch (error) {
    next(error);
  }
});
