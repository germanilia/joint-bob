import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AuthSession } from "../auth.js";
import type { SystemOneQuestion } from "../classifiers/typesafe.js";
import { resolveDataDirectory } from "../data-directory.js";
import { isNodeAdmin } from "../server/admin.js";
import { decrypt, encrypt } from "../settings-store.js";
import { askBobDecisionChoices } from "./bob-models.js";
import { writeAtomically } from "./memory-store.js";

export const uiFlowStepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("open"), place: z.string().min(1).max(160) }),
  z.object({ do: z.literal("press"), label: z.string().min(1).max(160), section: z.string().max(120).optional() }),
  z.object({ do: z.literal("type"), label: z.string().min(1).max(160), text: z.string().max(4000), submit: z.boolean().optional(), section: z.string().max(120).optional() }),
  z.object({ do: z.literal("choose"), label: z.string().min(1).max(160), option: z.string().min(1).max(160), section: z.string().max(120).optional() }),
  z.object({ do: z.literal("scroll"), direction: z.enum(["down", "up", "top", "bottom"]), find: z.string().max(160).optional() }),
  z.object({ do: z.literal("key"), key: z.enum(["Enter", "Escape", "Tab"]) }),
]);
export type UiFlowStep = z.infer<typeof uiFlowStepSchema>;

export interface BobUiFlow {
  id: string;
  name: string;
  description: string;
  phrases: string[];
  source: "built-in" | "learned";
  adminOnly?: boolean;
  steps: UiFlowStep[];
  createdAt?: string;
}

const learnedFlowSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  description: z.string().min(1).max(300),
  phrases: z.array(z.string().min(1).max(160)).max(8),
  steps: z.array(uiFlowStepSchema).min(1).max(20),
  createdAt: z.string(),
});
const learnedFileSchema = z.object({
  flows: z.array(learnedFlowSchema).max(100),
});

