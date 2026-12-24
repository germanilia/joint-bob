import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { actingAccountFromSession } from "../account-context.js";
import type { AuthSession } from "../auth.js";
import { agentFor } from "../background-agent.js";
import { masterSourceModels, masterSources } from "../bob-master/connections.js";
import { masterSettings } from "../bob-master/core.js";
import type { JevQuestion } from "../bob-master/driver-questions.js";
import { GOOGLE_REALTIME_MODELS } from "../bob-master/google-realtime.js";
import { askJev, askPlanner, askPlannerText, warmPlanner, type ProviderConfig, type ProviderExecutionContext } from "../bob-master/providers.js";
import type { PlannerSchema } from "../bob-master/schemas.js";
import { askSystemOneChoices, type SystemOneChoice, type SystemOneQuestion } from "../classifiers/typesafe.js";
import { bobDecisionSecretAccounts, bobGoogleRealtimeAccounts, bobRealtimeAccounts, googleRealtimeAccounts, realtimeAccounts } from "../secrets.js";
import { isNodeAdmin } from "../server/admin.js";
import { runGitReview } from "../server/git-review-run.js";
import { getSettings } from "../settings.js";
import { LEARNING_AGENT_SCOPE } from "../internal-sessions.js";
import { readBobModelSettings, type BobModelSettings, type BobSettings } from "./bob-store.js";

export type BobModelRole = "decision" | "ui" | "assistant" | "memory";

export const OPENAI_REALTIME_MODELS = [
  "gpt-realtime-2.1",
  "gpt-realtime-2.1-mini",
  "gpt-realtime-2",
  "gpt-realtime",
  "gpt-realtime-mini",
] as const;

const ADMIN_ONLY_PROVIDERS = new Set<ProviderConfig["provider"]>([
  "ollama", "openai-compatible", "bedrock", "sagemaker", "laya", "openai-decisions",
]);
const DECISION_ONLY_PROVIDERS = new Set<ProviderConfig["provider"]>(["jev", "laya", "openai-decisions"]);
const REALTIME_PROVIDERS = new Set<ProviderConfig["provider"]>(["openai-realtime", "google-realtime"]);

const label = z.string().trim().min(1).max(160);
const keyNames = z.enum(["OPENAI_API_KEY", "TYPESAFE_API_KEY", "TYPESAFE_AI_API_KEY", "BOB_MASTER_API_KEY", "BOB_MASTER_DECISION_API_KEY"]);

