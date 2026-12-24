import type { AutomationExecution } from "../automation-executions.js";
import type { Schedule } from "../schedule.js";
import type { CronRun } from "../cron.js";
import type { Webhook, WebhookDelivery } from "../webhooks.js";
import { characterOf, type AutomationCharacter, type AutomationPlan } from "../automation-plan.js";
import type { AutomationRunPlanState } from "../automation-plan-runs.js";
import type { BobSchedule } from "./bob-schedules.js";

/** What the Automations table lists: scheduled tasks and webhooks of the projects, and the schedules Bob owns. */
export type AutomationKind = "schedule" | "webhook" | "bob";

export interface AutomationLast {
  state: "ok" | "failed" | "running" | "never" | "paused" | "skipped" | "refused";
  /** When it last ran or was last called. */
  at: string | null;
  /** The error, or what was skipped and why. */
  detail: string | null;
}

export type ExecutionSummary = Pick<AutomationExecution, "requestId" | "sessionId" | "status" | "startedAt" | "finishedAt">;

export type AutomationIssue = { requestId: string; at: string; status: "failed" | "interrupted" | "missed"; steps: string[] };

export interface AutomationRow {
  kind: AutomationKind;
  id: string;
  name: string;
  /** A second line under the name: what a task asks for, what a webhook tells the agent. */
  detail: string;
  enabled: boolean;
  /** Null for Bob's own schedules, which cover several or all projects. */
  projectId: string | null;
  projectName: string;
  /** The projects it covers; empty for a Bob schedule that covers all of them. */
  projectIds: string[];
  /** Whether it works for the projects it names, or generally: an assistant's, or a report on every project. */
  scope: "project" | "general";
  /** AI-DLC created it for its project and keeps its instructions and trigger. */
  aidlc: boolean;
  /** The machine that stores and runs it. */
  nodeId: string | null;
  nodeName: string | null;
  when: string;
  last: AutomationLast;
  /** Anyone who can see the automation may edit it. Bob's reports are listed only to their owner. */
  editable: boolean;
  /** Resolved worker character from the cast (Alex, Maya, Jonah). */
  character: AutomationCharacter;
  /** Explicitly assigned character, or null when auto-assigned. */
  characterAssigned: AutomationCharacter | null;
  /** Versioned phase plan when drafted or edited. */
  plan: AutomationPlan | null;
  /** Count of currently queued or running executions. */
  activeRuns: number;
  latestExecution?: ExecutionSummary;
  recentIssues?: AutomationIssue[];
  alertsManaged?: boolean;
  /** Most recent run's live phase or evaluated phase verdicts. */
  latestPlanState: AutomationRunPlanState | null;
  /** What the compact editor starts from. */
  edit: AutomationEdit;
}

export type AutomationEdit =
  | {
    kind: "schedule"; prompt: string; frequency: "once" | "hourly" | "daily" | "weekly" | "monthly"; time: string; weekday: number; timezone: string;
    /** The day it runs (once), repeats on (monthly) or starts on, and the last day it may run. */
    date: string | null; until: string | null;
    /** False for a schedule the compact editor cannot express (every few minutes, quiet hours). */ simple: boolean;
  }
  | { kind: "webhook"; context: string }
  | { kind: "bob"; report: "morning" | "evening"; time: string; timezone: string };

export const ALL_PROJECTS = "All projects";
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (value: number): string => String(value).padStart(2, "0");
export const clock = (hour: number, minute: number): string => `${pad(hour)}:${pad(minute)}`;

function daysText(days: number[] | undefined): string {
  if (!days || days.length === 7) return "";
  return ` · ${[...days].sort((a, b) => a - b).map((day) => DAY_NAMES[day]).join(", ")}`;
}

const ordinal = (day: number): string => `${day}${day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th"}`;

/** "Once 2026-11-12 14:30", "Daily 08:00 · from 2026-11-12 · until 2026-12-31", "Monthly on the 15th 09:00", "Mon 08:00". */
export function describeSchedule(schedule: Schedule): string {
  if (schedule.frequency === "once") return `Once ${schedule.startDate} ${clock(schedule.hour, schedule.minute)}`;
  const from = schedule.startDate && schedule.frequency !== "monthly" ? ` · from ${schedule.startDate}` : "";
  const until = schedule.endDate ? ` · until ${schedule.endDate}` : "";
  return `${repeatText(schedule)}${from}${until}`;
}

