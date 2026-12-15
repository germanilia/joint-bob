import { z } from "zod";
import { actingAccountFromSession, runAsAccount } from "../account-context.js";
import type { AuthSession } from "../auth.js";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { bobRow, compareRows, rowMatchesFilter, scheduleRow, webhookRow, type AutomationItem, type AutomationKind, type AutomationRow, type RowContext } from "../control-center/automations.js";
import { bobScheduleChangeSchema, bobScheduleInputSchema, createBobSchedule, deleteBobSchedule, ensureBobScheduleSchema, listBobSchedules, updateBobSchedule, type BobSchedule } from "../control-center/bob-schedules.js";
import { bobDatabase } from "../control-center/bob-store.js";
import { calendarDateSchema } from "../cron.js";
import type { Schedule } from "../schedule.js";
import { Feature, hasFeature } from "../features.js";
import { getProject } from "../store.js";
import { webhookInputSchema, WebhookError, type WebhookInput } from "../webhooks.js";
import { iconHarnessId } from "./label-icon.js";
import { projectsWithSharedNames } from "./projects.js";
import { listRuntimePeers } from "./runtime-peers.js";
import { automationOwners, runAutomationCommand } from "./routes/automations.js";
import { rearmReportTimer } from "./control-center-report-timer.js";
import { chooseTwinEdit, peerAutomations, twinEditNotices, type TwinEditConflict } from "./twin-automations.js";

/** A refusal the person can act on: nothing there, or not theirs to change. */
export class AutomationError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) { super(message); }
}

interface Entry { row: AutomationRow; automation?: AutomationItem; bob?: BobSchedule }
export interface Collected { entries: Entry[]; projects: Array<{ id: string; name: string }>; errors: string[]; notices: string[]; conflicts: TwinEditConflict[] }

const failure = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200);

/** Every scheduled task, webhook and Bob schedule the person can see, with the same fields the table shows. */
export async function collectAutomations(session: AuthSession): Promise<Collected> {
  return runAsAccount(actingAccountFromSession(session), async () => {
    const db = await bobDatabase();
    ensureBobScheduleSchema(db);
    const [projects, local, peers] = await Promise.all([projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }), getClusterNode(), listRuntimePeers()]);
    const projectNames = new Map(projects.map((project) => [project.id, project.name]));
    const nodeNames = new Map([[local.id, local.name], ...peers.map((peer) => [peer.id, peer.name] as const)]);
    const context: RowContext = { projectName: (id) => projectNames.get(id) ?? id, nodeName: (id) => nodeNames.get(id) ?? null };
    const errors: string[] = [];
    const entries: Entry[] = [];
    const seen = new Set<string>();

    // A person who signed in from another machine does not manage webhooks, so they are not listed to them either.
    const webhooksShown = hasFeature({ isRemoteLogin: session.isRemoteLogin }, Feature.SETTINGS);
    const owners = await automationOwners();
    await Promise.all(owners.map(async (owner) => {
      try {
        // Another machine's list may be the one it last gave: a twin that is away keeps its automations listed and editable.
        const { automations, stale } = owner.local
          ? { automations: (await runAutomationCommand(owner.id, { action: "list" }) as { automations: AutomationItem[] }).automations, stale: null }
          : await peerAutomations<AutomationItem>(peers.find((candidate) => candidate.id === owner.id)!);
        if (stale) errors.push(`${owner.name}: ${stale}`);
        for (const automation of automations) {
          const key = `${automation.trigger}:${automation.id}`;
          if (seen.has(key) || !projectNames.has(automation.target.projectId) || automation.trigger === "webhook" && !webhooksShown) continue;
          seen.add(key);
          const rowContext = { ...context, nodeId: owner.id };
          entries.push({ row: automation.trigger === "schedule" ? scheduleRow(automation, rowContext) : webhookRow(automation, rowContext), automation });
        }
      } catch (error) { errors.push(`${owner.name}: ${failure(error)}`); }
    }));

    for (const schedule of listBobSchedules(db, session.accountId)) entries.push({ row: bobRow(schedule, { projectName: context.projectName, nodeId: local.id, nodeName: local.name }), bob: schedule });
    entries.sort((a, b) => compareRows(a.row, b.row));
    return { entries, projects: projects.map((project) => ({ id: project.id, name: project.name })), errors, ...await twinEditNotices() };
  });
}

