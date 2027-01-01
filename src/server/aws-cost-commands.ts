// Everything that can be asked of a project's Control panel, as commands: by the page of this machine, or signed by another
// machine that shares the project (aws-cost-peers.ts).
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isMonitor } from "../../public/app/aws-costs-monitors.js";
import { ACCESS_POLICY, testAccess, type AccessResult } from "../aws-costs/access.js";
import { alertSchema } from "../aws-costs/analysis.js";
import { dismiss, dismissedItemSchema, putBack } from "../aws-costs/dismissed.js";
import { INSTANT_POLICY } from "../aws-costs/instant.js";
import { awsCostSettingsSchema, channelsSchema, defaultAccount, defaultOpenAiAccount, defaultSettings, PERIODS, reportContentSchema, SERVICE_NAMES, serviceOf, type AwsCostSettings, type Channels, type Service } from "../aws-costs/config.js";
import { baseOf, credentialSourceSchema, machineProfiles, type CredentialSource } from "../aws-costs/credentials.js";
import { KILL_POLICY } from "../aws-costs/kill.js";
import { organizationBehind, testOpenAiAccess } from "../aws-costs/openai.js";
import { openAiClient } from "../aws-costs/openai-client.js";
import { regionSchema } from "../aws-costs/regions.js";
import { pickedAccounts } from "../aws-costs/snapshot.js";
import { getBoard, getMonitor, monitorsOf, type Board, type Owner } from "../aws-costs/store.js";
import { listNtfyServices } from "../ntfy.js";
import { nextCronRun, timezoneSchema, type Schedule } from "../schedule.js";
import { NotFoundError } from "../not-found.js";
import { accountOfSomeoneElse } from "../ownership.js";
import { attachedSecretAccounts, awsAccountCredentials, isSecretAccountAllowedForProject, isSecretAccountMeantForProject, listSecretAccounts, OPENAI_ADMIN_PREFIX, openAiAdminAccounts, openAiAdminKey, saveSecretAccount } from "../secrets.js";
import { getProject } from "../store.js";
import { analyseCosts, answerCostQuestion, answeringQuestion, draftFromWords } from "./aws-cost-ai.js";
import { asPerson, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { deliverCostMessage } from "./aws-cost-delivery.js";
import { previewKill, useKill } from "./aws-cost-kill.js";
import { AwsCostError } from "./aws-cost-link.js";
import { deleteReport, makeAskedReport, readReport, reportInWork } from "./aws-cost-reports.js";
import { tryAlert, tryMonitor } from "./aws-cost-try.js";
import { costActivity, costBoard, costBreakdown, costStatus, withoutKills } from "./aws-cost-view.js";
import { setUpInstant } from "./aws-cost-watch.js";
import { checkAwsCosts, checkForViewer, removeAwsCosts, saveAwsCosts } from "./aws-costs.js";
import { destinations } from "./telegram-delivery.js";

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
  /** `service` as an account has it: an account of AWS without one. */
  z.object({ action: z.literal("test-access"), projectId, service: z.literal("openai").optional(), credentials: credentialSourceSchema, /** One of the regions chosen by hand. */ region: regionSchema.nullable(), /** The bill too, which AWS charges for. */ bill: z.boolean() }).strict(),
  /** An admin key of an organization of OpenAI, which is kept in Secrets of the machine that reads the costs. */
  z.object({ action: z.literal("save-key"), projectId, label: z.string().trim().min(1).max(64), key: z.string().trim().max(500).regex(/^sk-admin-[\w-]{10,}$/, `This is no whole admin key of OpenAI. One begins with ${OPENAI_ADMIN_PREFIX}`) }).strict(),
  z.object({ action: z.literal("test-alert"), projectId, channels: channelsSchema }).strict(),
  /** `rule`: the alert as it is, for words that say what to change about it, and `issue` what the person is looking at. */
  z.object({ action: z.literal("draft"), projectId, what: z.enum(["schedule", "rule"]), words, timezone: timezoneSchema, rule: alertSchema.optional(), issue: z.string().trim().min(1).max(2000).optional() }).strict(),
  /** `rule`: an alert that is there, as it would be after a change. */
  z.object({ action: z.literal("try-alert"), projectId, id, rule: alertSchema }).strict(),
  /** `rule`: a monitor that is being set up, to see what it would watch and what is wrong there now. */
  z.object({ action: z.literal("look"), projectId, rule: alertSchema.refine(isMonitor, "Only a monitor can look at something") }).strict(),
  /** `replaces`: when the settings these are based on were saved, null for a project without any. */
  z.object({ action: z.literal("save"), projectId, settings: awsCostSettingsSchema, replaces: z.number().int().nullable() }).strict(),
  z.object({ action: z.literal("remove"), projectId }).strict(),
  z.object({ action: z.literal("check"), projectId, accounts }).strict(),
  z.object({ action: z.literal("set-up-instant"), projectId, account: id }).strict(),
  z.object({ action: z.literal("kill-preview"), projectId, account: id }).strict(),
  /** `confirm`: the account's name, as the person typed it. */
  z.object({ action: z.literal("kill"), projectId, account: id, confirm: z.string().max(200) }).strict(),
  z.object({ action: z.literal("analyse"), projectId }).strict(),
  z.object({ action: z.literal("ask"), projectId, accounts, question: words }).strict(),
  z.object({ action: z.literal("create-report"), projectId, content: reportContentSchema }).strict(),
  z.object({ action: z.literal("delete-report"), projectId, id }).strict(),
  /** Puts something on the page away, or back. */
  z.object({ action: z.literal("dismiss"), projectId, item: dismissedItemSchema, dismissed: z.boolean() }).strict(),
]);
export type CostCommand = z.infer<typeof costCommandSchema>;

