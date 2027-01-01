// A project's AWS costs are read by one of the machines that share the project, their host: the EC2 instance whose role may
// read the account, or a server that is always on, while the person sits at their own computer. Their page asks through this
// machine, and through one more when only that one knows the host.
import { z } from "zod";
import { listBoards } from "../aws-costs/store.js";
import { getClusterNode, type ClusterPeer } from "../cluster.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { adminAccountId } from "../ownership.js";
import { runnerAccessSettings } from "../settings.js";
import { getProject } from "../store.js";
import { costCommandSchema, runCostCommand, type Caller, type CostCommand } from "./aws-cost-commands.js";
import { awsCostDatabase } from "./aws-cost-database.js";
import { takeAlert, takenAlertSchema } from "./aws-cost-delivery.js";
import { askMachine, AwsCostError, COMMANDS, PROJECTS } from "./aws-cost-link.js";
import { tryOnBoard, type Tried } from "./aws-cost-try.js";
import { costStatus, waitingAlerts, type CostBoard, type CostStatus, type WaitingAlert } from "./aws-cost-view.js";
import { peerMayRunHere } from "./cluster-helpers.js";
import { peerSnapshot, storedPeerSnapshot } from "./peer-snapshots.js";
import { listRuntimePeers } from "./runtime-peers.js";

/** The AI writes a draft while the person waits, a changed alert can be tried on days of readings, an access test, a look with a monitor and one at who would go ask about twenty times, and other settings and an end wait for the check under way. */
const PATIENCE_MS: Partial<Record<CostCommand["action"], number>> = { draft: 150_000, "try-alert": 90_000, look: 90_000, "test-access": 90_000, "save-key": 90_000, "kill-preview": 90_000, save: 90_000, remove: 90_000 };

/** How a machine refuses a command in which it does not know a word: with what zod says about it (routes/updates.ts answerRouteError). This one knew them all, so that one has an earlier version. */
export const NOT_UNDERSTOOD = /^(Invalid (input|option|discriminator value)|Unrecognized keys?)\b/;

/** `admin`: the person who asks is the admin of the machine that signs. `nodeId`: the host, when that machine has no line to it and this one is to pass the command on. `stranger`: it is passed on for a machine of somebody else. */
const signedCommandSchema = z.object({ command: costCommandSchema, admin: z.boolean(), nodeId: z.string().uuid().optional(), stranger: z.literal(true).optional() }).strict();
type Asker = Omit<z.infer<typeof signedCommandSchema>, "command">;

async function signedCostCommand(peer: ClusterPeer, command: CostCommand, asker: Asker): Promise<unknown> {
  try { return await askMachine(peer, COMMANDS, { command, ...asker }, PATIENCE_MS[command.action]); }
  catch (error) {
    const { status, message } = error as AwsCostError;
    // Up to 2.406 a project had one AWS account and no board, and that machine does not know the word.
    if (status === 400 && command.action === "board") throw new AwsCostError(409, `${peer.name} runs an older Joint Bob. Update it to see its costs from here.`);
    const isUnknown = status === 400 && NOT_UNDERSTOOD.test(message);
    if (isUnknown && command.action === "try-alert") return tryHere(peer, command, asker);
    // Up to 2.423 there were no accounts of OpenAI and no kill switches.
    if (isUnknown) throw new AwsCostError(409, `${peer.name} runs an older Joint Bob, which does not know this yet. Update it first.`);
    throw error;
  }
}

/** Up to 2.430 a machine could not try a changed alert, so it is tried here, on what that machine shows. */
async function tryHere(peer: ClusterPeer, { projectId, id, rule }: Extract<CostCommand, { action: "try-alert" }>, asker: Asker): Promise<Tried[]> {
  const { costs } = await signedCostCommand(peer, { action: "board", projectId, accounts: [], period: "yesterday", watching: false }, asker) as { costs: CostBoard };
  return tryOnBoard(costs, id, rule);
}

/** The machine that is asked: none is this one. `via` is one that passes it on, for a host that this machine has no line to. */
export interface Host { nodeId?: string; via?: string }

