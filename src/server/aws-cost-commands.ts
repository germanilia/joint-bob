// Everything that can be asked of a project's AWS costs, as commands: by the page of this machine, or signed by another
// machine that shares the project (aws-cost-peers.ts).
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ACCESS_POLICY, testAccess, type AccessResult } from "../aws-costs/access.js";
import { INSTANT_POLICY } from "../aws-costs/instant.js";
import { awsCostSettingsSchema, channelsSchema, defaultAccount, defaultSettings, PERIODS, reportContentSchema, type AwsCostSettings, type Channels } from "../aws-costs/config.js";
import { baseOf, credentialSourceSchema, machineProfiles, type CredentialSource } from "../aws-costs/credentials.js";
import { regionSchema } from "../aws-costs/regions.js";
import { pickedAccounts } from "../aws-costs/snapshot.js";
import { getBoard, getMonitor, monitorsOf, type Board } from "../aws-costs/store.js";
import { listNtfyServices } from "../ntfy.js";
import { nextCronRun, timezoneSchema, type Schedule } from "../schedule.js";
import { NotFoundError } from "../not-found.js";
import { awsAccountCredentials, isSecretAccountAllowedForProject, listSecretAccounts } from "../secrets.js";
import { getProject } from "../store.js";
import { analyseCosts, answerCostQuestion, answeringQuestion, draftFromWords } from "./aws-cost-ai.js";
import { awsCostDatabase } from "./aws-cost-database.js";
import { deliverCostMessage } from "./aws-cost-delivery.js";
import { deleteReport, makeAskedReport, readReport, reportInWork } from "./aws-cost-reports.js";
import { costActivity, costBoard, costBreakdown, costStatus } from "./aws-cost-view.js";
import { setUpInstant } from "./aws-cost-watch.js";
import { checkAwsCosts, checkForViewer, removeAwsCosts, saveAwsCosts } from "./aws-costs.js";
import { destinations } from "./telegram-delivery.js";

export class AwsCostError extends Error {
  readonly expose = true;
  constructor(readonly status: number, message: string) { super(message); this.name = "AwsCostError"; }
}

const projectId = z.string().min(1).max(200), id = z.string().uuid(), period = z.enum(PERIODS), words = z.string().trim().min(3).max(1000);
/** Accounts of the board; all that are followed when none is named. */
const accounts = z.array(id).max(50);
export const costCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), projectId }).strict(),
  /** `watching`: someone has the page open now, so what is read by a schedule is kept current by the minute. */
  z.object({ action: z.literal("board"), projectId, accounts, period, watching: z.boolean() }).strict(),
  z.object({ action: z.literal("breakdown"), projectId, accounts, period, dimension: z.string().regex(/^(usage|region|account|tag:.{1,128})$/) }).strict(),
  z.object({ action: z.literal("activity"), projectId, accounts, only: z.enum(["change", "event"]).nullable(), page: z.number().int().min(0).max(200) }).strict(),
  z.object({ action: z.literal("report"), projectId, id }).strict(),
  z.object({ action: z.literal("options"), projectId, timezone: timezoneSchema }).strict(),
  z.object({ action: z.literal("test-access"), projectId, credentials: credentialSourceSchema, /** One of the regions chosen by hand. */ region: regionSchema.nullable(), /** The bill too, which AWS charges for. */ bill: z.boolean() }).strict(),
  z.object({ action: z.literal("test-alert"), projectId, channels: channelsSchema }).strict(),
  z.object({ action: z.literal("draft"), projectId, what: z.enum(["schedule", "rule"]), words, timezone: timezoneSchema }).strict(),
  /** `replaces`: when the settings these are based on were saved, null for a project without any. */
  z.object({ action: z.literal("save"), projectId, settings: awsCostSettingsSchema, replaces: z.number().int().nullable() }).strict(),
  z.object({ action: z.literal("remove"), projectId }).strict(),
  z.object({ action: z.literal("check"), projectId, accounts }).strict(),
  z.object({ action: z.literal("set-up-instant"), projectId, account: id }).strict(),
  z.object({ action: z.literal("analyse"), projectId }).strict(),
  z.object({ action: z.literal("ask"), projectId, accounts, question: words }).strict(),
  z.object({ action: z.literal("create-report"), projectId, content: reportContentSchema }).strict(),
  z.object({ action: z.literal("delete-report"), projectId, id }).strict(),
]);
export type CostCommand = z.infer<typeof costCommandSchema>;

