import { createHash } from "node:crypto";
import type { Webhook } from "../webhooks.js";
import { askDecisionModel } from "./classify.js";
import type { AidlcAutomationSlot } from "./schema.js";

/** An automation the project already has and AI-DLC did not create. */
export interface ExistingAutomation {
  id: string;
  nodeId: string;
  nodeName: string;
  name: string;
  description: string;
  instructions: string;
  trigger: Webhook["trigger"];
  schedule: Webhook["schedule"];
  enabled: boolean;
  /** The AI-DLC job it already does. The person confirms it. */
  suggestedSlot: AidlcAutomationSlot | null;
  /** How sure the decision model is, from 0 to 1. Null when only the name was compared. */
  confidence: number | null;
}

export interface JobMatch { slotKey: AidlcAutomationSlot | null; confidence: number | null }
type Matchable = Pick<Webhook, "id" | "name" | "description" | "trigger" | "context">;
export type JobAsker = (state: string, criteria: Record<string, string>) => Promise<{ choice: string; confidence: number }>;

/** What the decision model chooses between. The keys are the jobs, so its answer needs no translation. */
const JOB_CRITERIA: Record<AidlcAutomationSlot | "none", string> = {
  "core.issue_implementer": "Takes tasks, issues or tickets and writes the code for them, or changes a pull request after review comments.",
  "core.pr_reviewer": "Reviews pull requests or merge requests: reads or tests the change and approves it, comments on it or asks for changes.",
  "self_healing.pipeline_fixer": "Reacts to failed CI runs, builds, tests or deployments by finding the cause and fixing it.",
  "self_healing.stale_pr_cleanup": "Goes over old, conflicted, blocked or abandoned pull requests and closes, updates, nudges or flags them.",
  "ops.reliability_digest": "Reports to the team on the state of development work: stuck tasks, waiting decisions, open pull requests or failed automations.",
  "incident.error_intake": "Turns application errors, alerts or production incidents into tasks or issues, or investigates them.",
  "releases.scheduled_promotion": "Releases, deploys or promotes software to production or another environment.",
  "releases.notes": "Writes or sends release notes or a message about what a release or deployment changed.",
  none: "Something else, such as customer messages, sales or business reports, marketing, documentation, backups, cost checks or personal tasks.",
};

const CHANGE = /\b(prs?|mrs?|pull[ -]?requests?|merge[ -]?requests?)\b/i;
/** For when there is no decision model. Every pattern must match the name; the first job that fits wins, so the specific ones come first. */
const JOB_PATTERNS: Array<[AidlcAutomationSlot, RegExp[]]> = [
  ["self_healing.stale_pr_cleanup", [CHANGE, /stale|clean|obsolete|abandon/i]],
  ["core.pr_reviewer", [CHANGE, /review|\bqa\b/i]],
  ["self_healing.pipeline_fixer", [/pipeline|\bci\b|workflow|\bbuilds?\b/i, /fail|fix|repair|heal|broken/i]],
  ["releases.notes", [/releas|deploy/i, /notes?\b|changelog|announce/i]],
  ["releases.scheduled_promotion", [/releas|promot|deploy/i, /schedul|promot|prod|daily|nightly/i]],
  ["incident.error_intake", [/error|incident|exception/i, /intake|triage|alert|webhook|sentry|\b(dev|prod|production)\b/i]],
  ["core.issue_implementer", [/issues?\b|tickets?\b|tasks?\b|cards?\b/i, /implement|solve|pick|develop|handle|worker|fix/i]],
  ["ops.reliability_digest", [/digest|reliab|heartbeat|stuck|watchdog|pending/i]],
];

export function jobByName(name: string): AidlcAutomationSlot | null {
  return JOB_PATTERNS.find(([, patterns]) => patterns.every((pattern) => pattern.test(name)))?.[0] ?? null;
}

const askJob: JobAsker = (state, criteria) => askDecisionModel(state, "Which job does this automation do in a software project? Judge by what its instructions tell it to do, not by its name.", criteria);

/** Answers by what was asked, so reopening the wizard does not ask about unchanged automations again. */
const answered = new Map<string, JobMatch>();
const PARALLEL = 4;

/** Which job each automation does, read from its instructions by the decision model. `byName` is true when any was compared by name only. */
export async function matchJobs(automations: Matchable[], ask: JobAsker = askJob): Promise<{ matches: Map<string, JobMatch>; byName: boolean }> {
  const matches = new Map<string, JobMatch>();
  const waiting = [...automations];
  let byName = false;
  const work = async () => {
    for (let item = waiting.shift(); item; item = waiting.shift()) {
      const state = [`Name: ${item.name}`, `Description: ${item.description || "none"}`, `Starts: ${item.trigger === "schedule" ? "on a schedule" : "when a webhook is called"}`, `Instructions:\n${item.context}`].join("\n");
      const key = createHash("sha256").update(state).digest("hex");
      let match = answered.get(key);
      // One failure means the model is away, so the rest does not wait for it too.
      if (!match && byName) match = { slotKey: jobByName(item.name), confidence: null };
      if (!match) {
        try {
          const { choice, confidence } = await ask(state, JOB_CRITERIA);
          match = { slotKey: choice === "none" ? null : choice as AidlcAutomationSlot, confidence };
          answered.set(key, match);
        } catch (error) {
          console.warn("AI-DLC compared an automation by name only", error);
          byName = true;
          match = { slotKey: jobByName(item.name), confidence: null };
        }
      }
      matches.set(item.id, match);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return { matches, byName };
}
