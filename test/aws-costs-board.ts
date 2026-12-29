// A board of AWS costs in the test's own process, for what takes hours or days: the clock stands still until the test moves
// it. The project is in the test's disposable data folder, and AWS is a stand-in (fake-aws.ts). The first account is read with
// the role of the instance, and each other one with a role that this one takes.
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, mock } from "node:test";
import { defaultAccount, defaultSettings, type AlertRule, type AwsCostSettings, type Followed, type Period } from "../src/aws-costs/config.js";
import { forgetInstanceRole } from "../src/aws-costs/credentials.js";
import type { Alert } from "../src/aws-costs/rules.js";
import { getBoard } from "../src/aws-costs/store.js";
import { awsCostDatabase } from "../src/server/aws-cost-database.js";
import { costBoard, costBreakdown } from "../src/server/aws-cost-view.js";
import { checkAwsCosts, saveAwsCosts } from "../src/server/aws-costs.js";
import { addProject } from "../src/store.js";
import { emptyAccount, startFakeAws, type FakeAccount, type FakeAws } from "./fake-aws.js";

export const HOME = "eu-central-1", US = "us-east-1", SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** A Wednesday afternoon. */
export const NOW = Date.parse("2026-11-18T15:20:05Z");
const OWN_ROLE = { kind: "instance-role" as const };

/** A stand-in that is still open would keep the test's process from ending. */
const started: FakeAws[] = [];
after(() => Promise.all(started.map((fake) => fake.close())));

/** An account with nothing in it: the instance's own, or by its number another one, which has a role to take. */
export function account(more: Partial<FakeAccount> = {}): FakeAccount {
  const id = more.id ?? emptyAccount().id, key = `ASIA${id}`, token = `token-${id}`;
  return { ...emptyAccount(), id, arn: `arn:aws:iam::${id}:role/joint-bob`, keys: { [key]: { token } }, role: { name: "joint-bob", accessKeyId: key, token }, roles: [{ arn: `arn:aws:iam::${id}:role/joint-bob`, accessKeyId: key, token }], ...more };
}
export const machine = (name: string, type: string, more: object = {}) => ({ region: HOME, id: `i-0${name}`, name, type, ...more });

/** An alert of a board, which goes to its open pages. */
export const rule = (name: string, condition: AlertRule["condition"], accounts: string[] = []): AlertRule => ({ id: randomUUID(), name, enabled: true, accounts, condition, channels: { inApp: true, push: false, ntfy: null, telegram: null }, repeatHours: null });

/** Puts accounts on the board of a new project at a moment, and waits for their first readings. Without more they are read when the test says so, and nobody watches what is done in them. */
export async function startBoard(now: number, accounts: FakeAccount[], { of: each = {}, ...board }: Partial<AwsCostSettings> & { of?: Partial<Followed> } = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const [first, ...others] = accounts, fake = await startFakeAws(first, ...others), db = await awsCostDatabase(), { id: projectId } = await addProject(randomUUID(), await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-board-")), { writeInstructions: false });
  started.push(fake);
  Object.assign(process.env, { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url });
  forgetInstanceRole();
  db.exec("DELETE FROM aws_prices");

  /** How an account is followed. */
  const follow = (name: string, { roles: [role] }: FakeAccount, more: Partial<Followed> = {}): Followed => ({ ...defaultAccount("UTC"), id: randomUUID(), name, scanSeconds: 86_400, security: { enabled: false, instant: false, expected: [] },
    credentials: fake.others.some(({ roles }) => roles.includes(role)) ? { kind: "role", roleArn: role.arn, externalId: role.externalId ?? "", base: OWN_ROLE } : OWN_ROLE, ...each, ...more });
  const NAMES = ["Shop", "Build", "Lab"], defaults = defaultSettings("UTC");
  let settings: AwsCostSettings = { ...defaults, accounts: accounts.map((item, index) => follow(NAMES[index] ?? `Account ${index + 1}`, item)), rules: [], analysis: { ...defaults.analysis, enabled: false }, ...board };
  const saved = () => getBoard(db, projectId)!;
  /** Saves some settings of the board as its page does, and waits until what they have read again is read. Answers whether they were saved. */
  async function save(changes: Partial<AwsCostSettings>): Promise<boolean> {
    settings = { ...settings, ...changes };
    const left = await saveAwsCosts(projectId, { ownerAccountId: null, nodeIds: [] }, settings, getBoard(db, projectId)?.updatedAt ?? null);
    await Promise.all(settings.accounts.filter(({ enabled }) => enabled).map(({ id }) => checkAwsCosts(id)));
    return left !== null;
  }
  await save({});
  return {
    fake, db, projectId, follow, save, saved, ids: settings.accounts.map(({ id }) => id), settings: () => settings,
    /** Saves other settings of one account. */
    change: (id: string, changes: Partial<Followed>) => save({ accounts: settings.accounts.map((item) => item.id === id ? { ...item, ...changes } : item) }),
    /** What the page shows of some accounts, or of all. */
    view: (picked: string[] = [], period: Period = "last-30-days") => costBoard(db, saved(), { accounts: picked, period }, { write: true, kills: true }),
    /** What every service cost, with everything below it. */
    services: (period: Period) => costBreakdown(db, saved(), { accounts: [], period }, "usage").rows,
    /** The alerts of a rule, the newest first. */
    alerts: (name: string): Alert[] => costBoard(db, saved(), { accounts: [], period: "last-7-days" }, { write: true, kills: true }).alerts.filter((alert) => alert.rule === name),
    /** Moves the clock, and reads the first account then, or another one. */
    read: async (after: number, { id = settings.accounts[0].id, bill = false } = {}): Promise<void> => { mock.timers.tick(after); await checkAwsCosts(id, bill); },
  };
}
export type TestBoard = Awaited<ReturnType<typeof startBoard>>;