/** Who asks. `accountId` is the person whose credentials and channels the settings they save will use. */
export interface Caller { accountId: string | null; /** The admin of this machine. */ admin: boolean; /** False for a machine that only shares the project: it may look. */ write: boolean }

const READING = new Set<CostCommand["action"]>(["status", "board", "breakdown", "activity", "report"]);

/** The credentials of the machine itself reach further than one project, so they are for its admin to give. */
function assertCredentials(credentials: CredentialSource, project: string, { admin }: Caller): void {
  const source = baseOf(credentials);
  if (source.kind !== "account") {
    if (!admin) throw new AwsCostError(403, "Only this machine's admin can use its AWS role or its AWS profiles. Choose an access key from Secrets.");
    return;
  }
  try { awsAccountCredentials(source.accountId); }
  catch (error) {
    // Settings saved earlier can still name a key that was deleted since, or that this person may not see.
    if (error instanceof NotFoundError) throw new AwsCostError(409, "An AWS access key chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account.");
    throw error;
  }
  if (!isSecretAccountAllowedForProject(source.accountId, project)) throw new AwsCostError(400, "This AWS account in Secrets is not available to this project");
}

const telegramGroups = async ({ admin }: Caller) => admin ? await destinations() as Array<{ teamId: string; chatId: string; bot: string }> : [];

async function assertChannels(all: Channels[], caller: Caller): Promise<void> {
  const servers = listNtfyServices(), groups = await telegramGroups(caller);
  for (const { ntfy, telegram } of all) {
    if (ntfy && !servers.some((server) => server.id === ntfy.serviceId)) throw new AwsCostError(400, "Choose an ntfy server that is saved in Settings → Notifications");
    if (telegram && !groups.some((group) => group.teamId === telegram.teamId && group.chatId === telegram.chatId)) throw new AwsCostError(400, "Choose a Telegram group that is connected on this machine");
  }
}

function assertRuns(schedule: Schedule): void {
  try { nextCronRun(schedule, Date.now()); }
  catch { throw new AwsCostError(400, "One of the schedules has no run in the next sixteen days. Choose other days or times."); }
}

/** Settings may only name what the person who saves them may use. */
async function assertUsable(settings: AwsCostSettings, project: string, caller: Caller): Promise<void> {
  [...settings.accounts.flatMap(({ scanSeconds, schedule }) => scanSeconds === null ? [schedule] : []), settings.analysis.schedule, ...settings.reports.map((plan) => plan.schedule)].forEach(assertRuns);
  for (const { credentials } of settings.accounts) assertCredentials(credentials, project, caller);
  await assertChannels([...settings.rules, ...settings.reports].map((item) => item.channels), caller);
}

/** An account belongs to one board, with everything that was read of it. */
function assertOwnAccounts(db: DatabaseSync, { accounts }: AwsCostSettings, project: string): void {
  if (accounts.some(({ id }) => (getMonitor(db, id)?.projectId ?? project) !== project)) throw new AwsCostError(400, "One of these AWS accounts is on the board of another project. Add it here as a new one.");
}

/** What the settings page offers to choose from: the access keys in Secrets, and what this machine itself has. */
async function costOptions(project: string, caller: Caller, timezone: string) {
  const secrets = (await listSecretAccounts()).filter((account) => account.provider === "aws" && !account.websiteOrigin && isSecretAccountAllowedForProject(account.id, project));
  return { secrets: secrets.map(({ id, label }) => ({ id, label })), machineCredentials: caller.admin, profiles: caller.admin ? await machineProfiles() : [], ntfy: listNtfyServices().map(({ id, name }) => ({ id, name })), telegram: await telegramGroups(caller),
    defaults: defaultSettings(timezone), account: defaultAccount(timezone), policy: ACCESS_POLICY, instantPolicy: INSTANT_POLICY };
}

async function tryAccess(credentials: CredentialSource, region: string | null, bill: boolean): Promise<AccessResult> {
  try { return await testAccess(credentials, region, bill); }
  catch (error) { throw new AwsCostError(400, `These credentials do not work: ${(error as Error).message}`); }
}

