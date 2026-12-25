// The node's database with the tables of the AWS costs in it, work on a project's costs as the person who set them up,
// and the notice that they changed.
import type { DatabaseSync } from "node:sqlite";
import { runAsAccount } from "../account-context.js";
import { ensureAwsCostSchema, getBoard, getMonitor, type Board, type Monitor } from "../aws-costs/store.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { ownerAsActor } from "../ownership.js";
import { getProject } from "../store.js";
import { projectAudience } from "./realtime.js";

let ready = false;

export async function awsCostDatabase(): Promise<DatabaseSync> {
  const db = await clusterV2Database();
  if (!ready) { ensureAwsCostSchema(db); ready = true; }
  return db;
}

/** Does work as somebody of this machine. Costs that were set up from another one have nobody here: they are the machine's own work, whoever of its people saved the keys that are meant for the project. */
export const asPerson = <T>(accountId: string | null, work: () => T): T => runAsAccount(accountId === null ? undefined : ownerAsActor(accountId), work);

/** Does work as the person who set a project's costs up: with their access, credentials and channels. */
const asOwner = <T>({ projectId, ownerAccountId }: Pick<Board, "projectId" | "ownerAccountId">, work: (project: string) => Promise<T>): Promise<T> => asPerson(ownerAccountId, async () => {
  const project = await getProject(projectId);
  if (!project) throw new Error("The person who set these costs up can no longer open this project. This machine's admin can save the settings again, to go on with their own access.");
  return work(project.name);
});

/** Does work on one AWS account of a board. One that was taken off it has nothing to do. */
export async function asCostOwner<T>(accountId: string, work: (db: DatabaseSync, monitor: Monitor, project: string) => Promise<T>): Promise<T | undefined> {
  const db = await awsCostDatabase(), monitor = getMonitor(db, accountId);
  return monitor && asOwner(monitor, (project) => work(db, monitor, project));
}

/** Does work on a whole board. */
export async function asBoardOwner<T>(projectId: string, work: (db: DatabaseSync, board: Board, project: string) => Promise<T>): Promise<T | undefined> {
  const db = await awsCostDatabase(), board = getBoard(db, projectId);
  return board && asOwner(board, (project) => work(db, board, project));
}

/** Tells the open pages of everyone who sees the project to read its costs again. */
export async function awsCostsChanged(projectId: string): Promise<void> {
  (await projectAudience(projectId))({ type: "awsCostsChanged", projectId });
}
