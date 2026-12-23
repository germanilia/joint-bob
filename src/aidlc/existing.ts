import type { Webhook } from "../webhooks.js";
import type { AidlcAutomationSlot } from "./schema.js";

/** An automation the project already has and AI-DLC did not create. */
export interface ExistingAutomation {
  id: string;
  nodeId: string;
  nodeName: string;
  name: string;
  description: string;
  trigger: Webhook["trigger"];
  schedule: Webhook["schedule"];
  enabled: boolean;
  /** The AI-DLC job its name says it already does. The person confirms it. */
  suggestedSlot: AidlcAutomationSlot | null;
}

const CHANGE = /\b(prs?|mrs?|pull[ -]?requests?|merge[ -]?requests?)\b/i;
/** Every pattern must match the name. The first job that fits wins, so the specific ones come first. */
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

/** Each job is suggested once, for the first automation that is on (or, failing that, off). */
export function suggestJobs<T extends { id: string; name: string; enabled: boolean }>(automations: T[]): Map<string, AidlcAutomationSlot> {
  const suggested = new Map<string, AidlcAutomationSlot>();
  const taken = new Set<AidlcAutomationSlot>();
  for (const automation of [...automations].sort((a, b) => Number(b.enabled) - Number(a.enabled))) {
    const slot = JOB_PATTERNS.find(([, patterns]) => patterns.every((pattern) => pattern.test(automation.name)))?.[0];
    if (!slot || taken.has(slot)) continue;
    taken.add(slot);
    suggested.set(automation.id, slot);
  }
  return suggested;
}