export async function listAutomations(session: AuthSession): Promise<{ rows: AutomationRow[]; projects: Collected["projects"]; errors: string[]; notices: string[]; conflicts: TwinEditConflict[]; timezone: string }> {
  const { entries, projects, errors, notices, conflicts } = await collectAutomations(session);
  return { rows: entries.map((entry) => entry.row), projects, errors, notices, conflicts, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

async function find(session: AuthSession, kind: AutomationKind, id: string): Promise<{ entry: Entry; collected: Collected }> {
  const collected = await collectAutomations(session);
  const entry = collected.entries.find((candidate) => candidate.row.kind === kind && candidate.row.id === id);
  if (!entry) throw new AutomationError(404, "That automation is no longer there");
  return { entry, collected };
}

function mustBeEditable(entry: Entry): void {
  if (!entry.row.editable) throw new AutomationError(403, `Only the person who made "${entry.row.name}" can change it`);
}

/** Entries matching a project filter, for the chat's list. */
export function entriesMatching(collected: Collected, filter: readonly string[]): Entry[] {
  return collected.entries.filter((entry) => rowMatchesFilter(entry.row, filter));
}

/** An automation's settings as the input that saves them again, with the changes applied. */
function automationInputOf(item: AutomationItem, changes: { name?: string; context?: string; enabled?: boolean; schedule?: Schedule } = {}): WebhookInput {
  return webhookInputSchema.parse({
    preferredModels: item.preferredModels, providerProfileId: item.providerProfileId ?? null, providerPoolId: item.providerPoolId ?? null, tags: item.tags, name: item.name, target: item.target, context: item.context, enabled: item.enabled,
    trigger: item.trigger, executionMode: item.executionMode, schedule: item.schedule, autoRespond: item.autoRespond, pauseOnFailure: item.pauseOnFailure, bypassGuardian: item.bypassGuardian,
    attachments: item.attachments, preserveFiles: item.preserveFiles, runInWorktree: item.runInWorktree, cleanupAfterRun: item.cleanupAfterRun, executionTarget: item.executionTarget, markForReview: item.markForReview, hideFromHistory: item.hideFromHistory,
    character: item.character ?? null, plan: item.plan ?? null,
    senders: item.senders, model: item.model, reasoning: item.reasoning, secretAccountIds: item.secretAccountIds, titleTemplate: item.titleTemplate,
    // A change that names a field changes it; one that leaves it out keeps what is stored.
    ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)),
  });
}

/** Keeps one side of a conflict between a change made here and one made on the twin while it was away. */
export async function chooseTwinChange(editId: string, keep: "mine" | "theirs"): Promise<void> {
  try { await chooseTwinEdit(editId, keep); } catch (error) {
    if (error instanceof WebhookError && error.statusCode === 404) throw new AutomationError(404, error.message);
    throw error;
  }
}

/** Turns a scheduled automation, a webhook automation or a Bob report on or off through the same commands the editor uses. */
export async function setAutomationEnabled(session: AuthSession, kind: AutomationKind, id: string, enabled: boolean): Promise<AutomationRow> {
  const { entry } = await find(session, kind, id);
  mustBeEditable(entry);
  await runAsAccount(actingAccountFromSession(session), async () => {
    if (entry.automation) await runAutomationCommand(entry.row.nodeId!, { action: "update", id, input: automationInputOf(entry.automation, { enabled }) });
    else {
      updateBobSchedule(await bobDatabase(), session.accountId, id, { enabled });
      rearmReportTimer();
    }
  });
  return { ...entry.row, enabled };
}

/**
 * The team a scheduled task or webhook reports each finished run to, and the teams it may choose: those hosted on the
 * machine that runs it, which is where the run ends and the report is made. Set where the automation runs.
 */
export async function automationTeamReportChoice(session: AuthSession, kind: AutomationKind, id: string): Promise<{ onRequest?: boolean; direct?:boolean; teamId: string | null; chatId: string | null; instructions: string | null; teams: Array<{ id: string; name: string; groups: Array<{ chatId: string; title: string | null }> }>; here: boolean }> {
  const { entry } = await find(session, kind, id);
  if (kind === "bob") throw new AutomationError(400, "Bob's reports are not run by a team");
  const here = entry.row.nodeId === (await getClusterNode()).id;
  if (!here) return { teamId: null, chatId: null, instructions: null, teams: [], here };
  const { hubOverview } = await import("./team-hub.js");
  const { listTeamTelegramGroups } = await import("../assistant-teams/telegram-posts.js");
  const { teamTelegramConnection } = await import("../assistant-teams/telegram-store.js");
  const local = (await hubOverview(session)).teams.filter(team => team.local && !team.shared);
  // A team without a Telegram bot has no groups to choose from.
  const teams = await Promise.all(local.map(async team => ({ id: team.id, name: team.name, groups: await teamTelegramConnection(team.id) ? await listTeamTelegramGroups(team.id) : [] })));
  const { automationTeamReport } = await import("./automation-team-reports.js");
  const saved = await automationTeamReport(kind === "schedule" ? "scheduled" : "webhook", id);
  return { onRequest: saved?.onRequest ?? false, direct: saved?.direct ?? false, teamId: saved?.teamId ?? null, chatId: saved?.chatId ?? null, instructions: saved?.instructions ?? null, teams, here };
}

