// The node's database with the tables of the AWS costs in it, work on a project's costs as the person who set them up,
// and the notice that they changed.
import type { DatabaseSync } from "node:sqlite";
import { runAsAccount } from "../account-context.js";
import { ensureAwsCostSchema, getMonitor, type Monitor } from "../aws-costs/store.js";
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

/** Does work on a project's costs as the person who set them up: with their access, credentials and channels. Costs that were removed have nothing to do. */
export async function asCostOwner<T>(projectId: string, work: (db: DatabaseSync, monitor: Monitor, project: string) => Promise<T>): Promise<T | undefined> {
  const db = await awsCostDatabase(), monitor = getMonitor(db, projectId);
  if (!monitor) return undefined;
  return runAsAccount(ownerAsActor(monitor.ownerAccountId ?? undefined), async () => {
    const project = await getProject(projectId);
    if (!project) throw new Error("The person who set these costs up can no longer open this project. This machine's admin can save the settings again, to go on with their own access.");
    return work(db, monitor, project.name);
  });
}

/** Tells the open pages of everyone who sees the project to read its costs again. */
export async function awsCostsChanged(projectId: string): Promise<void> {
  (await projectAudience(projectId))({ type: "awsCostsChanged", projectId });
}