/** Who asks. `accountId` is null for someone who is at home on another machine. */
export interface Caller { accountId: string | null; /** The admin of this machine. */ admin: boolean; /** The admin of the machine they sit at, this one or another. */ leads: boolean; /** False for someone at another machine who may only look. */ write: boolean; /** The machine they sit at, if it is another one. */ nodeId: string | null }
/** Somebody at work on a project's costs. `owner` is whose these are once they saved them: the person whose credentials and channels are used. */
interface Worker extends Caller { owner: string | null; /** They get nothing of this machine but what is meant for the project. */ guest: boolean; /** They may set up a kill switch and use it. */ kills: boolean }

/** Costs stay with whoever set them up for as long as that person can open the project, and everybody else works on them in their place. Those that were set up from another machine belong to nobody here, and to this one's admin once they go on with them. */
async function ownerOf(project: string, board: Board | undefined, { accountId, admin }: Caller): Promise<string | null> {
  if (!board) return accountId;
  if (board.ownerAccountId === null) return admin ? accountId : null;
  return await asPerson(board.ownerAccountId, () => getProject(project)) ? board.ownerAccountId : accountId;
}
function workerFrom(caller: Caller, owner: string | null): Worker {
  const guest = !caller.admin && (owner === null || owner !== caller.accountId);
  return { ...caller, owner, guest, kills: caller.leads || !guest };
}
/** Whom a board that somebody saves is for from then on. `nodeIds` are the other machines it was saved from before. */
const ownerFrom = ({ owner, nodeId }: Worker, nodeIds: string[] = []): Owner => ({ ownerAccountId: owner, nodeIds: [...new Set([...nodeIds, ...(nodeId ? [nodeId] : [])])] });
/** Whether somebody takes over a board from another person of this machine. */
const takesOver = ({ ownerAccountId }: Board, { owner }: Worker): boolean => ownerAccountId !== null && ownerAccountId !== owner && accountOfSomeoneElse(ownerAccountId);

/** Credentials, and the service they are for. */
interface Accessed { service: Service; credentials: CredentialSource }

const READING = new Set<CostCommand["action"]>(["status", "board", "breakdown", "activity", "report"]), KILLING = new Set<CostCommand["action"]>(["kill-preview", "kill"]);
/** What somebody may not do is refused before anything is done. */
function assertMay({ action }: CostCommand, { write, kills }: Worker): void {
  if (!write && !READING.has(action)) throw new AwsCostError(403, "The machine that reads these costs lets other machines only look. Its admin can change that there in Settings → Node.");
  if (!kills && KILLING.has(action)) throw new AwsCostError(403, "A kill switch is for whoever set these costs up and for the admins of the machines that have this project");
}

/** Whether somebody may use an account in Secrets for a project. */
const isOffered = (id: string, project: string, { guest }: Worker): boolean => (guest ? isSecretAccountMeantForProject : isSecretAccountAllowedForProject)(id, project);

/** The credentials of the machine itself reach further than one project, so they are for its admin to give. */
function assertCredentials({ service, credentials }: Accessed, project: string, caller: Worker): void {
  const source = baseOf(credentials);
  if (source.kind !== "account") {
    if (!caller.admin) throw new AwsCostError(403, "Only this machine's admin can use its AWS role or its AWS profiles. Choose an access key from Secrets.");
    return;
  }
  try { if (service === "openai") openAiAdminKey(source.accountId); else awsAccountCredentials(source.accountId); }
  catch (error) {
    if (error instanceof NotFoundError) throw new AwsCostError(409, `An ${service === "openai" ? "admin key of OpenAI" : "AWS access key"} chosen from Secrets was deleted, or you may not use it. Choose other credentials for that account.`);
    throw new AwsCostError(400, (error as Error).message);
  }
  if (!isOffered(source.accountId, project, caller)) throw new AwsCostError(400, `This ${SERVICE_NAMES[service]} account in Secrets is not available to this project`);
}