function repeatText(schedule: Schedule): string {
  switch (schedule.frequency) {
    case "once": return "Once";
    case "monthly": return `Monthly on the ${ordinal(Number(schedule.startDate!.slice(8)))} ${clock(schedule.hour, schedule.minute)}`;
    case "minutely": return `${schedule.intervalMinutes === 1 ? "Every minute" : `Every ${schedule.intervalMinutes} minutes`}${daysText(schedule.days)}`;
    case "hourly": {
      const every = schedule.intervalHours ?? 1;
      return `${every === 1 ? "Every hour" : `Every ${every} hours`} at :${pad(schedule.minute)}${daysText(schedule.days)}`;
    }
    case "daily": return `Daily ${[clock(schedule.hour, schedule.minute), ...schedule.additionalTimes ?? []].sort().join(", ")}${daysText(schedule.days)}`;
    case "weekly": return `${DAY_NAMES[schedule.weekday]} ${clock(schedule.hour, schedule.minute)}`;
  }
}

/** Whether the compact editor can show and rewrite this schedule without losing something. */
export function isSimpleSchedule(schedule: Schedule): boolean {
  if (schedule.additionalTimes || schedule.quietStart || schedule.frequency === "minutely") return false;
  if (schedule.frequency === "hourly") return (schedule.intervalHours ?? 1) === 1 && schedule.startHour !== undefined;
  return !schedule.days || schedule.days.length === 7 || schedule.frequency === "weekly";
}

/** What a list says about an automation: its settings and the last thing that happened to it. */
export type AutomationItem = Webhook & {
  lastDelivery: WebhookDelivery | null;
  lastRun: CronRun | null;
  activeRuns?: number;
  latestExecution?: ExecutionSummary;
  recentIssues?: AutomationIssue[];
  alertsManaged?: boolean;
  latestPlanState?: AutomationRunPlanState | null;
};

/** Built-in stages are available even on first load or while the owner drafts detailed checkpoints. */
function flowPlan(worker: AutomationItem): AutomationPlan {
  if (worker.plan?.phases.length) return worker.plan;
  const command = worker.executionMode === "command";
  return { version: 1, automatic: true, draftedAt: null, phases: [
    { id: "accepted", name: worker.trigger === "schedule" ? "Schedule due" : "Accept webhook", question: "Was the run accepted?" },
    { id: "started", name: command ? "Run command" : "Run agent", question: "Did execution start?" },
    { id: "completed", name: command ? "Check exit status" : "Check result", question: "Did the run finish successfully?" },
  ] };
}

function automationDescription(item: AutomationItem): string {
  if (item.description) return item.description;
  if (item.executionMode === "command") {
    return item.trigger === "schedule" ? "Runs a scheduled command." : "Runs a command when a webhook arrives.";
  }
  return item.context.replace(/\s+/g, " ").trim().slice(0, 140) || targetText(item);
}

function lastOfTask(task: Pick<AutomationItem, "enabled" | "lastRun">): AutomationLast {
  const run = task.lastRun;
  if (!run) return { state: task.enabled ? "never" : "paused", at: null, detail: null };
  const at = new Date(run.finishedAt ?? run.dueAt).toISOString();
  if (run.status === "waiting" || run.status === "running") return { state: "running", at, detail: null };
  if (!task.enabled) return { state: "paused", at, detail: run.status === "failed" ? run.error : null };
  return { state: run.status === "failed" ? "failed" : "ok", at, detail: run.error };
}

export interface RowContext {
  projectName(projectId: string): string;
  nodeName(nodeId: string): string | null;
}

/** AI-DLC tags what it creates, which is also how another machine's automations are recognised. */
function scopeOf(automation: Webhook): Pick<AutomationRow, "scope" | "aidlc"> {
  return { scope: automation.target.kind === "assistant" ? "general" : "project", aidlc: automation.tags.manualTags.includes("aidlc") };
}

export function scheduleRow(task: AutomationItem, context: RowContext & { nodeId: string }): AutomationRow {
  const schedule = task.schedule!;
  const projectId = task.target.projectId;
  return {
    kind: "schedule", id: task.id, name: task.name, detail: automationDescription(task), enabled: task.enabled,
    projectId, projectName: context.projectName(projectId), projectIds: [projectId], ...scopeOf(task),
    nodeId: context.nodeId, nodeName: context.nodeName(context.nodeId), when: task.executionMode === "command" ? `${describeSchedule(schedule)} · command` : describeSchedule(schedule), last: lastOfTask(task),
    editable: true,
    character: characterOf(task.id, task.character),
    characterAssigned: task.character ?? null,
    plan: flowPlan(task),
    activeRuns: task.activeRuns ?? 0,
    latestExecution: task.latestExecution,
    recentIssues: task.recentIssues,
    alertsManaged: task.alertsManaged,
    latestPlanState: task.latestPlanState ?? null,
    edit: {
      kind: "schedule", prompt: task.context, frequency: schedule.frequency === "minutely" ? "daily" : schedule.frequency,
      time: clock(schedule.startHour ?? schedule.hour, schedule.minute), weekday: schedule.weekday, timezone: schedule.timezone,
      date: schedule.startDate ?? null, until: schedule.endDate ?? null, simple: isSimpleSchedule(schedule),
    },
  };
}