/** Built-in Joint Bob UI flows for instant navigation and common UI operations. Never execute destructive actions. */
export const BUILT_IN_UI_FLOWS: readonly BobUiFlow[] = [
  { id: "ui.control-center", name: "Open Control Center", description: "Open the Control Center board showing running and waiting conversations", phrases: ["open control center", "show control center", "go to control center", "show board"], source: "built-in", steps: [{ do: "open", place: "Control center" }] },
  { id: "ui.inbox", name: "Open Inbox", description: "Open the Inbox view", phrases: ["open inbox", "show inbox", "go to inbox"], source: "built-in", steps: [{ do: "open", place: "Inbox" }] },
  { id: "ui.projects", name: "Open Projects", description: "Open the Projects list", phrases: ["open projects", "show projects", "go to projects"], source: "built-in", steps: [{ do: "open", place: "Projects window" }] },
  { id: "ui.automations", name: "Open Automations", description: "Open scheduled runs, webhooks, and triggers", phrases: ["open automations", "show automations", "go to automations", "show schedules"], source: "built-in", steps: [{ do: "open", place: "Automations" }] },
  { id: "ui.control-panel", name: "Open Control panel", description: "Open the Control panel: what the projects run and cost at AWS and OpenAI", phrases: ["open control panel", "show control panel", "go to control panel", "show aws costs"], source: "built-in", steps: [{ do: "open", place: "Control panel" }] },
  { id: "ui.costs", name: "Open Costs", description: "Open Costs and subscriptions page", phrases: ["open costs", "show costs", "go to costs", "show usage"], source: "built-in", steps: [{ do: "open", place: "Costs" }] },
  { id: "ui.new-conversation", name: "Start new conversation dialog", description: "Open the New conversation form in the UI", phrases: ["open new conversation", "new conversation button", "click new conversation"], source: "built-in", steps: [{ do: "open", place: "New conversation" }] },
  { id: "ui.new-note", name: "Open new quick note", description: "Open the New quick note editor", phrases: ["open new note", "new quick note"], source: "built-in", steps: [{ do: "open", place: "New quick note" }] },
  { id: "ui.new-project", name: "Open new project form", description: "Open the New project dialog", phrases: ["open new project", "new project dialog"], source: "built-in", steps: [{ do: "open", place: "New project" }] },
  { id: "ui.running-conversations", name: "Show running conversations panel", description: "Open the Running conversations list in the UI", phrases: ["open running conversations", "show running conversations panel"], source: "built-in", steps: [{ do: "open", place: "Running conversations" }] },
  { id: "ui.recent-conversations", name: "Show recent conversations", description: "Open the Recent conversations list", phrases: ["open recent conversations", "show recent conversations"], source: "built-in", steps: [{ do: "open", place: "Recent conversations" }] },
  { id: "ui.pending-reviews", name: "Show pending reviews", description: "Open Pending reviews", phrases: ["open pending reviews", "show pending reviews"], source: "built-in", steps: [{ do: "open", place: "Pending reviews" }] },
  { id: "ui.theme", name: "Open theme and text size", description: "Open the Theme and text size appearance menu", phrases: ["open theme settings", "show theme and text size", "open appearance"], source: "built-in", steps: [{ do: "open", place: "Theme and text size" }] },
  { id: "ui.open-terminal", name: "Open conversation terminal", description: "Open the Terminal panel for the active conversation", phrases: ["open terminal", "show terminal"], source: "built-in", steps: [{ do: "open", place: "Open terminal" }] },
  { id: "ui.open-browser", name: "Open conversation browser", description: "Open the Browser panel for the active conversation", phrases: ["open browser panel", "show browser panel"], source: "built-in", steps: [{ do: "open", place: "Open browser" }] },
  { id: "ui.git-changes", name: "Open Git changes", description: "Open the Git changes panel for the active conversation", phrases: ["open git changes", "show git changes", "show diff"], source: "built-in", steps: [{ do: "open", place: "Git changes" }] },
  { id: "ui.background-tasks", name: "Open Background tasks", description: "Open the Background tasks panel for the active conversation", phrases: ["open background tasks", "show background tasks panel"], source: "built-in", steps: [{ do: "open", place: "Background tasks" }] },
  { id: "ui.chat-files", name: "Open Conversation files", description: "Open the Conversation files drawer", phrases: ["open conversation files", "show conversation files"], source: "built-in", steps: [{ do: "open", place: "Conversation files" }] },
  { id: "ui.settings-secrets", name: "Open Secrets settings", description: "Open Settings to the Secrets tab", phrases: ["open secrets", "open secrets settings", "show secrets"], source: "built-in", steps: [{ do: "open", place: "Secrets" }] },
  { id: "ui.settings-browser", name: "Open Browser settings", description: "Open Settings to the Browser tab", phrases: ["open browser settings", "show browser settings"], source: "built-in", steps: [{ do: "open", place: "Browser" }] },
  { id: "ui.settings-bob-master", name: "Open Bob Master settings", description: "Open Settings to the Bob Master tab (admin only)", phrases: ["open bob master settings", "show bob master settings"], source: "built-in", adminOnly: true, steps: [{ do: "open", place: "Bob Master" }] },
  { id: "ui.settings-system-ai", name: "Open System AI settings", description: "Open Settings to the System AI tab (admin only)", phrases: ["open system ai settings", "show system ai settings"], source: "built-in", adminOnly: true, steps: [{ do: "open", place: "System AI" }] },
  { id: "ui.settings-users", name: "Open Users settings", description: "Open Settings to the Users tab (admin only)", phrases: ["open users settings", "show users settings"], source: "built-in", adminOnly: true, steps: [{ do: "open", place: "Users" }] },
];

const DANGEROUS_TEXT = /\b(delete|remove|erase|clear|discard|reset|revoke|disconnect|unlink|leave|sign out|log out|send|post|publish|share|invite|grant|approve|transfer|hand over|merge|push|install|update|upgrade|restart|stop|abort|run now)\b/i;
const SECRET_TEXT = /\b(password|passcode|secret|token|api.?key|credential|one-time|otp)\b/i;

function flowsRoot(): string {
  return join(resolveDataDirectory(), "bob-ui-flows");
}

