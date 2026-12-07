import type { HarnessId } from "../types.js";
import { sessionNamingChoices, setSessionClassification, setSessionTitle } from "../names.js";
import { runGitReview } from "./git-review-run.js";

/**
 * After a turn, the agent that ran it names the conversation when nobody has: a short title
 * and one of the person's labels. It is asked in a separate, tool-less session with its own
 * prompt, so the conversation itself never sees the question. A rename or a chosen label
 * always wins, and is never replaced.
 */
export interface NamingTurn {
  projectId: string;
  conversationId: string;
  cwd: string;
  harnessId: HarnessId;
  provider: string;
  modelId: string;
  /** The conversation's first message from the person, and the agent's latest answer. */
  request: string;
  answer: string;
  labels: string[];
}

export type NamingAgent = (turn: NamingTurn, prompt: string) => Promise<string>;

const TITLE_LIMIT = 80;
const EXCERPT_LIMIT = 4000;
/** Asked once per conversation in this process: a failed or useless answer is not retried every turn. */
const asked = new Set<string>();

export function namingPrompt(turn: Pick<NamingTurn, "request" | "answer" | "labels">, needs: { title: boolean; classification: boolean }): string {
  return [
    "Name a conversation between a person and a coding agent for a list of conversations. Do not answer the request itself.",
    needs.title ? "title: a short title (3 to 8 words) saying what the conversation is about, in the language of the request. No quotes, no ending period." : "",
    needs.classification ? `classification: exactly one of these labels, or null when none fits: ${JSON.stringify(turn.labels)}` : "",
    `Reply with one JSON object only, such as {${[needs.title ? '"title": "Fix login timeout"' : "", needs.classification ? `"classification": ${JSON.stringify(turn.labels[0] ?? null)}` : ""].filter(Boolean).join(", ")}}.`,
    "",
    `The person's request:\n${turn.request.slice(0, EXCERPT_LIMIT)}`,
    "",
    `The agent's latest answer:\n${turn.answer.slice(0, EXCERPT_LIMIT)}`,
  ].filter((line, index, lines) => line || lines[index - 1]).join("\n");
}

/** The usable parts of the agent's reply: a title within bounds, and a label from the person's list (in its own spelling). */
export function parseNaming(answer: string, labels: string[]): { title?: string; classification?: string } {
  const json = /\{[\s\S]*\}/.exec(answer)?.[0];
  if (!json) return {};
  let value: unknown;
  try { value = JSON.parse(json); } catch { return {}; }
  if (!value || typeof value !== "object") return {};
  const { title, classification } = value as { title?: unknown; classification?: unknown };
  const cleanTitle = typeof title === "string" ? title.replace(/\s+/g, " ").trim().replace(/^["'“]|["'”.]$/g, "").trim() : "";
  const label = typeof classification === "string" ? labels.find((candidate) => candidate.toLowerCase() === classification.trim().toLowerCase()) : undefined;
  return {
    ...(cleanTitle && cleanTitle.length <= TITLE_LIMIT ? { title: cleanTitle } : {}),
    ...(label ? { classification: label } : {}),
  };
}

const runAgent: NamingAgent = async (turn, prompt) => (await runGitReview({
  projectId: turn.projectId, cwd: turn.cwd, harnessId: turn.harnessId, provider: turn.provider, modelId: turn.modelId, thinkingLevel: "",
  selection: { scope: "worktree" }, question: "", diff: "", instructions: prompt,
})).answer;

/** Tests point `JOINT_BOB_CONVERSATION_NAMING_AGENT` at a module whose default export plays the agent. */
async function namingAgent(): Promise<NamingAgent> {
  const override = process.env.JOINT_BOB_CONVERSATION_NAMING_AGENT;
  return override ? (await import(override) as { default: NamingAgent }).default : runAgent;
}

/** Returns whether anything was saved, so the caller can tell open lists to show it. */
export async function nameConversationAfterTurn(turn: NamingTurn): Promise<boolean> {
  if (asked.has(turn.conversationId) || !turn.request.trim()) return false;
  const before = await sessionNamingChoices(turn.conversationId);
  const needs = { title: !before.titled, classification: !before.classified && turn.labels.length > 0 };
  if (!needs.title && !needs.classification) return false;
  asked.add(turn.conversationId);
  const named = parseNaming(await (await namingAgent())(turn, namingPrompt(turn, needs)), turn.labels);
  // The person may have named it while the agent was thinking.
  const now = await sessionNamingChoices(turn.conversationId);
  let saved = false;
  if (needs.title && named.title && !now.titled) { await setSessionTitle(turn.conversationId, named.title); saved = true; }
  if (needs.classification && named.classification && !now.classified) { await setSessionClassification(turn.conversationId, named.classification); saved = true; }
  return saved;
}