function assertRead(db: DatabaseSync, board: Board): void {
  if (!monitorsOf(db, board).some(({ state }) => state.account)) throw new AwsCostError(409, "Nothing was read from AWS yet. Wait for the first check.");
}

/** Sets the instant events of one of the accounts up again. */
function putInOrder(db: DatabaseSync, board: Board, id: string): void {
  const monitor = monitorsOf(db, board).find((item) => item.id === id);
  if (!monitor?.state.account) throw new AwsCostError(409, "Nothing was read from this AWS account yet. Wait for the first check.");
  if (!monitor.settings.security.instant) throw new AwsCostError(409, "Instant events are switched off");
  void setUpInstant(monitor);
}

/** What needs a project whose costs are followed. */
async function onBoard(command: CostCommand, db: DatabaseSync, board: Board, project: { id: string; name: string }): Promise<unknown> {
  switch (command.action) {
    case "breakdown": return costBreakdown(db, board, command, command.dimension);
    case "activity": return costActivity(db, board, command.accounts, command.only, command.page);
    case "report": {
      const report = readReport(db, project.id, command.id);
      if (!report) throw new AwsCostError(404, "This report was deleted");
      return report;
    }
    case "remove": return { ok: true, left: await removeAwsCosts(project.id) };
    case "set-up-instant": putInOrder(db, board, command.account); break;
    case "check": for (const { id } of pickedAccounts(monitorsOf(db, board), command.accounts)) void checkAwsCosts(id, true); break;
    case "analyse": assertRead(db, board); void analyseCosts(project.id, "asked"); break;
    case "ask":
      assertRead(db, board);
      if (answeringQuestion(project.id)) throw new AwsCostError(409, "Another question is being answered. Ask again when it is done.");
      void answerCostQuestion(project.id, command.question, command.accounts);
      break;
    case "create-report":
      assertRead(db, board);
      if (reportInWork(project.id)) throw new AwsCostError(409, "Another report is being made. Try again when it is done.");
      void makeAskedReport(db, board, project.name, command.content);
      break;
    case "delete-report": await deleteReport(db, project.id, command.id); break;
  }
  return { ok: true };
}

/** Runs a command for someone who may see the project; what they may not do is refused here. */
export async function runCostCommand(command: CostCommand, caller: Caller): Promise<unknown> {
  const project = await getProject(command.projectId);
  if (!project) throw new AwsCostError(404, "Project not found");
  const db = await awsCostDatabase(), board = getBoard(db, project.id), canChange = caller.write && (!board || caller.admin || board.ownerAccountId === caller.accountId);
  if (!canChange && !READING.has(command.action)) throw new AwsCostError(403, "Only the person who set up these costs, or this machine's admin, can do that");
  switch (command.action) {
    case "status": return board ? costStatus(db, board) : null;
    case "board":
      if (command.watching && caller.write) await checkForViewer(project.id);
      return { canChange, costs: board ? costBoard(db, board, command, canChange) : null };
    case "options": return costOptions(project.id, caller, command.timezone);
    case "test-access":
      assertCredentials(command.credentials, project.id, caller);
      return tryAccess(command.credentials, command.region, command.bill);
    case "test-alert":
      await assertChannels([command.channels], caller);
      return deliverCostMessage(project.id, caller.accountId, command.channels, { title: `${project.name}: test`, text: "This is how an alert about AWS costs reaches you.", page: "alerts" });
    case "draft":
      try { return await draftFromWords(project.id, command.what, command.words, command.timezone); }
      catch (error) { throw new AwsCostError(502, (error as Error).message); }
    case "save": {
      await assertUsable(command.settings, project.id, caller);
      assertOwnAccounts(db, command.settings, project.id);
      const left = await saveAwsCosts(project.id, caller.accountId, command.settings, command.replaces);
      if (!left) throw new AwsCostError(409, "These settings were changed somewhere else in the meantime. The page has them now, so make your change again.");
      return { ok: true, left };
    }
  }
  if (!board) throw new AwsCostError(404, "AWS costs are not set up for this project");
  return onBoard(command, db, board, project);
}