export const bobProviderSchema: z.ZodType<ProviderConfig> = z.strictObject({
  provider: z.enum(["joint-bob", "openai-realtime", "google-realtime", "local", "ollama", "openai-compatible", "bedrock", "sagemaker", "jev", "laya", "openai-decisions"]),
  source: z.strictObject({ type: z.enum(["connection", "pool"]), id: z.uuid() }).optional(),
  harnessId: z.enum(["pi", "claude", "codex", "kiro", "antigravity"]).optional(),
  modelProvider: label.optional(),
  thinkingLevel: z.string().trim().min(1).max(32).optional(),
  secretAccountId: z.string().trim().min(1).max(160).optional(),
  model: label.optional(),
  endpoint: z.url({ protocol: /^https?$/ }).max(350).optional(),
  region: z.string().regex(/^[a-z0-9-]{3,35}$/).optional(),
  awsProfile: z.string().regex(/^[a-z0-9_.-]{1,80}$/i).optional(),
  keyEnv: keyNames.optional(),
}).superRefine((config, context) => {
  const fail = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if (config.thinkingLevel && config.provider !== "joint-bob") fail("thinkingLevel", "Reasoning effort only applies to a connection or pool");
  if (config.provider === "openai-realtime") {
    if (!config.secretAccountId) fail("secretAccountId", "Choose an OpenAI Realtime secret");
    if (!config.model || !(OPENAI_REALTIME_MODELS as readonly string[]).includes(config.model)) fail("model", "Choose an OpenAI Realtime model");
    if (config.keyEnv || config.endpoint || config.source) fail("provider", "OpenAI Realtime uses the selected secret");
  } else if (config.provider === "google-realtime") {
    if (!config.secretAccountId) fail("secretAccountId", "Choose a Google AI Studio secret");
    if (!config.model || !(GOOGLE_REALTIME_MODELS as readonly string[]).includes(config.model)) fail("model", "Choose a Google Realtime model");
    if (config.keyEnv || config.endpoint || config.source) fail("provider", "Google Realtime uses the selected secret");
  } else if (config.secretAccountId && (config.provider !== "jev" || config.keyEnv)) {
    fail("secretAccountId", "Choose one credential source");
  }
  if (config.provider === "joint-bob" && !(config.source && config.harnessId && config.modelProvider && config.model)) {
    fail("model", "Choose a connection or pool and a model");
  }
  if (["ollama", "openai-compatible", "bedrock", "sagemaker"].includes(config.provider) && !config.model) {
    fail("model", "Enter a model ID or endpoint name");
  }
  if (["bedrock", "sagemaker"].includes(config.provider) && !config.region) fail("region", "Enter an AWS region");
  if (config.provider === "laya" && !config.endpoint) fail("endpoint", "Enter the Laya server URL");
  if (config.endpoint) {
    const url = new URL(config.endpoint);
    if (url.username || url.password || url.hash || url.search || (url.protocol === "http:" && !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) {
      fail("endpoint", "Use HTTPS or a loopback HTTP URL without credentials, query or fragment");
    }
    if (["local", "jev", "openai-decisions", "bedrock", "sagemaker"].includes(config.provider)) fail("endpoint", "This provider uses its own endpoint");
  }
});

export const bobModelSettingsSchema = z.strictObject({
  decisionModel: bobProviderSchema.nullable().optional(),
  uiModel: bobProviderSchema.nullable().optional(),
  assistantModel: bobProviderSchema.nullable().optional(),
  memoryModel: z.union([z.literal("assistant"), z.literal("off"), bobProviderSchema]).nullable().optional(),
});

export class BobModelError extends Error {
  readonly status: number;
  readonly role: BobModelRole;
  readonly stale: boolean;
  constructor(status: number, role: BobModelRole, message: string, stale = false) {
    super(message);
    this.status = status;
    this.role = role;
    this.stale = stale;
  }
}

export function isStaleModelMessage(message: string): boolean {
  return /model not found|unavailable on this connection|not available|choose a connection or pool|choose another|configure a|no signed-in models|model unavailable in this profile|no eligible pool model/i.test(message);
}

export function bobExecutionContext(session: AuthSession): ProviderExecutionContext {
  return {
    accountId: session.accountId,
    actingAccount: actingAccountFromSession(session),
    isAdmin: isNodeAdmin(session),
  };
}

/** Validates role compatibility and enforces non-admin boundaries before saving or invoking a provider config. */
export function assertBobModelAllowed(session: AuthSession, role: BobModelRole, config: ProviderConfig | "assistant" | "off" | null | undefined): void {
  if (!config || config === "assistant" || config === "off") return;
  if (role === "decision" && REALTIME_PROVIDERS.has(config.provider)) {
    throw new BobModelError(400, role, "Realtime models operate the UI; pick a decision or LLM provider for the decision model.");
  }
  if (role !== "decision" && DECISION_ONLY_PROVIDERS.has(config.provider)) {
    throw new BobModelError(400, role, "Decision-only providers cannot generate text or UI steps.");
  }
  if (role === "assistant" && REALTIME_PROVIDERS.has(config.provider)) {
    // Allowed too: user asked to be able to use all models. No artificial block.
  }
  if (!isNodeAdmin(session)) {
    if (ADMIN_ONLY_PROVIDERS.has(config.provider) || config.keyEnv) {
      throw new BobModelError(403, role, "Only the node administrator can use host-level model providers.");
    }
    if (config.provider === "jev" && !config.secretAccountId) {
      throw new BobModelError(403, role, "Choose one of your own TypeSafe secret accounts.");
    }
  }
}

export interface EffectiveBobModels {
  decisionModel: ProviderConfig | null;
  decisionSource: "saved" | "bob-master" | "default";
  uiModel: ProviderConfig | null;
  uiSource: "saved" | "bob-master" | "assistant" | "default";
  assistantModel: ProviderConfig | null;
  assistantSource: "saved" | "legacy-agent";
  memoryModel: "assistant" | "off" | ProviderConfig;
  memorySource: "saved" | "default";
}

function safeMasterSettings(): ReturnType<typeof masterSettings> | null {
  try { return masterSettings(); } catch { return null; }
}

/** Resolves effective models for this account on this node, inheriting Bob Master defaults for admins when unset. */
export function resolveBobModels(db: DatabaseSync, session: AuthSession): EffectiveBobModels {
  const local = readBobModelSettings(db, session.accountId);
  const admin = isNodeAdmin(session);
  const master = admin ? safeMasterSettings() : null;

  const assistantModel = local.assistantModel ?? null;
  const assistantSource: EffectiveBobModels["assistantSource"] = assistantModel ? "saved" : "legacy-agent";

  let decisionModel: ProviderConfig | null = null;
  let decisionSource: EffectiveBobModels["decisionSource"] = "default";
  if (local.decisionModel) {
    decisionModel = local.decisionModel;
    decisionSource = "saved";
  } else if (master && master.decision.provider !== "local") {
    decisionModel = master.decision;
    decisionSource = "bob-master";
  }

  let uiModel: ProviderConfig | null = null;
  let uiSource: EffectiveBobModels["uiSource"] = "default";
  if (local.uiModel) {
    uiModel = local.uiModel;
    uiSource = "saved";
  } else if (master && master.planner.provider !== "local") {
    uiModel = master.planner;
    uiSource = "bob-master";
  } else if (assistantModel) {
    uiModel = assistantModel;
    uiSource = "assistant";
  }

  const memoryModel: EffectiveBobModels["memoryModel"] = local.memoryModel ?? "assistant";
  const memorySource: EffectiveBobModels["memorySource"] = local.memoryModel ? "saved" : "default";

  return { decisionModel, decisionSource, uiModel, uiSource, assistantModel, assistantSource, memoryModel, memorySource };
}

/** Catalog of connections, pools, and secret accounts visible to this signed-in user for Bob's settings drawer. */
export function bobSourcesCatalog(session: AuthSession) {
  const admin = isNodeAdmin(session);
  const acting = actingAccountFromSession(session);
  const sources = masterSources(session.accountId);
  const jevAccounts = bobDecisionSecretAccounts(acting)
    .filter(item => item.hasTypesafe)
    .map(({ id, label }) => ({ id, label }));
  const realtime = admin ? realtimeAccounts() : bobRealtimeAccounts(acting);
  const googleRealtime = admin ? googleRealtimeAccounts() : bobGoogleRealtimeAccounts(acting);
  return {
    isAdmin: admin,
    sources,
    jevAccounts,
    realtimeAccounts: realtime,
    googleRealtimeAccounts: googleRealtime,
    openaiRealtimeModels: [...OPENAI_REALTIME_MODELS],
    googleRealtimeModels: [...GOOGLE_REALTIME_MODELS],
  };
}

export async function bobSourceModels(session: AuthSession, source: { type: "connection" | "pool"; id: string }) {
  return masterSourceModels(source, session.accountId);
}

/** Runs Bob's configured Assistant LLM (or falls back to the legacy coding agent if unset) for plain text/markdown answers. */
export async function askBobAssistant(args: {
  db: DatabaseSync;
  session: AuthSession;
  settings: BobSettings;
  instructions: string;
  material: string;
  question?: string;
  cwd?: string;
  projectId?: string;
  readOnlyTools?: boolean;
  images?: Array<{ type: "image"; mimeType: string; data: string }>;
  signal?: AbortSignal;
}): Promise<string> {
  const effective = resolveBobModels(args.db, args.session);
  const config = effective.assistantModel;
  try {
    if (config && config.provider !== "local") {
      assertBobModelAllowed(args.session, "assistant", config);
      return await askPlannerText(config, {
        instructions: args.instructions,
        material: args.material,
        question: args.question,
        cwd: args.cwd,
        projectId: args.projectId,
        readOnlyTools: args.readOnlyTools,
        images: args.images,
      }, args.signal, bobExecutionContext(args.session));
    }
    const agent = agentFor(args.settings);
    const result = await runGitReview({
      projectId: args.projectId ?? LEARNING_AGENT_SCOPE,
      cwd: args.cwd ?? getSettings().projects.homePath,
      ...agent,
      selection: { scope: "context", label: "Bob" },
      question: args.question ?? "",
      diff: args.material,
      instructions: args.instructions,
      images: args.images,
      readOnlyTools: args.readOnlyTools,
      signal: args.signal,
    });
    return result.answer;
  } catch (error) {
    if (error instanceof BobModelError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isStaleModelMessage(message)) {
      throw new BobModelError(422, "assistant", message, true);
    }
    throw error;
  }
}

/** Runs Bob's configured UI operator model (Gemini Live, OpenAI Realtime, or any LLM) for structured UI steps. */
export async function askBobUiOperator(args: {
  db: DatabaseSync;
  session: AuthSession;
  settings: BobSettings;
  prompt: string;
  cwd?: string;
  projectId?: string;
  schema?: PlannerSchema;
  signal?: AbortSignal;
}): Promise<unknown> {
  const effective = resolveBobModels(args.db, args.session);
  const config = effective.uiModel;
  const ctx = bobExecutionContext(args.session);
  try {
    if (config && config.provider !== "local") {
      assertBobModelAllowed(args.session, "ui", config);
      warmPlanner(config, ctx);
      return await askPlanner(config, args.prompt, args.signal, false, undefined, undefined, args.schema ?? "appStep", ctx);
    }
    const agent = agentFor(args.settings);
    const result = await runGitReview({
      projectId: args.projectId ?? LEARNING_AGENT_SCOPE,
      cwd: args.cwd ?? getSettings().projects.homePath,
      ...agent,
      selection: { scope: "context", label: "Bob on your screen" },
      question: "",
      diff: args.prompt,
      instructions: "Return one valid JSON object and nothing else.",
      signal: args.signal,
    });
    const start = result.answer.indexOf("{");
    const end = result.answer.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("The UI model did not return a JSON object.");
    return JSON.parse(result.answer.slice(start, end + 1));
  } catch (error) {
    if (error instanceof BobModelError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isStaleModelMessage(message)) {
      throw new BobModelError(422, "ui", message, true);
    }
    throw error;
  }
}

/** Asks Bob's configured Decision model a batch of System One Choice questions; returns null when unavailable. */
export async function askBobDecisionChoices(args: {
  db: DatabaseSync;
  session: AuthSession;
  state: string;
  questions: Record<string, SystemOneQuestion>;
  signal?: AbortSignal;
}): Promise<Record<string, SystemOneChoice> | null> {
  const effective = resolveBobModels(args.db, args.session);
  const config = effective.decisionModel;
  if (!config || config.provider === "local") return null;
  assertBobModelAllowed(args.session, "decision", config);
  const ctx = bobExecutionContext(args.session);
  try {
    if (config.provider === "jev") {
      const jevQuestions: Record<string, JevQuestion> = {};
      for (const [key, q] of Object.entries(args.questions)) {
        jevQuestions[key] = { type: "choice", instructions: q.instructions, criteria: q.criteria };
      }
      const answers = await askJev(config, args.state, jevQuestions, args.signal, ctx);
      const out: Record<string, SystemOneChoice> = {};
      for (const [key, ans] of Object.entries(answers)) {
        if ("choice" in ans) out[key] = { choice: ans.choice, confidence: ans.confidence };
      }
      return Object.keys(out).length ? out : null;
    }
    if (config.provider === "laya" && config.endpoint) {
      const endpoint = `${config.endpoint.replace(/\/+$/, "")}/v1/systemone`;
      const apiKey = process.env.LAYA_API_KEY ?? "";
      return await askSystemOneChoices({ endpoint, model: config.model ?? "multilingual", stateCharacters: 3_500, timeoutMs: 10_000 }, args.state, args.questions, apiKey);
    }
    // Any general LLM configured as the decision model answers the same Choice schema via JSON.
    const prompt = [
      "Answer each question by picking one criterion key and a calibrated confidence between 0 and 1.",
      "Return ONLY JSON: {\"answers\":{\"<questionKey>\":{\"choice\":\"<criterionKey>\",\"confidence\":0.9}}}",
      `State:\n${args.state}`,
      `Questions:\n${JSON.stringify(args.questions)}`,
    ].join("\n\n");
    const raw = await askPlanner(config, prompt, args.signal, false, undefined, undefined, undefined, ctx);
    const parsed = z.object({
      answers: z.record(z.string(), z.object({ choice: z.string(), confidence: z.number().min(0).max(1) })),
    }).parse(raw);
    const out: Record<string, SystemOneChoice> = {};
    for (const [key, ans] of Object.entries(parsed.answers)) {
      const q = args.questions[key];
      if (!q || !(ans.choice in q.criteria)) continue;
      out[key] = { choice: ans.choice, confidence: ans.confidence };
    }
    return Object.keys(out).length ? out : null;
  } catch (error) {
    console.warn("Bob decision model failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Runs Bob's memory LLM (follows assistantModel by default, or explicit memoryModel, or null when off). */
export async function askBobMemoryAgent(args: {
  db: DatabaseSync;
  session: AuthSession;
  settings: BobSettings;
  instructions: string;
  material: string;
  cwd?: string;
  projectId?: string;
}): Promise<string | null> {
  const effective = resolveBobModels(args.db, args.session);
  if (effective.memoryModel === "off") return null;
  if (effective.memoryModel === "assistant") {
    return askBobAssistant({
      db: args.db,
      session: args.session,
      settings: args.settings,
      instructions: args.instructions,
      material: args.material,
      cwd: args.cwd,
      projectId: args.projectId,
    });
  }
  assertBobModelAllowed(args.session, "memory", effective.memoryModel);
  if (effective.memoryModel.provider === "local") return null;
  return askPlannerText(effective.memoryModel, {
    instructions: args.instructions,
    material: args.material,
    cwd: args.cwd,
    projectId: args.projectId,
  }, undefined, bobExecutionContext(args.session));
}

/** Tests a configured model role with a tiny probe and returns a human-readable confirmation. */
export async function testBobModel(db: DatabaseSync, session: AuthSession, settings: BobSettings, role: BobModelRole): Promise<string> {
  const effective = resolveBobModels(db, session);
  const ctx = bobExecutionContext(session);
  if (role === "decision") {
    const config = effective.decisionModel;
    if (!config || config.provider === "local") return "Decision model uses built-in matching only.";
    assertBobModelAllowed(session, "decision", config);
    const result = await askBobDecisionChoices({
      db, session,
      state: JSON.stringify({ user_message: "open settings" }),
      questions: { probe: { instructions: "Does the user want to open settings?", criteria: { yes: "Wants to open settings", no: "Something else" } } },
    });
    if (!result?.probe) throw new Error("Decision model did not return a valid answer.");
    return `Decision model responded (${result.probe.choice}, ${Math.round(result.probe.confidence * 100)}%).`;
  }
  if (role === "ui") {
    const config = effective.uiModel;
    if (!config || config.provider === "local") return "UI operator follows the default agent.";
    assertBobModelAllowed(session, "ui", config);
    await askPlanner(config, 'Return {"reply":"ok"}', undefined, false, undefined, undefined, "reply", ctx);
    return `UI operator (${config.provider}${config.model ? ` · ${config.model}` : ""}) responded.`;
  }
  if (role === "memory") {
    if (effective.memoryModel === "off") return "Memory model is turned off.";
    const answer = await askBobMemoryAgent({
      db, session, settings,
      instructions: 'Reply with the single word "ok".',
      material: "Connection check.",
    });
    if (!answer) return "Memory model is turned off.";
    return "Memory model responded.";
  }
  const answer = await askBobAssistant({
    db, session, settings,
    instructions: 'Reply with the single word "ok".',
    material: "Connection check.",
  });
  return `Assistant LLM responded (${answer.trim().slice(0, 40) || "ok"}).`;
}