function accountFlowFile(accountId: string): string {
  const digest = createHash("sha256").update(accountId).digest("hex").slice(0, 24);
  return join(flowsRoot(), `${digest}.enc`);
}

/** Reads encrypted local learned UI flows for one account on this node. */
export function listLearnedUiFlows(accountId: string): BobUiFlow[] {
  const file = accountFlowFile(accountId);
  try {
    const parsed = learnedFileSchema.parse(JSON.parse(decrypt(readFileSync(file, "utf8"))));
    return parsed.flows.map((entry) => ({ ...entry, source: "learned" as const }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    console.warn("Could not read learned Bob UI flows:", error instanceof Error ? error.message : error);
    return [];
  }
}

function writeLearnedUiFlows(accountId: string, flows: Array<z.infer<typeof learnedFlowSchema>>): void {
  const root = flowsRoot();
  const file = accountFlowFile(accountId);
  writeAtomically(root, file, encrypt(JSON.stringify({ flows: flows.slice(0, 100) })));
}

export function deleteLearnedUiFlow(accountId: string, id: string): boolean {
  const current = listLearnedUiFlows(accountId);
  const kept = current.filter((flow) => flow.id !== id);
  if (kept.length === current.length) return false;
  writeLearnedUiFlows(accountId, kept.map(({ source: _source, adminOnly: _adminOnly, ...rest }) => ({
    ...rest,
    createdAt: rest.createdAt ?? new Date().toISOString(),
  })));
  return true;
}

/** Lists all built-in + learned UI flows visible to this signed-in account. */
export function availableUiFlows(session: AuthSession): BobUiFlow[] {
  const admin = isNodeAdmin(session);
  const builtIn = BUILT_IN_UI_FLOWS.filter((flow) => admin || !flow.adminOnly);
  const learned = listLearnedUiFlows(session.accountId);
  return [...learned, ...builtIn];
}

/**
 * Learns a reusable UI flow from a completed run. Stops before any dangerous step or secret-looking field,
 * never records passwords or raw multi-line prose, and deduplicates by structural step signature.
 */
export function learnUiFlowFromRun(accountId: string, goal: string, recordedSteps: UiFlowStep[]): BobUiFlow | null {
  const cleanGoal = goal.trim().replace(/\s+/g, " ").slice(0, 140);
  if (!cleanGoal || !recordedSteps.length) return null;
  const safeSteps: UiFlowStep[] = [];
  for (const raw of recordedSteps) {
    const parsed = uiFlowStepSchema.safeParse(raw);
    if (!parsed.success) break;
    const step = parsed.data;
    const labelText = step.do === "open" ? step.place : "label" in step ? `${step.label} ${step.section ?? ""}` : "";
    if (DANGEROUS_TEXT.test(labelText) || SECRET_TEXT.test(labelText)) break;
    if (step.do === "type" && (SECRET_TEXT.test(step.text) || step.text.length > 120 || step.text.includes("\n"))) break;
    safeSteps.push(step);
  }
  if (!safeSteps.length) return null;
  const signature = JSON.stringify(safeSteps);
  const existing = listLearnedUiFlows(accountId);
  const already = existing.find((flow) => JSON.stringify(flow.steps) === signature);
  if (already) return already;
  const flow: z.infer<typeof learnedFlowSchema> = {
    id: `learned.${randomUUID().slice(0, 8)}`,
    name: cleanGoal.slice(0, 80),
    description: `Learned UI flow for: ${cleanGoal}`,
    phrases: [cleanGoal.toLowerCase()],
    steps: safeSteps,
    createdAt: new Date().toISOString(),
  };
  writeLearnedUiFlows(accountId, [flow, ...existing.map(({ source: _source, adminOnly: _adminOnly, ...rest }) => ({
    ...rest,
    createdAt: rest.createdAt ?? new Date().toISOString(),
  }))]);
  return { ...flow, source: "learned" };
}

const normalizePhrase = (text: string) => text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

function rankCandidateFlows(flows: BobUiFlow[], message: string): BobUiFlow[] {
  const words = new Set(normalizePhrase(message).split(" ").filter((word) => word.length > 1));
  const scored = flows.map((flow) => {
    const hay = normalizePhrase([flow.name, flow.description, ...flow.phrases].join(" "));
    let hits = 0;
    for (const word of words) if (hay.includes(word)) hits += 1;
    const exactPhrase = flow.phrases.some((phrase) => normalizePhrase(message) === normalizePhrase(phrase));
    return { flow, score: (exactPhrase ? 100 : 0) + hits };
  });
  return scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((entry) => entry.flow);
}

/**
 * Selects a matching built-in or learned Joint Bob UI flow using the configured Decision model
 * (falling back to exact phrase matching when the decision model is local/unavailable).
 */
export async function matchUiFlow(args: {
  db: DatabaseSync;
  session: AuthSession;
  message: string;
  recentChat: string[];
  threshold: number;
}): Promise<{ flow: BobUiFlow; confidence: number } | null> {
  const flows = availableUiFlows(args.session);
  if (!flows.length) return null;
  const normalized = normalizePhrase(args.message);
  // Fast exact phrase match for deterministic navigation or previously learned exact requests.
  const exact = flows.find((flow) => flow.phrases.some((phrase) => normalizePhrase(phrase) === normalized));
  if (exact) return { flow: exact, confidence: 1 };

  const candidates = rankCandidateFlows(flows, args.message);
  if (!candidates.length) return null;

  const criteria: Record<string, string> = {};
  const byKey = new Map<string, BobUiFlow>();
  candidates.forEach((flow, index) => {
    const key = `flow_${index}`;
    byKey.set(key, flow);
    criteria[key] = `${flow.name}: ${flow.description}`;
  });
  criteria.none = "None of these UI flows match what the user is asking for, or the user is asking a question / status query / project task instead of navigating or operating the UI.";

  const questions: Record<string, SystemOneQuestion> = {
    ui_flow: {
      instructions: "Does the user's message ask to perform one of these exact Joint Bob UI flows?",
      criteria,
    },
  };
  const state = JSON.stringify({
    user_message: args.message.slice(0, 1000),
    recent_chat: args.recentChat.slice(-4).map((line) => line.slice(0, 160)),
  });
  const answers = await askBobDecisionChoices({ db: args.db, session: args.session, state, questions });
  const picked = answers?.ui_flow;
  if (!picked || picked.choice === "none" || picked.confidence < args.threshold) return null;
  const matched = byKey.get(picked.choice);
  return matched ? { flow: matched, confidence: picked.confidence } : null;
}

/** Detects whether a user message clearly asks to operate/click/navigate the UI even if no built-in flow matched. */
export async function isUiOperationRequest(args: {
  db: DatabaseSync;
  session: AuthSession;
  message: string;
  recentChat: string[];
  screen?: string;
  threshold: number;
}): Promise<boolean> {
  if (/^(?:please\s+)?(?:click|press|tap|scroll|toggle|turn on|turn off|fill|type|select|choose|open|switch to|go to|navigate to|close the|submit)\b/i.test(args.message.trim())) {
    return true;
  }
  const questions: Record<string, SystemOneQuestion> = {
    ui_action: {
      instructions: "Is the user asking Bob to click, type, toggle, scroll, navigate, submit, or inspect controls directly in the Joint Bob web UI?",
      criteria: {
        yes: "The request asks to interact with controls, forms, tabs, settings, dialogs, or pages in the Joint Bob UI.",
        no: "The request asks a general status/information question, asks to start/read/message a coding conversation, or is normal chat.",
      },
    },
  };
  const state = JSON.stringify({
    user_message: args.message.slice(0, 1000),
    screen: args.screen ?? null,
    recent_chat: args.recentChat.slice(-3).map((line) => line.slice(0, 160)),
  });
  const answers = await askBobDecisionChoices({ db: args.db, session: args.session, state, questions });
  return Boolean(answers?.ui_action && answers.ui_action.choice === "yes" && answers.ui_action.confidence >= args.threshold);
}