function targetText(hook: Webhook): string {
  if (hook.executionMode === "command") return "Runs a command";
  if (hook.target.kind === "assistant") return "Goes to a personal assistant";
  return hook.target.kind === "project" ? "Starts a conversation" : "Adds to a conversation";
}

export function webhookRow(hook: AutomationItem, context: RowContext & { nodeId: string }): AutomationRow {
  const senders = hook.senders ? `${hook.senders.allowed.length} allowed sender${hook.senders.allowed.length === 1 ? "" : "s"}` : "anyone with the address";
  const delivery = hook.lastDelivery;
  const last: AutomationLast = !hook.enabled ? { state: "paused", at: hook.lastReceivedAt, detail: null }
    : delivery ? { state: delivery.status === "delivered" ? "ok" : delivery.status === "failed" ? "failed" : "refused", at: delivery.at, detail: delivery.status === "delivered" ? null : delivery.detail }
    : { state: hook.lastReceivedAt ? "ok" : "never", at: hook.lastReceivedAt, detail: null };
  return {
    kind: "webhook", id: hook.id, name: hook.name, detail: automationDescription(hook), enabled: hook.enabled,
    projectId: hook.target.projectId, projectName: context.projectName(hook.target.projectId), projectIds: [hook.target.projectId], ...scopeOf(hook),
    nodeId: context.nodeId, nodeName: context.nodeName(context.nodeId), when: `${targetText(hook)} · ${senders}`, last,
    editable: true,
    character: characterOf(hook.id, hook.character),
    characterAssigned: hook.character ?? null,
    plan: flowPlan(hook),
    activeRuns: hook.activeRuns ?? 0,
    latestExecution: last.state === "ok" || last.state === "failed" && hook.latestExecution?.status === "failed" ? hook.latestExecution : undefined,
    recentIssues: hook.recentIssues,
    alertsManaged: hook.alertsManaged,
    latestPlanState: hook.latestPlanState ?? null,
    edit: { kind: "webhook", context: hook.context },
  };
}

export function bobRow(schedule: BobSchedule, context: Pick<RowContext, "projectName"> & { nodeId: string; nodeName: string | null }): AutomationRow {
  const where = schedule.projectIds.length ? schedule.projectIds.map(context.projectName).join(", ") : ALL_PROJECTS;
  const last: AutomationLast = schedule.lastRun === null
    ? { state: schedule.enabled ? "never" : "paused", at: null, detail: null }
    : { state: schedule.lastStatus === "ok" ? "ok" : schedule.lastStatus === "failed" ? "failed" : "skipped", at: new Date(schedule.lastRun).toISOString(), detail: schedule.lastNote };
  return {
    kind: "bob", id: schedule.id, name: schedule.name,
    detail: schedule.report === "morning" ? "What finished overnight, what is still running, what waits for you, failed runs, spend" : "What got done today, what is still running, what waits for you, failed runs, cost by project",
    enabled: schedule.enabled, projectId: null, projectName: where, projectIds: schedule.projectIds, scope: schedule.projectIds.length ? "project" : "general", aidlc: false, nodeId: context.nodeId, nodeName: context.nodeName,
    when: `Daily ${clock(schedule.hour, schedule.minute)} · Bob's chat`, last: schedule.enabled ? last : { ...last, state: "paused" }, editable: true,
    character: characterOf(schedule.id, null),
    characterAssigned: null,
    plan: { version: 1, automatic: true, draftedAt: null, phases: [
      { id: "collect", name: "Collect activity", question: "Was project activity collected?" },
      { id: "report", name: "Write report", question: "Was the report written in Bob’s chat?" },
    ] },
    activeRuns: 0,
    latestPlanState: null,
    edit: { kind: "bob", report: schedule.report, time: clock(schedule.hour, schedule.minute), timezone: schedule.timezone },
  };
}

/** A row follows the project filter when it belongs to a chosen project; Bob's schedules also show when they cover all projects. */
export function rowMatchesFilter(row: Pick<AutomationRow, "kind" | "projectIds">, filter: readonly string[]): boolean {
  if (!filter.length) return true;
  if (row.kind === "bob" && !row.projectIds.length) return true;
  return row.projectIds.some((id) => filter.includes(id));
}

/** The kinds sort the way the mock lists them: Bob's schedules first, then tasks, then webhooks; by name inside each. */
export function compareRows(a: Pick<AutomationRow, "kind" | "name">, b: Pick<AutomationRow, "kind" | "name">): number {
  const order: Record<AutomationKind, number> = { bob: 0, schedule: 1, webhook: 2 };
  return order[a.kind] - order[b.kind] || a.name.localeCompare(b.name);
}
