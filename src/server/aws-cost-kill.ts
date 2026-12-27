// Uses the kill switch of an account (../aws-costs/kill.ts) for somebody who asks for it. First it only shows who and what would
// go. Once they typed the account's name it takes all of that away, which goes on whether or not anybody looks, and tells
// everyone who gets the account's alerts how it ended. No alert and no schedule ever uses it.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { assertAvailable } from "../aws-costs/check.js";
import { isAbout, serviceOf } from "../aws-costs/config.js";
import { killCredentials, openKillSwitch, TAKEN, type KillSwitch, type Listing, type Target } from "../aws-costs/kill.js";
import { getBoard, monitorsOf, saveRun, type Board, type KillRun, type Monitor } from "../aws-costs/store.js";
import { everyChannel } from "./aws-cost-alerts.js";
import { asCostOwner, awsCostsChanged } from "./aws-cost-database.js";
import { deliverCostMessage } from "./aws-cost-delivery.js";
import { AwsCostError } from "./aws-cost-link.js";

/** The accounts whose switch is being used right now. */
const going = new Set<string>();
export const isKilling = (id: string): boolean => going.has(id);

/** An account of the board whose switch can be used. */
function withSwitch(db: DatabaseSync, board: Board, id: string): Monitor {
  const monitor = monitorsOf(db, board).find((item) => item.id === id);
  if (!monitor?.settings.kill) throw new AwsCostError(409, "This account has no kill switch. Set one up in the account's settings first.");
  if (!monitor.state.account) throw new AwsCostError(409, "Nothing was read from this account yet. Wait for the first check.");
  return monitor;
}

async function open(db: DatabaseSync, monitor: Monitor): Promise<KillSwitch> {
  const { projectId, settings, state } = monitor;
  assertAvailable(monitor, { service: settings.service, credentials: killCredentials(settings) });
  return openKillSwitch(settings, state.account!.id, monitorsOf(db, getBoard(db, projectId)!).map((other) => other.settings));
}

export interface KillPreview extends Listing { /** The rights its credentials do not have. */ missing: string[] }

/** Who and what would go, and what would keep the switch from working. Nothing is changed. */
export async function previewKill(db: DatabaseSync, board: Board, account: string): Promise<KillPreview> {
  const { id } = withSwitch(db, board, account);
  try {
    return (await asCostOwner(id, async (_, monitor) => {
      const kill = await open(db, monitor), [listing, missing] = await Promise.all([kill.list(), kill.missing()]);
      return { ...listing, missing };
    }))!;
  } catch (error) { throw new AwsCostError(400, `The kill switch cannot be used: ${(error as Error).message}`); }
}

/** Begins to take everything away that the preview showed. `confirm` is the account's name, as the person typed it. */
export function useKill(db: DatabaseSync, board: Board, account: string, confirm: string, by: string): void {
  const { id, projectId, settings: { name } } = withSwitch(db, board, account);
  if (confirm !== name) throw new AwsCostError(400, `Nothing was done. Type the name of the account to confirm: ${name}`);
  if (going.has(id)) throw new AwsCostError(409, "The kill switch of this account is being used right now");
  console.warn(`The kill switch of the account ${id} of ${projectId} is used by ${by}`);
  going.add(id);
  void run(id).catch((error) => console.error(`The kill switch of the account ${id} failed`, error)).finally(async () => {
    going.delete(id);
    await awsCostsChanged(projectId);
  });
}

/** Whoever still gets in can make new ones meanwhile, so it looks again this often at most. */
const ROUNDS = 3;
/** AWS can list somebody for some seconds after they were deleted. */
const SETTLED_MS = 5_000;
/** How often the open pages are told how far it is. */
const TOLD_MS = 1_000;

/** Those that have access and are not to keep it. */
const withAccess = async (kill: KillSwitch): Promise<Target[]> => (await kill.list()).targets.filter(({ kept }) => kept === null);
async function stillThere(kill: KillSwitch): Promise<Target[]> {
  if (!(await withAccess(kill)).length) return [];
  await wait(SETTLED_MS);
  return withAccess(kill);
}

/** Takes everything away, and keeps how far it is. */
async function takeEverything(kill: KillSwitch, progress: KillRun, keep: () => void): Promise<void> {
  const gone = new Map<string, Target>();
  let targets = await withAccess(kill), errors = new Map<string, string>();
  for (let round = 0; targets.length && round < ROUNDS; round += 1) {
    progress.total = new Set([...gone.keys(), ...targets.map(({ id }) => id)]).size;
    keep();
    errors = new Map();
    await kill.remove(targets, (target, error) => {
      if (error === null) gone.set(target.id, target); else errors.set(target.id, error);
      progress.gone = [...gone.values()].map(({ name, detail }) => ({ name, detail }));
      keep();
    });
    // Where nothing at all could be taken away, some seconds later is no different.
    if (errors.size === targets.length) break;
    targets = await stillThere(kill);
  }
  progress.left = targets.map(({ id, name }) => ({ name, error: errors.get(id) ?? "It was made again while the switch was used" }));
}

async function run(id: string): Promise<void> {
  await asCostOwner(id, async (db, monitor, project) => {
    const progress: KillRun = { at: Date.now(), endedAt: null, total: 0, gone: [], left: [], error: null };
    let toldAt = 0;
    const keep = (): void => {
      saveRun(db, id, (runs) => { runs.kill = progress; });
      if (Date.now() - toldAt < TOLD_MS) return;
      toldAt = Date.now();
      void awsCostsChanged(monitor.projectId);
    };
    keep();
    try { await takeEverything(await open(db, monitor), progress, keep); } catch (error) { progress.error = (error as Error).message; }
    progress.endedAt = Date.now();
    keep();
    await tellEnd(monitor, project, progress);
  });
}

const LEFT_TOLD = 10;

/** Tells how it ended everywhere the account's alerts go. */
async function tellEnd(monitor: Monitor, project: string, { total, gone, left, error }: KillRun): Promise<void> {
  const { id, settings } = monitor, [one, many, done] = TAKEN[serviceOf(settings)];
  const text = [`${gone.length} of ${total} ${total === 1 ? one : many} ${done}.`, ...(error ? [`It ended early: ${error}`] : []), ...(left.length ? ["Still there:", ...left.slice(0, LEFT_TOLD).map((item) => `• ${item.name}: ${item.error}`), ...(left.length > LEFT_TOLD ? [`and ${left.length - LEFT_TOLD} more`] : [])] : [])].join("\n");
  const message = { title: `${project}: the kill switch of ${settings.name} was used`, text, page: "overview" };
  for (const channels of everyChannel(settings.rules.filter((rule) => isAbout(rule, id)))) await deliverCostMessage(monitor, channels, message);
}
