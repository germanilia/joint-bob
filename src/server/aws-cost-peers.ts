// A project's AWS costs are read by one of the machines that share the project: the EC2 instance whose role may read the
// account, or a server that is always on, while the person sits at their own computer. Their page asks through this machine.
import { z } from "zod";
import { getBoard, listBoards } from "../aws-costs/store.js";
import { getClusterNode, type ClusterPeer } from "../cluster.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { adminAccountId } from "../ownership.js";
import { getProject } from "../store.js";
import { costCommandSchema, runCostCommand, type Caller, type CostCommand } from "./aws-cost-commands.js";
import { asPerson, awsCostDatabase } from "./aws-cost-database.js";
import { takeAlert, takenAlertSchema } from "./aws-cost-delivery.js";
import { askMachine, AwsCostError, COMMANDS, PROJECTS } from "./aws-cost-link.js";
import { tryOnBoard, type Tried } from "./aws-cost-try.js";
import { costStatus, waitingAlerts, type CostBoard, type CostStatus, type WaitingAlert } from "./aws-cost-view.js";
import { peerMayRunHere } from "./cluster-helpers.js";
import { peerSnapshot, storedPeerSnapshot } from "./peer-snapshots.js";
import { listRuntimePeers } from "./runtime-peers.js";

/** The AI writes a draft while the person waits, a changed alert can be tried on days of readings, an access test and a look at who would go ask about twenty times, and other settings and an end wait for the check under way. */
const PATIENCE_MS: Partial<Record<CostCommand["action"], number>> = { draft: 150_000, "try-alert": 90_000, "test-access": 90_000, "save-key": 90_000, "kill-preview": 90_000, save: 90_000, remove: 90_000 };

/** How a machine refuses a command in which it does not know a word: with what zod says about it (routes/updates.ts answerRouteError). This one knew them all, so that one has an earlier version. */
export const NOT_UNDERSTOOD = /^(Invalid (input|option|discriminator value)|Unrecognized keys?)\b/;

/** `admin`: the person who asks is the admin of the machine that signs. */
const signedCommandSchema = z.object({ command: costCommandSchema, admin: z.boolean() }).strict();

async function signedCostCommand(peer: ClusterPeer, command: CostCommand, admin: boolean): Promise<unknown> {
  try { return await askMachine(peer, COMMANDS, { command, admin }, PATIENCE_MS[command.action]); }
  catch (error) {
    const { status, message } = error as AwsCostError;
    // Up to 2.406 a project had one AWS account and no board, and that machine does not know the word.
    if (status === 400 && command.action === "board") throw new AwsCostError(409, `${peer.name} runs an older Joint Bob. Update it to see its costs from here.`);
    const isUnknown = status === 400 && NOT_UNDERSTOOD.test(message);
    if (isUnknown && command.action === "try-alert") return tryHere(peer, command, admin);
    // Up to 2.423 there were no accounts of OpenAI and no kill switches.
    if (isUnknown) throw new AwsCostError(409, `${peer.name} runs an older Joint Bob, which does not know this yet. Update it first.`);
    throw error;
  }
}

/** Up to 2.430 a machine could not try a changed alert, so it is tried here, on what that machine shows. */
async function tryHere(peer: ClusterPeer, { projectId, id, rule }: Extract<CostCommand, { action: "try-alert" }>, admin: boolean): Promise<Tried[]> {
  const { costs } = await signedCostCommand(peer, { action: "board", projectId, accounts: [], period: "yesterday", watching: false }, admin) as { costs: CostBoard };
  return tryOnBoard(costs, id, rule);
}

/** Runs a command where the costs are read: on this machine, or on another one that shares the project. */
export async function dispatchCostCommand(nodeId: string | undefined, command: CostCommand, caller: Caller): Promise<unknown> {
  if (!nodeId || nodeId === (await getClusterNode()).id) return runCostCommand(command, caller);
  const project = await getProject(command.projectId);
  if (!project) throw new AwsCostError(404, "Project not found");
  const peer = (await listRuntimePeers(project.id)).find((item) => item.id === nodeId);
  if (!peer) throw new AwsCostError(403, "That machine does not share this project");
  return signedCostCommand(peer, { ...command, projectId: project.id }, caller.admin);
}

/** Refuses a machine that does not share the project. */
async function assertShared(projectId: string, peerId: string): Promise<void> {
  if (!(await listRuntimePeers(projectId)).some((peer) => peer.id === peerId)) throw new AwsCostError(403, "This project is not shared with your machine");
}

const LOOKING: Caller = { accountId: null, admin: false, write: false, nodeId: null };

/** Whom the admin of another machine acts for here. A twin belongs to the same person, so they are the admin here too. At any other machine that may run its automations here they act for whoever set the costs up. */
async function callerAt(peerId: string, projectId: string): Promise<Caller> {
  const twin = isTrustedTwin(await clusterV2Database(), (await getClusterNode()).id, peerId);
  return { accountId: twin ? adminAccountId() ?? null : getBoard(await awsCostDatabase(), projectId)?.ownerAccountId ?? null, admin: twin, write: true, nodeId: peerId };
}