export async function setAutomationTeamReportChoice(session: AuthSession, kind: AutomationKind, id: string, teamId: string | null, chatId: string | null = null, instructions: string | null = null, direct=false, onRequest=false): Promise<void> {
  const { entry } = await find(session, kind, id);
  mustBeEditable(entry);
  const choice = await automationTeamReportChoice(session, kind, id);
  if (!choice.here) throw new AutomationError(409, `Set this on ${entry.row.nodeName ?? "the machine that runs it"}, where its runs end`);
  const team = teamId ? choice.teams.find(candidate => candidate.id === teamId) : undefined;
  if (teamId && !team) throw new AutomationError(404, "That team is not hosted on this machine");
  if (chatId && !team?.groups.some(group => group.chatId === chatId)) throw new AutomationError(404, "That Telegram group is not linked to the team");
  if (onRequest && (entry.automation?.executionTarget !== "agentcore" || !chatId || direct))
    throw new AutomationError(400, "On-demand reports require AgentCore and one linked Telegram group. Turn off automatic posting.");
  const { setAutomationTeamReport } = await import("./automation-team-reports.js");
  await setAutomationTeamReport(kind === "schedule" ? "scheduled" : "webhook", id, teamId, teamId ? chatId : null, teamId ? instructions : null, direct, onRequest);
}

/** Deletes one automation. Whoever sees an automation's project may delete it; a Bob schedule is its owner's. */
export async function deleteAutomation(session: AuthSession, kind: AutomationKind, id: string): Promise<AutomationRow> {
  const { entry } = await find(session, kind, id);
  await runAsAccount(actingAccountFromSession(session), async () => {
    if (entry.automation) await runAutomationCommand(entry.row.nodeId!, { action: "delete", id });
    else {
      deleteBobSchedule(await bobDatabase(), session.accountId, id);
      rearmReportTimer();
    }
  });
  return entry.row;
}

// ── Compact forms ──────────────────────────────────────────────────────────────────────────────────────

const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const timezoneSchema = z.string().min(1).max(100).refine((value) => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}, "Unknown timezone");

const compactSchedule = z.object({
  frequency: z.enum(["once", "hourly", "daily", "weekly", "monthly"]),
  time: clockSchema,
  weekday: z.number().int().min(0).max(6).default(1),
  /** The day a one-time task runs, the first day of a monthly one (whose date it repeats on), or the first day of any other. */
  date: calendarDateSchema.nullable().optional(),
  /** The last day a repeating task may run. */
  until: calendarDateSchema.nullable().optional(),
  timezone: timezoneSchema,
}).strict();
export type CompactSchedule = z.infer<typeof compactSchedule>;

export const scheduledTaskInputSchema = z.object({
  projectId: z.string().min(1).max(240),
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(100_000),
  schedule: compactSchedule,
  enabled: z.boolean().default(true),
}).strict();
export type ScheduledTaskInput = z.input<typeof scheduledTaskInputSchema>;

export const scheduledTaskChangeSchema = z.object({
  name: z.string().trim().min(1).max(120), prompt: z.string().trim().min(1).max(100_000), schedule: compactSchedule, enabled: z.boolean(),
}).partial().strict();
export type ScheduledTaskChange = z.infer<typeof scheduledTaskChangeSchema>;

export const webhookInputCompactSchema = z.object({
  projectId: z.string().min(1).max(240),
  name: z.string().trim().min(1).max(120),
  context: z.string().trim().max(10_000).default(""),
  enabled: z.boolean().default(true),
}).strict();
export type WebhookCompactInput = z.input<typeof webhookInputCompactSchema>;

export const webhookChangeSchema = z.object({ name: z.string().trim().min(1).max(120), context: z.string().trim().max(10_000), enabled: z.boolean() }).partial().strict();

export const reportInputSchema = bobScheduleInputSchema;
export const reportChangeSchema = bobScheduleChangeSchema;

function cronSchedule(compact: CompactSchedule): Schedule {
  const hour = Number(compact.time.slice(0, 2));
  const minute = Number(compact.time.slice(3));
  const every = [0, 1, 2, 3, 4, 5, 6];
  const days = { ...compact.date ? { startDate: compact.date } : {}, ...compact.until && compact.frequency !== "once" ? { endDate: compact.until } : {} };
  const base = { hour, minute, weekday: compact.weekday, timezone: compact.timezone, ...days };
  if (compact.frequency === "once" || compact.frequency === "monthly" || compact.frequency === "weekly") return { frequency: compact.frequency, ...base };
  if (compact.frequency === "hourly") return { frequency: "hourly", intervalHours: 1, startHour: hour, days: every, ...base };
  return { frequency: "daily", days: every, ...base };
}

