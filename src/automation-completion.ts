// Automation runs are unattended: nobody is there to say "keep going", so a run is pushed until its task is done.
import type { AutoRespondConfig, AutoRespondState, AutoRespondTurn } from "./conversation-auto-respond.js";
import { classifyGoalResponse } from "./conversation-goals.js";

export const COMPLETION_CHECK_MAX_PUSHES = 10;
/** How many times a run that reports a blocker is sent back to get past it before it gives up. */
export const BLOCKER_PUSHES = 3;
/** Failures in a row (preflight, sign-in, locks) the completion check retries before the run fails. */
export const COMPLETION_CHECK_RETRIES = 6;

/** A custom responder holds the same automation slot as a completion check. Interactive responders can keep retrying. */
export function automationRetryExhausted(state: Pick<AutoRespondState, "completionCheck" | "sourceRequestId">, attempts: number, reason: string): boolean {
  return Boolean(state.completionCheck || state.sourceRequestId) && (attempts > COMPLETION_CHECK_RETRIES || reason.includes("Budget reached:"));
}

const UNATTENDED_RULES = [
  "This is an unattended automation run. Do not end your turn before the task is done.",
  "- Work another run or a person already did counts as done, for example when several automations were started for one bug and another one fixed it: verify that and say so.",
  "- When something blocks you, get past it before giving up: wait for pending checks, retry temporary failures, resolve conflicts, or take another route your instructions allow. Never bypass a security pause, assume an approval, or do anything destructive the task did not ask for.",
].join("\n");
const CLOSING_LINE = "End your final answer with exactly one line: BOB_GOAL_COMPLETE when the task is done and verified, or BOB_GOAL_BLOCKED: <what only a person can provide> when you tried to get past it and cannot.";

/** What an automation's prompt tells the agent about running unattended. */
export function automationRunInstruction(config: AutoRespondConfig): string {
  return config.completionCheck ? `${UNATTENDED_RULES}\n${CLOSING_LINE}` : UNATTENDED_RULES;
}

/** The push for a run whose automation has no responder of its own: no model judges it, the agent's closing line does. */
export function completionCheckConfig(harnessId: string): AutoRespondConfig {
  return {
    harnessId, provider: "joint-bob", modelId: "completion-check", thinkingLevel: "off", useTools: false, completionCheck: true,
    instructions: "Push the run on until the agent says the task is done.", stopInstructions: "The agent says the task is done, or stays blocked.",
    maxResponses: COMPLETION_CHECK_MAX_PUSHES,
  };
}

export type CompletionDecision = { decision: "complete" } | { decision: "push"; reason: string; reply: string } | { decision: "give-up"; reason: string };

export function completionDecision(turns: AutoRespondTurn[], pushes: number): CompletionDecision {
  const answers = turns.filter((turn) => turn.role === "assistant").map((turn) => classifyGoalResponse(turn.text));
  const last = answers.at(-1)!;
  if (last.status === "complete") return { decision: "complete" };
  if (last.status === "blocked") {
    const reports = answers.filter((answer) => answer.status === "blocked").length;
    if (reports > BLOCKER_PUSHES || pushes >= COMPLETION_CHECK_MAX_PUSHES) return { decision: "give-up", reason: `Still blocked after ${reports - 1} attempts to resolve it: ${last.blocker}` };
    return {
      decision: "push", reason: `Blocked: ${last.blocker}`,
      reply: `Do not stop at this blocker yet: ${last.blocker}\n\nTry to resolve it now. Wait for anything pending, retry what failed temporarily, or take another route your instructions allow. Finish everything that does not depend on it. Do not bypass a security pause, assume an approval or do anything destructive.\n\n${CLOSING_LINE}`,
    };
  }
  if (pushes >= COMPLETION_CHECK_MAX_PUSHES) return { decision: "give-up", reason: `The agent had not finished the task after ${pushes} pushes` };
  return {
    decision: "push", reason: "The agent has not said the task is done",
    reply: `Continue the task until it is done. Inspect the current state first and do not repeat actions that already happened or whose outcome is uncertain.\n\n${CLOSING_LINE}`,
  };
}

/** The run ended without its task done. Its automation is not broken, so it stays on. */
export class AutomationIncompleteError extends Error {}

/** How a completion-checked run went wrong, or null. A run with a responder of its own ends as that responder says. */
export function automationRunError(state: Pick<AutoRespondState, "status" | "stopKind" | "stopReason" | "completionCheck">): Error | null {
  if (state.status !== "stopped") return null;
  if (state.stopKind === "responder-failed") return new AutomationIncompleteError(`Responder failed: ${state.stopReason}`);
  if (!state.completionCheck) return null;
  if (state.stopKind === "turn-failed") return new Error(`${state.stopReason}`);
  return new AutomationIncompleteError(`Not completed: ${state.stopReason}`);
}