/** A command from another machine. Whoever is not its admin may only look, and so may everyone at a machine that this one takes no work from. */
export async function receiveCostCommand(peerId: string, body: unknown): Promise<unknown> {
  const { command, admin } = signedCommandSchema.parse(body);
  await assertShared(command.projectId, peerId);
  const project = await getProject(command.projectId);
  if (!project) throw new AwsCostError(404, "Project not found");
  if (!admin || !await peerMayRunHere(peerId, "automations")) return runCostCommand(command, LOOKING);
  const caller = await callerAt(peerId, project.id);
  return asPerson(caller.accountId, () => runCostCommand(command, caller));
}

/** An alert about costs that another machine reads, whose settings were saved from here. */
export async function receiveCostAlert(peerId: string, body: unknown): Promise<{ reached: boolean }> {
  const alert = takenAlertSchema.parse(body);
  await assertShared(alert.projectId, peerId);
  return { reached: await takeAlert(alert) };
}

export interface CostMachine { id: string; name: string; local: boolean; costs: CostStatus | null; /** Why it could not be asked. */ error: string | null }

/** Which machine follows a project decides what the page and the left bar show, so a machine whose last answer may be out of date in this gets longer for a new one than the second it otherwise has. */
const FOLLOWS_WAIT_MS = 5_000;
const didNotAnswer = (error: unknown): boolean => (error as AwsCostError).status === 503;

/** The machines that share a project, and which of them follow its AWS costs. */
export async function costMachines(id: string, caller: Caller): Promise<CostMachine[]> {
  const project = await getProject(id);
  if (!project) throw new AwsCostError(404, "Project not found");
  const local = await getClusterNode(), command: CostCommand = { action: "status", projectId: project.id }, scope = `aws-costs:${project.id}`;
  const others = (await listRuntimePeers(project.id)).map(async (peer): Promise<CostMachine> => {
    const machine = { id: peer.id, name: peer.name, local: false };
    const ask = () => signedCostCommand(peer, command, caller.admin) as Promise<CostStatus | null>, waitMs = await storedPeerSnapshot(scope, peer.id) ? undefined : FOLLOWS_WAIT_MS;
    try { return { ...machine, costs: (await peerSnapshot(scope, peer.id, ask, { waitMs, unreachable: didNotAnswer })).value, error: null }; }
    catch (error) { return { ...machine, costs: null, error: (error as Error).message }; }
  });
  return [{ id: local.id, name: local.name, local: true, costs: await runCostCommand(command, caller) as CostStatus | null, error: null }, ...await Promise.all(others)];
}

/** A machine with an earlier version sends no `alerts`. */
export interface FollowedProject extends CostStatus { projectId: string; name: string; alerts?: WaitingAlert[] }

/** The projects whose costs this machine follows. */
export async function followedProjects(): Promise<FollowedProject[]> {
  const db = await awsCostDatabase();
  const projects = await Promise.all(listBoards(db).map(async (board) => {
    const project = await getProject(board.projectId);
    return project && { projectId: project.id, name: project.name, ...costStatus(db, board), alerts: waitingAlerts(db, board.projectId) };
  }));
  return projects.filter((project) => project !== undefined);
}

/** Those of them that are shared with the machine that asks. */
export async function followedProjectsFor(peerId: string): Promise<FollowedProject[]> {
  const shared = await Promise.all((await followedProjects()).map(async (project) =>
    (await listRuntimePeers(project.projectId)).some(({ id }) => id === peerId) ? project : null));
  return shared.filter((project) => project !== null);
}

/** The projects of this machine whose costs it or another machine follows. `complete` is false while a machine cannot say. */
export async function followedProjectsEverywhere(): Promise<{ projects: FollowedProject[]; complete: boolean }> {
  let complete = true;
  const others = await Promise.all((await listRuntimePeers()).map(async (peer) => {
    const ask = () => askMachine(peer, PROJECTS, {}) as Promise<FollowedProject[]>;
    try { return (await peerSnapshot("aws-costs-projects", peer.id, ask, { waitMs: FOLLOWS_WAIT_MS, unreachable: didNotAnswer })).value; }
    catch (error) {
      // A machine with an older Joint Bob does not know the address, and has nothing to say.
      if ((error as AwsCostError).status !== 404) complete = false;
      return [];
    }
  }));
  const found = new Map<string, FollowedProject>();
  for (const followed of [...await followedProjects(), ...others.flat()]) {
    const project = found.has(followed.projectId) ? undefined : await getProject(followed.projectId);
    if (project) found.set(followed.projectId, { ...followed, projectId: project.id, name: project.name });
  }
  return { projects: [...found.values()].sort((left, right) => left.name.localeCompare(right.name)), complete };
}