async function mustSeeProject(session: AuthSession, projectId: string): Promise<string> {
  const projects = await runAsAccount(actingAccountFromSession(session), () => projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }));
  const project = projects.find((candidate) => candidate.id === projectId);
  if (!project) throw new AutomationError(404, "That project is not available to you");
  return project.name;
}

/** The agent a new scheduled task runs with when nobody chose one: the node's usual helper agent. */
function defaultEngine(): string {
  try { return iconHarnessId(); } catch { throw new AutomationError(409, "No agent is set up on this machine to run scheduled tasks"); }
}

export async function createScheduledTask(session: AuthSession, raw: ScheduledTaskInput): Promise<AutomationItem> {
  const input = scheduledTaskInputSchema.parse(raw);
  await mustSeeProject(session, input.projectId);
  return runAsAccount(actingAccountFromSession(session), async () => {
    const local = await getClusterNode();
    if (!await getProject(input.projectId)) throw new AutomationError(409, "This project is not on this machine, so a scheduled task cannot be created here");
    const body = webhookInputSchema.parse({ name: input.name, target: { kind: "project", projectId: input.projectId, engine: defaultEngine() }, context: input.prompt, enabled: input.enabled, trigger: "schedule", schedule: cronSchedule(input.schedule) });
    const { automation } = await runAutomationCommand(local.id, { action: "create", input: body }) as { automation: AutomationItem };
    return automation;
  });
}

export async function updateScheduledTask(session: AuthSession, id: string, raw: ScheduledTaskChange): Promise<void> {
  const change = scheduledTaskChangeSchema.parse(raw);
  const { entry } = await find(session, "schedule", id);
  mustBeEditable(entry);
  if (change.schedule && entry.row.edit.kind === "schedule" && !entry.row.edit.simple) throw new AutomationError(409, "This schedule has options the quick editor cannot show; open it in the editor");
  const input = automationInputOf(entry.automation!, { name: change.name, context: change.prompt, enabled: change.enabled, ...(change.schedule ? { schedule: cronSchedule(change.schedule) } : {}) });
  await runAsAccount(actingAccountFromSession(session), () => runAutomationCommand(entry.row.nodeId!, { action: "update", id, input }));
}

export async function createWebhookCompact(session: AuthSession, raw: WebhookCompactInput): Promise<{ automation: AutomationItem; secret: string | null; bases: Array<{ id: string; label: string; base: string }> }> {
  const input = webhookInputCompactSchema.parse(raw);
  await mustSeeProject(session, input.projectId);
  if (!hasFeature({ isRemoteLogin: session.isRemoteLogin }, Feature.SETTINGS)) throw new AutomationError(403, "Webhooks are managed on the machine you sign in at home");
  const body = webhookInputSchema.parse({ name: input.name, target: { kind: "project", projectId: input.projectId }, context: input.context, enabled: input.enabled });
  return await runAsAccount(actingAccountFromSession(session), () => runAutomationCommand(undefined, { action: "create", input: body })) as Awaited<ReturnType<typeof createWebhookCompact>>;
}

export async function updateWebhookCompact(session: AuthSession, id: string, raw: z.infer<typeof webhookChangeSchema>): Promise<void> {
  const change = webhookChangeSchema.parse(raw);
  const { entry } = await find(session, "webhook", id);
  mustBeEditable(entry);
  await runAsAccount(actingAccountFromSession(session), () => runAutomationCommand(entry.row.nodeId!, { action: "update", id, input: automationInputOf(entry.automation!, change) }));
}

/** Resolves the projects a report covers: every one must be visible to the person. */
async function reportProjects(session: AuthSession, projectIds: readonly string[]): Promise<void> {
  const visible = new Set((await runAsAccount(actingAccountFromSession(session), () => projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }))).map((project) => project.id));
  const unknown = projectIds.filter((id) => !visible.has(id));
  if (unknown.length) throw new AutomationError(404, "A project in that report is not available to you");
}

export async function createReport(session: AuthSession, raw: z.input<typeof reportInputSchema>): Promise<BobSchedule> {
  const input = reportInputSchema.parse(raw);
  await reportProjects(session, input.projectIds);
  const schedule = createBobSchedule(await bobDatabase(), session.accountId, input);
  rearmReportTimer();
  return schedule;
}

export async function updateReport(session: AuthSession, id: string, raw: z.input<typeof reportChangeSchema>): Promise<BobSchedule> {
  const change = reportChangeSchema.parse(raw);
  if (change.projectIds) await reportProjects(session, change.projectIds);
  const schedule = updateBobSchedule(await bobDatabase(), session.accountId, id, change);
  if (!schedule) throw new AutomationError(404, "That report is no longer there");
  rearmReportTimer();
  return schedule;
}