const ntfyServers = () => listNtfyServices().map(({ id, name }) => ({ id, name }));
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

const schedulesIn = ({ accounts, analysis, reports }: AwsCostSettings): Schedule[] => [...accounts.flatMap(({ scanSeconds, schedule }) => scanSeconds === null ? [schedule] : []), analysis.schedule, ...reports.map((plan) => plan.schedule)];
const credentialsIn = ({ accounts }: AwsCostSettings): Accessed[] => accounts.flatMap((account) => [account.credentials, account.kill?.credentials].flatMap((credentials) => credentials ? [{ service: serviceOf(account), credentials }] : []));
const channelsIn = ({ rules, reports }: AwsCostSettings): Channels[] => [...rules, ...reports].map(({ channels }) => channels);

/** Settings may only name what the person who saves them may use. What they had in there before can stay: what is gone by now, such as a key that was deleted, must not keep the rest from being changed. */
async function assertUsable(settings: AwsCostSettings, before: AwsCostSettings | undefined, project: string, caller: Worker): Promise<void> {
  const added = <T>(of: (all: AwsCostSettings) => T[]): T[] => of(settings).filter((item) => !before || !of(before).some((known) => isDeepStrictEqual(known, item)));
  added(schedulesIn).forEach(assertRuns);
  for (const credentials of added(credentialsIn)) assertCredentials(credentials, project, caller);
  await assertChannels(added(channelsIn), caller);
}

/** Whoever has nothing to do with the kill switches does not get to see them either, so what they save says nothing about them: each stays as it is. */
function withKillsOf(before: AwsCostSettings | undefined, settings: AwsCostSettings): AwsCostSettings {
  const kills = new Map(before?.accounts.map(({ id, kill }) => [id, kill]));
  return { ...settings, accounts: withoutKills(settings).accounts.map((account) => ({ ...account, ...(kills.get(account.id) ? { kill: kills.get(account.id) } : {}) })) };
}

/** An account belongs to one board, with everything that was read of it. */
function assertOwnAccounts(db: DatabaseSync, { accounts }: AwsCostSettings, project: string): void {
  if (accounts.some(({ id }) => (getMonitor(db, id)?.projectId ?? project) !== project)) throw new AwsCostError(400, "One of these accounts is on the board of another project. Add it here as a new one.");
}

/** What the settings page offers to choose from: the access keys and the admin keys in Secrets, with which of them are meant for the project and which are attached to it, and what this machine itself has. */
async function costOptions(project: string, caller: Worker, timezone: string) {
  const attached = attachedSecretAccounts(project), offered = (accounts: Array<{ id: string; label: string }>) => accounts.filter(({ id }) => isOffered(id, project, caller)).map(({ id, label }) => ({ id, label, ofProject: isSecretAccountMeantForProject(id, project), attached: attached.includes(id) }));
  return { secrets: offered((await listSecretAccounts()).filter((account) => account.provider === "aws" && !account.websiteOrigin)), openAiKeys: offered(openAiAdminAccounts()), machineCredentials: caller.admin, profiles: caller.admin ? await machineProfiles() : [], ntfy: ntfyServers(), telegram: await telegramGroups(caller),
    defaults: defaultSettings(timezone), account: defaultAccount(timezone), openAiAccount: defaultOpenAiAccount(timezone), policy: ACCESS_POLICY, instantPolicy: INSTANT_POLICY, /** Null for someone who may not set a kill switch up. */ killPolicy: caller.kills ? KILL_POLICY : null };
}

async function tryAccess({ service, credentials }: Accessed, region: string | null, bill: boolean): Promise<AccessResult> {
  try { return await (service === "openai" ? testOpenAiAccess(credentials) : testAccess(credentials, region, bill)); }
  catch (error) { throw new AwsCostError(400, `These credentials do not work: ${(error as Error).message}`); }
}

/** Keeps an admin key of OpenAI, once it is known to work. It can do anything to the organization, so it is attached to nothing: conversations do not get it. What a guest brings belongs to the project. */
async function saveAdminKey(project: string, { label, key }: Extract<CostCommand, { action: "save-key" }>, caller: Worker): Promise<{ accountId: string }> {
  try { await organizationBehind(openAiClient(() => key)); }
  catch (error) { throw new AwsCostError(400, `This key does not work: ${(error as Error).message}`); }
  const known = openAiAdminAccounts().find(({ id }) => isOffered(id, project, caller) && openAiAdminKey(id) === key);
  return { accountId: known?.id ?? (await saveSecretAccount({ label, provider: "openai", replicate: false, variables: [{ name: "OPENAI_ADMIN_KEY", kind: "value", value: key }], ...(caller.guest ? { projectId: project, attach: false } : {}) })).id };
}