/** Asks another machine that has the project. */
async function askSharing(nodeId: string, command: CostCommand, asker: Asker): Promise<unknown> {
  const project = await getProject(command.projectId);
  if (!project) throw new AwsCostError(404, "Project not found");
  const peer = (await listRuntimePeers(project.id)).find(({ id }) => id === nodeId);
  if (!peer) throw new AwsCostError(403, "That machine does not share this project");
  return signedCostCommand(peer, { ...command, projectId: project.id }, asker);
}

/** Runs a command where the costs are read: on this machine, or on another one that has the project. */
export async function dispatchCostCommand({ nodeId, via }: Host, command: CostCommand, caller: Caller): Promise<unknown> {
  if (!nodeId || nodeId === (await getClusterNode()).id) return runCostCommand(command, caller);
  return askSharing(via ?? nodeId, command, { admin: caller.leads, nodeId: via && nodeId });
}

/** Refuses a machine that does not share the project. */
async function assertShared(projectId: string, peerId: string): Promise<void> {
  if (!(await listRuntimePeers(projectId)).some((peer) => peer.id === peerId)) throw new AwsCostError(403, "This project is not shared with your machine");
}

/** A command from another machine that has the project. A twin belongs to the same person, so its admin is the admin here too. A machine that this one takes no work from only looks. */
export async function receiveCostCommand(peerId: string, body: unknown): Promise<unknown> {
  const { command, admin: leads, nodeId, stranger } = signedCommandSchema.parse(body), { id } = await getClusterNode();
  await assertShared(command.projectId, peerId);
  const twin = isTrustedTwin(await clusterV2Database(), id, peerId), admin = leads && twin;
  // The host takes what is passed on as this machine's, whose admin nobody but a twin's is.
  if (nodeId && nodeId !== id) return askSharing(nodeId, command, { admin, stranger: twin ? undefined : true });
  const write = stranger ? runnerAccessSettings().automations : await peerMayRunHere(peerId, "automations");
  return runCostCommand(command, { accountId: admin ? adminAccountId() ?? null : null, admin, leads, write, nodeId: peerId });
}

/** An alert about costs that another machine reads, whose settings were saved from here. */
export async function receiveCostAlert(peerId: string, body: unknown): Promise<{ reached: boolean }> {
  const alert = takenAlertSchema.parse(body);
  await assertShared(alert.projectId, peerId);
  return { reached: await takeAlert(alert) };
}

export interface CostMachine { id: string; name: string; local: boolean; /** The machine that passes on what this one is asked. */ via?: string; costs: CostStatus | null; /** Why it could not be asked. */ error: string | null }

/** Which machine follows a project decides what the page and the left bar show, so a machine whose last answer may be out of date in this gets longer for a new one than the second it otherwise has. */
const FOLLOWS_WAIT_MS = 5_000;
const didNotAnswer = (error: unknown): boolean => (error as AwsCostError).status === 503;

/** The machines that share a project, and which of them follow its AWS costs. A host that this machine has no line to is there too. */
export async function costMachines(id: string, caller: Caller): Promise<CostMachine[]> {
  const project = await getProject(id);
  if (!project) throw new AwsCostError(404, "Project not found");
  const local = await getClusterNode(), command: CostCommand = { action: "status", projectId: project.id }, scope = `aws-costs:${project.id}`;
  const others = (await listRuntimePeers(project.id)).map(async (peer): Promise<CostMachine> => {
    const machine = { id: peer.id, name: peer.name, local: false };
    const ask = () => signedCostCommand(peer, command, { admin: caller.leads }) as Promise<CostStatus | null>, waitMs = await storedPeerSnapshot(scope, peer.id) ? undefined : FOLLOWS_WAIT_MS;
    try { return { ...machine, costs: (await peerSnapshot(scope, peer.id, ask, { waitMs, unreachable: didNotAnswer })).value, error: null }; }
    catch (error) { return { ...machine, costs: null, error: (error as Error).message }; }
  });
  const known: CostMachine[] = [{ id: local.id, name: local.name, local: true, costs: await runCostCommand(command, caller) as CostStatus | null, error: null }, ...await Promise.all(others)];
  if (known.some(({ costs }) => costs)) return known;
  const far = (await followedProjectsEverywhere()).projects.find(({ projectId, via }) => projectId === project.id && via);
  return far ? [...known, { id: far.nodeId, name: far.machine, local: false, via: far.via, costs: far, error: null }] : known;
}

