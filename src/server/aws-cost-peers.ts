// A project's AWS costs can be read by another machine that shares the project: the EC2 instance whose role may read the
// account, while the person sits at their own computer. Their page asks through this machine, signed.
import { z } from "zod";
import { listBoards } from "../aws-costs/store.js";
import { runAsAccount } from "../account-context.js";
import { getClusterNode, type ClusterPeer } from "../cluster.js";
import { signClusterRequest } from "../cluster-protocol.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { adminAccountId, ownerAsActor } from "../ownership.js";
import { peerFetch } from "../relay/transport.js";
import { getProject } from "../store.js";
import { AwsCostError, costCommandSchema, runCostCommand, type Caller, type CostCommand } from "./aws-cost-commands.js";
import { costStatus, type CostStatus } from "./aws-cost-view.js";
import { awsCostDatabase } from "./aws-cost-database.js";
import { peerSnapshot } from "./peer-snapshots.js";
import { listRuntimePeers } from "./runtime-peers.js";

const TARGET = "/api/cluster/v2/aws-costs";
/** The AI writes a draft while the person waits, an access test asks AWS about twenty times, and other settings and an end wait for the check under way. */
const PATIENCE_MS: Partial<Record<CostCommand["action"], number>> = { draft: 150_000, "test-access": 90_000, save: 90_000, remove: 90_000 };

/** `admin`: the person who asks is the admin of the machine that signs. Only a twin's word on it counts. */
const signedCommandSchema = z.object({ command: costCommandSchema, admin: z.boolean() }).strict();

const PROJECTS_TARGET = `${TARGET}/projects`;

async function signedPost(peer: ClusterPeer, target: string, content: object, patience: number): Promise<Awaited<ReturnType<typeof peerFetch>>> {
  const local = await getClusterNode(), body = Buffer.from(JSON.stringify(content));
  try {
    return await peerFetch(new URL(target, peer.url), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(patience), body,
      headers: { "Content-Type": "application/json", Authorization: signClusterRequest(await clusterV2Database(), local.id, peer.id, "POST", target, body) },
    }, peer.id);
  } catch { throw new AwsCostError(503, `${peer.name} did not answer`); }
}

async function signedCostCommand(peer: ClusterPeer, command: CostCommand, admin: boolean): Promise<unknown> {
  const reply = await signedPost(peer, TARGET, { command, admin }, PATIENCE_MS[command.action] ?? 20_000);
  // Up to 2.406 a project had one AWS account and no board, and that machine does not know the word.
  if (reply.status === 400 && command.action === "board") throw new AwsCostError(409, `${peer.name} runs an older Joint Bob. Update it to see its AWS costs from here.`);
  const answer = await reply.json() as { error?: string } | null;
  if (!reply.ok) throw new AwsCostError(reply.status, answer?.error ?? `${peer.name} refused the request`);
  return answer;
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

/** A command from another machine. A twin belongs to the same person, so its admin acts as the admin here; any other machine may look. */
export async function receiveCostCommand(peerId: string, body: unknown): Promise<unknown> {
  const { command, admin } = signedCommandSchema.parse(body);
  if (!(await listRuntimePeers(command.projectId)).some((peer) => peer.id === peerId)) throw new AwsCostError(403, "This project is not shared with your machine");
  const mine = admin && isTrustedTwin(await clusterV2Database(), (await getClusterNode()).id, peerId);
  if (!mine) return runCostCommand(command, { accountId: null, admin: false, write: false });
  return runAsAccount(ownerAsActor(undefined), () => runCostCommand(command, { accountId: adminAccountId() ?? null, admin: true, write: true }));
}

export interface CostMachine { id: string; name: string; local: boolean; /** The same person's machine: its costs can be changed from here. */ twin: boolean; costs: CostStatus | null; /** Why it could not be asked. */ error: string | null }

/** The machines that share a project, and which of them follow its AWS costs. */
export async function costMachines(id: string, caller: Caller): Promise<CostMachine[]> {
  const project = await getProject(id);
  if (!project) throw new AwsCostError(404, "Project not found");
  const local = await getClusterNode(), db = await clusterV2Database(), command: CostCommand = { action: "status", projectId: project.id };
  const others = (await listRuntimePeers(project.id)).map(async (peer): Promise<CostMachine> => {
    const machine = { id: peer.id, name: peer.name, local: false, twin: isTrustedTwin(db, local.id, peer.id) };
    const ask = () => signedCostCommand(peer, command, caller.admin) as Promise<CostStatus | null>;
    try { return { ...machine, costs: (await peerSnapshot(`aws-costs:${project.id}`, peer.id, ask, { unreachable: (error) => (error as AwsCostError).status === 503 })).value, error: null }; }
    catch (error) { return { ...machine, costs: null, error: (error as Error).message }; }
  });
  return [{ id: local.id, name: local.name, local: true, twin: true, costs: await runCostCommand(command, caller) as CostStatus | null, error: null }, ...await Promise.all(others)];
}

export interface FollowedProject extends CostStatus { projectId: string; name: string }

/** The projects whose costs this machine follows. */
export async function followedProjects(): Promise<FollowedProject[]> {
  const db = await awsCostDatabase();
  const projects = await Promise.all(listBoards(db).map(async (board) => {
    const project = await getProject(board.projectId);
    return project && { projectId: project.id, name: project.name, ...costStatus(db, board) };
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
    const ask = async () => {
      const reply = await signedPost(peer, PROJECTS_TARGET, {}, 20_000);
      if (!reply.ok) throw new AwsCostError(reply.status, `${peer.name} refused the request`);
      return await reply.json() as FollowedProject[];
    };
    try { return (await peerSnapshot("aws-costs-projects", peer.id, ask, { unreachable: (error) => (error as AwsCostError).status === 503 })).value; }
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