function assertRead(db: DatabaseSync, board: Board): void {
  if (!monitorsOf(db, board).some(({ state }) => state.account)) throw new AwsCostError(409, "Nothing was read yet. Wait for the first check.");
}

/** Sets the instant events of one of the accounts up again. */
function putInOrder(db: DatabaseSync, board: Board, id: string): void {
  const monitor = monitorsOf(db, board).find((item) => item.id === id);
  if (!monitor?.state.account) throw new AwsCostError(409, "Nothing was read from this AWS account yet. Wait for the first check.");
  if (!monitor.settings.security.instant) throw new AwsCostError(409, "Instant events are switched off");
  void setUpInstant(monitor);
}

/** What needs a project whose costs are followed. */
async function onBoard(command: CostCommand, db: DatabaseSync, board: Board, project: { id: string; name: string }, caller: Caller): Promise<unknown> {
  switch (command.action) {
    case "breakdown": return costBreakdown(db, board, command, command.dimension);
    case "activity": return costActivity(db, board, command.accounts, command.only, command.page);
    case "report": {
      const report = readReport(db, project.id, command.id);
      if (!report) throw new AwsCostError(404, "This report was deleted");
      return report;
    }
    case "try-alert": return tryAlert(db, board, command.id, command.rule);
    case "look": return tryMonitor(db, board, command.rule);
    case "remove": return { ok: true, left: await removeAwsCosts(project.id) };
    case "set-up-instant": putInOrder(db, board, command.account); break;
    case "kill-preview": return previewKill(db, board, command.account);
    case "kill": useKill(db, board, command.account, command.confirm, `${caller.accountId ?? "somebody"} at ${caller.nodeId ?? "this machine"}`); break;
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
    case "dismiss":
      if (command.dismissed) dismiss(db, project.id, command.item, Date.now());
      else putBack(db, project.id, command.item);
      await awsCostsChanged(project.id);
      break;
  }
  return { ok: true };
}

async function carryOut(command: CostCommand, db: DatabaseSync, board: Board | undefined, project: { id: string; name: string }, caller: Worker): Promise<unknown> {
  switch (command.action) {
    case "status": return board ? costStatus(db, board) : null;
    case "board":
      if (command.watching && caller.write) await checkForViewer(project.id);
      return { canChange: caller.write, costs: board ? costBoard(db, board, command, caller) : null };
    case "options": return costOptions(project.id, caller, command.timezone);
    case "test-access": {
      const asked: Accessed = { service: serviceOf(command), credentials: command.credentials };
      assertCredentials(asked, project.id, caller);
      return tryAccess(asked, command.region, command.bill);
    }
    case "save-key": return saveAdminKey(project.id, command, caller);
    case "test-alert":
      await assertChannels([command.channels], caller);
      return deliverCostMessage({ projectId: project.id, ...ownerFrom(caller) }, command.channels, { title: `${project.name}: test`, text: "This is how an alert of the Control panel reaches you.", page: "alerts" });
    case "draft":
      try { return await draftFromWords(project.id, command, { ntfy: ntfyServers(), telegram: await telegramGroups(caller) }); }
      catch (error) { throw new AwsCostError(502, (error as Error).message); }
    case "save": {
      const settings = caller.kills ? command.settings : withKillsOf(board?.settings, command.settings);
      await assertUsable(settings, board && !takesOver(board, caller) ? board.settings : undefined, project.id, caller);
      assertOwnAccounts(db, settings, project.id);
      const left = await saveAwsCosts(project.id, ownerFrom(caller, board?.nodeIds), settings, command.replaces);
      if (!left) throw new AwsCostError(409, "These settings were changed somewhere else in the meantime. The page has them now, so make your change again.");
      return { ok: true, left };
    }
  }
  if (!board) throw new AwsCostError(404, "The costs of this project are not followed");
  return onBoard(command, db, board, project, caller);
}

/** Runs a command for someone who may see the project. */
export async function runCostCommand(command: CostCommand, caller: Caller): Promise<unknown> {
  const project = await getProject(command.projectId);
  if (!project) throw new AwsCostError(404, "Project not found");
  const db = await awsCostDatabase(), board = getBoard(db, project.id), worker = workerFrom(caller, await ownerOf(project.id, board, caller));
  assertMay(command, worker);
  return asPerson(worker.owner, () => carryOut(command, db, board, project, worker));
}