/** Where a project's costs are read: `nodeId` and `machine` are the host, and `via` is who says so when this machine has no line to it. A machine with an earlier version sends no `alerts`. */
export interface FollowedProject extends CostStatus { projectId: string; name: string; nodeId: string; machine: string; via?: string; alerts?: WaitingAlert[] }
/** What the machines say about it, as it is kept (peer-snapshots.ts). */
const FOLLOWED = "aws-costs-projects";

/** The projects whose costs this machine follows. */
async function followedProjects(): Promise<FollowedProject[]> {
  const db = await awsCostDatabase(), { id: nodeId, name: machine } = await getClusterNode();
  const projects = await Promise.all(listBoards(db).map(async (board) => {
    const project = await getProject(board.projectId);
    return project && { projectId: project.id, name: project.name, nodeId, machine, ...costStatus(db, board), alerts: waitingAlerts(db, board) };
  }));
  return projects.filter((project) => project !== undefined);
}

/** What another machine says about a project. One with an earlier version only speaks of itself, without saying so. */
const saidBy = ({ id, name }: ClusterPeer, project: FollowedProject): FollowedProject => !project.nodeId || project.nodeId === id ? { ...project, nodeId: id, machine: name } : { ...project, via: id };

/** What the other machines follow, as each said last of itself. */
async function heardOf(): Promise<FollowedProject[]> {
  const said = await Promise.all((await listRuntimePeers()).map(async (peer) => (await storedPeerSnapshot<FollowedProject[]>(FOLLOWED, peer.id) ?? []).map((project) => saidBy(peer, project))));
  return said.flat().filter(({ via }) => !via);
}

/** The followed projects that are shared with the machine that asks. It can have no line to some of the others, so with `everywhere` it hears of theirs too. */
export async function followedProjectsFor(peerId: string, everywhere: boolean): Promise<FollowedProject[]> {
  const known = [...await followedProjects(), ...(everywhere ? await heardOf() : [])].filter(({ nodeId }) => nodeId !== peerId);
  const shared = await Promise.all(known.map(async (project) => (await listRuntimePeers(project.projectId)).some(({ id }) => id === peerId) ? project : null));
  return shared.filter((project) => project !== null);
}

/** What each of the other machines says is followed. `complete` is false while one of them cannot say. */
async function askOthers(): Promise<{ said: FollowedProject[]; complete: boolean }> {
  let complete = true;
  const answers = await Promise.all((await listRuntimePeers()).map(async (peer) => {
    const ask = () => askMachine(peer, PROJECTS, { everywhere: true }) as Promise<FollowedProject[]>;
    try {
      const { value, fresh } = await peerSnapshot(FOLLOWED, peer.id, ask, { waitMs: FOLLOWS_WAIT_MS, unreachable: didNotAnswer });
      return { fresh, said: value.map((project) => saidBy(peer, project)) };
    } catch (error) {
      // A machine with an older Joint Bob does not know the address, and has nothing to say.
      if ((error as AwsCostError).status !== 404) complete = false;
      return { fresh: false, said: [] };
    }
  }));
  // Only one that is there now can pass something on.
  return { said: [...answers.filter(({ fresh }) => fresh), ...answers.filter(({ fresh }) => !fresh)].flatMap(({ said }) => said), complete };
}

/** The projects of this machine whose costs it or another machine follows. */
export async function followedProjectsEverywhere(): Promise<{ projects: FollowedProject[]; complete: boolean }> {
  const { said, complete } = await askOthers(), found = new Map<string, FollowedProject>();
  // A machine that shares a project speaks for itself. What is heard of the others comes last.
  for (const followed of [...await followedProjects(), ...said.filter(({ via }) => !via), ...said.filter(({ via }) => via)]) {
    const project = await getProject(followed.projectId);
    if (!project || found.has(project.id) || followed.via && (await listRuntimePeers(project.id)).some(({ id }) => id === followed.nodeId)) continue;
    found.set(project.id, { ...followed, projectId: project.id, name: project.name });
  }
  return { projects: [...found.values()].sort((left, right) => left.name.localeCompare(right.name)), complete };
}
