import type { TeamAppMessage, TeamChatView } from '../assistant-teams/app-group.js';
import type { TeamAppFile } from '../assistant-teams/app-files.js';
import type { AuthSession } from '../auth.js';
import { getClusterNode } from '../cluster.js';
import { getSharingCluster } from '../cluster-sharing-policy.js';
import { localTeamScope, requireClusterMember, type ClusterMember } from '../assistant-teams/access.js';
import { TeamError } from '../assistant-teams/store.js';
import type { TeamRequestView } from '../assistant-teams/assignments.js';
import type { TeamProposal } from '../assistant-teams/proposals.js';
import type { TeamAccessRequest } from '../assistant-teams/access-requests.js';
import type { listTeamAutomations, TeamAutomationRequest } from '../assistant-teams/automations.js';
import { signedMachinePost } from './machine-post.js';
import { operate, type Operation } from './routes/assistant-teams.js';
import { peers } from './saved-commands.js';

// A team lives on one machine, its host. Everyone in the team's cluster may steer it from their own machine: this is the one
// place that treats a team on this machine and a team on another cluster member the same. A remote call goes over the signed
// machine channel and names the person's account; the host checks the cluster's signed membership before doing anything.

export interface HubMember { role: string; name: string | null; coordinator: boolean; ready: boolean; uses: string[] }
export interface HubTeamAlert { id: string; kind: 'proposal' | 'access' | 'automation' | 'clarify'; title: string; createdAt: string }
export interface HubTeamStatus { working: number; alerts: HubTeamAlert[]; latestAt: string | null; activityTimes: string[] }
export interface HubTeam {
  /** The cluster the person reaches the team through: the team's own, or one it is shared with (then `shared`). */
  id: string; name: string; clusterId: string; clusterName: string; hostNodeId: string; hostName: string; local: boolean; shared: boolean;
  /** The team's shared project, where its conversations are: the same project on every machine of the cluster. */
  projectId: string;
  allowBob: boolean;
  coordinatorRole: string | null; members: HubMember[];
  status?: HubTeamStatus;
}
const TARGET = (operation: Operation): string => `/api/cluster/v2/assistant-teams/${operation}`;
const PEER_TIMEOUT_MS = 8_000;
/** How long an answer is current. After that it is still given at once, and looked at again behind it. */
const CACHE_MS = Number(process.env.JOINT_BOB_TEAM_HUB_CURRENT_MS) || 15_000;
/** An answer older than this is not given: it is looked for again first. */
const KEEP_MS = 10 * 60_000;
const held = new Map<string, { at: number; teams: HubTeam[]; unreachable: string[] }>();
const inFlight = new Map<string, Promise<{ teams: HubTeam[]; unreachable: string[] }>>();
/** Moves on each invalidation, so a look that began before one does not keep what it found. */
let generation = 0;
/** A change made through this machine: the next answer looks again, and waits for it. */
export function invalidateTeamHubCache(): void { generation++; held.clear(); inFlight.clear(); }

/** What the board and its badge show of the teams: their open alerts. */
const alertsSeen = (teams: readonly HubTeam[]): string => teams.flatMap((team) => (team.status?.alerts ?? []).map((alert) => `${team.id}:${alert.id}`)).sort().join(",");

/** Runs one team operation on the team's host: here, or on the machine that hosts it. */
async function call<T>(member: ClusterMember, hostNodeId: string, operation: Operation, body: Record<string, unknown>): Promise<T> {
  if (hostNodeId === (await getClusterNode()).id) return await operate(member, operation, body) as T;
  const claim = { clusterId: member.clusterId, accountId: member.accountId, homeNodeId: member.homeNodeId, username: member.username };
  const response = await signedMachinePost(hostNodeId, TARGET(operation), { member: claim, ...body }, PEER_TIMEOUT_MS).catch((error: unknown) => {
    throw new TeamError(`The machine that hosts the team did not answer: ${error instanceof Error ? error.message : String(error)}`, 503);
  });
  const text = await response.text();
  // A machine that is still starting asks to be called again: it is as good as away, not a refusal.
  if (response.status === 503 && response.headers.has('retry-after')) throw new TeamError('The machine that hosts the team is starting', 503);
  const parsed = text ? JSON.parse(text) as { error?: string } : {};
  if (!response.ok) throw new TeamError(parsed.error ?? `The machine that hosts the team refused it (${response.status})`, response.status >= 500 ? 502 : response.status);
  return parsed as T;
}

async function teamsOn(member: ClusterMember, hostNodeId: string, clusterName: string, hostName: string): Promise<HubTeam[]> {
  const { teams } = await call<{ teams: Array<{ id: string; clusterId: string; hostNodeId: string; projectId: string; name?: string | null; settings?: { allowBob?: boolean } }> }>(member, hostNodeId, 'list', {});
  return Promise.all(teams.filter(team => team.hostNodeId === hostNodeId).map(async team => {
    const roster = await call<{ host: { name: string }; coordinatorRole: string | null; members: HubMember[]; status?: HubTeamStatus }>(member, hostNodeId, 'roster', { teamId: team.id });
    return {
      id: team.id, name: team.name?.trim() || clusterName, projectId: team.projectId, clusterId: member.clusterId, clusterName, hostNodeId, shared: team.clusterId !== member.clusterId,
      hostName: roster.host.name || hostName, local: hostNodeId === (await getClusterNode()).id,
      allowBob: team.settings?.allowBob !== false,
      coordinatorRole: roster.coordinatorRole, members: roster.members,
      ...(roster.status ? { status: roster.status } : {}),
    };
  }));
}

export const hubTeams = async (session: AuthSession, fresh = false): Promise<HubTeam[]> => (await hubOverview(session, fresh)).teams;

/**
 * The teams as last seen, for the board and its badge, which must not wait on other machines: an answer older than a few
 * seconds is given as it is while it is looked at again, and the person's pages are told when its alerts changed. With
 * nothing seen yet, it waits `waitMs` for the machines and then answers with no teams; those pages are told when they arrive.
 */
export async function hubTeamsAtOnce(session: AuthSession, waitMs = 1_000): Promise<HubTeam[]> {
  const known = held.get(session.accountId);
  if (known && Date.now() - known.at < KEEP_MS) {
    if (Date.now() - known.at >= CACHE_MS) void hubOverview(session).catch(() => undefined);
    return known.teams;
  }
  const looking = hubOverview(session);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), waitMs); });
  try {
    return (await Promise.race([looking, late]))?.teams ?? [];
  } finally { clearTimeout(timer); }
}

/**
 * Every team of the clusters the person joined, on whichever machine hosts it. A machine that cannot be reached offers nothing for
 * now, and its clusters are named `unreachable`: a team there may exist, so no one should be offered a second. An answer older
 * than a few seconds is given at once and looked at again behind it; `fresh` waits for the machines.
 */
export async function hubOverview(session: AuthSession, fresh = false): Promise<{ teams: HubTeam[]; unreachable: string[] }> {
  const known = held.get(session.accountId);
  if (!fresh && known && Date.now() - known.at < CACHE_MS) return known;
  const pending = inFlight.get(session.accountId);
  if (!fresh && known && Date.now() - known.at < KEEP_MS) {
    if (!pending) void lookAgain(session, known).catch((error) => console.warn("Could not look at the teams again", error instanceof Error ? error.message : error));
    return known;
  }
  if (!fresh && pending) return pending;
  return lookAgain(session, known, fresh);
}

/** Asks every machine for its teams. Pages are told when what the board shows of them changed since `before`. */
async function lookAgain(session: AuthSession, before: { teams: HubTeam[] } | undefined, fresh = false): Promise<{ teams: HubTeam[]; unreachable: string[] }> {
  const began = generation;
  const run = (async () => {
    const context = await peers(), here = await getClusterNode();
    // A person signed in here with their account from another machine is a member through the cluster's signed membership, not a local row.
    const members = new Map<string, ClusterMember>();
    for (const cluster of context.clusters) {
      try { members.set(cluster.id, await requireClusterMember(session, cluster.id)); } catch { /* not a member of this one */ }
    }
    const mine = context.clusters.filter(cluster => members.has(cluster.id)), unreachable = new Set<string>();
    // Another machine takes a request as coming from the person's home machine only, so a visitor steers the teams of the machine they are on.
    const lookups = mine.flatMap(cluster => [here.id, ...members.get(cluster.id)!.homeNodeId === here.id ? context.nodes.filter(node => node.clusterIds.includes(cluster.id)).map(node => node.nodeId) : []].map(async hostNodeId => {
      try {
        const member = members.get(cluster.id)!;
        const hostName = hostNodeId === here.id ? here.name : context.nodes.find(node => node.nodeId === hostNodeId)?.name ?? hostNodeId;
        return await teamsOn(member, hostNodeId, getSharingCluster(context.db, cluster.id).name, hostName);
      } catch (error) {
        console.warn(`Could not list the teams of "${cluster.name}" on ${hostNodeId}: ${error instanceof Error ? error.message : error}`);
        unreachable.add(cluster.id);
        return [];
      }
    }));
    if (!session.isRemoteLogin) {
      const owner = await requireClusterMember(session, localTeamScope(session.accountId));
      lookups.push(teamsOn(owner, here.id, 'Local team', here.name));
    }
    const found = (await Promise.all(lookups)).flat();
    // A team reached through more than one of the person's clusters is listed once, through its own cluster when they are in it.
    const teams = found.filter(team => team === (found.find(other => other.id === team.id && !other.shared) ?? found.find(other => other.id === team.id)))
      .sort((a, b) => a.clusterName.localeCompare(b.clusterName) || a.hostName.localeCompare(b.hostName));
    const overview = { at: Date.now(), teams, unreachable: [...unreachable] };
    if (began !== generation) return overview;
    held.set(session.accountId, overview);
    // The board and its badge answered from what was seen before: the person's pages read them again when that is no longer so.
    if (alertsSeen(before?.teams ?? []) !== alertsSeen(teams)) {
      void import("./realtime.js").then(({ announceToAllClients }) => announceToAllClients({ type: "controlCenterChanged" }, session.accountId)).catch(() => undefined);
    }
    return overview;
  })();
  if (!fresh) inFlight.set(session.accountId, run);
  try {
    return await run;
  } finally {
    if (inFlight.get(session.accountId) === run) inFlight.delete(session.accountId);
  }
}

async function teamFor(session: AuthSession, teamId: string): Promise<{ team: HubTeam; member: ClusterMember }> {
  const team = (await hubTeams(session)).find(candidate => candidate.id === teamId) ?? (await hubTeams(session, true)).find(candidate => candidate.id === teamId);
  if (!team) throw new TeamError('No such team among your clusters', 404);
  return { team, member: await requireClusterMember(session, team.clusterId) };
}

export async function hubRequests(session: AuthSession, teamId: string, limit?: number): Promise<TeamRequestView[]> {
  return (await hubChat(session, teamId, limit)).requests;
}
/** The requests and, from a host that has it, the chat around them: the default group's other messages and who wrote what. */
export async function hubChat(session: AuthSession, teamId: string, limit?: number): Promise<{ requests: TeamRequestView[]; chat?: TeamChatView }> {
  const { team, member } = await teamFor(session, teamId);
  const { requests, chat } = await call<{ requests: TeamRequestView[]; chat?: TeamChatView }>(member, team.hostNodeId, 'requests', { teamId, ...(limit ? { limit } : {}) });
  return { requests, ...(chat ? { chat } : {}) };
}
/** A team's place, for work that must find it again after a restart. */
export interface TeamRef { clusterId: string; hostNodeId: string; teamId: string }
export async function hubTeamRef(session: AuthSession, teamId: string): Promise<TeamRef> {
  const { team } = await teamFor(session, teamId);
  return { clusterId: team.clusterId, hostNodeId: team.hostNodeId, teamId };
}
/** Reads a team's requests on its host without looking the team up first: for a person whose machine has just started. */
export async function hubRequestsOn(session: AuthSession, ref: TeamRef): Promise<TeamRequestView[]> {
  const member = await requireClusterMember(session, ref.clusterId);
  return (await call<{ requests: TeamRequestView[] }>(member, ref.hostNodeId, 'requests', { teamId: ref.teamId })).requests;
}
export async function hubAssign(session: AuthSession, teamId: string, role: string | null, message: string, requestId: string, subjectId: string | null = null): Promise<TeamRequestView> {
  const { team, member } = await teamFor(session, teamId);
  // Sent only when chosen: a host on an older version refuses fields it does not know.
  return (await call<{ request: TeamRequestView }>(member, team.hostNodeId, 'assign', { teamId, role, message, requestId, ...(subjectId ? { subjectId } : {}) })).request;
}
/**
 * A message typed in the team's chat in the app. A team with a default Telegram group posts it there and returns the
 * posted `message`; otherwise it starts a `request`. `chat` is sent only once the host has said it has a default group.
 */
export async function hubSay(session: AuthSession, teamId: string, role: string | null, message: string, requestId: string, subjectId: string | null, chat: boolean, files: TeamAppFile[] = []): Promise<{ request?: TeamRequestView; message?: TeamAppMessage }> {
  const { team, member } = await teamFor(session, teamId);
  const { request, message: posted } = await call<{ request?: TeamRequestView; message?: TeamAppMessage }>(member, team.hostNodeId, 'assign', { teamId, role, message, requestId, ...(subjectId ? { subjectId } : {}), ...(chat ? { chat: true } : {}), ...(files.length ? { files } : {}) });
  return posted ? { message: posted } : { request };
}
export async function hubRoute(session: AuthSession, teamId: string, assignmentId: string, route: { kind: 'new' } | { kind: 'continue'; subjectId: string }): Promise<void> {
  const { team, member } = await teamFor(session, teamId);
  await call(member, team.hostNodeId, 'route', { teamId, assignmentId, route });
}
export async function hubCancel(session: AuthSession, teamId: string, ref: string | null): Promise<{ request: TeamRequestView; stopFailures: number }> {
  const { team, member } = await teamFor(session, teamId);
  return call(member, team.hostNodeId, 'cancel', { teamId, ref });
}
export async function hubRetry(session: AuthSession, teamId: string, ref: string | null): Promise<{ previous: TeamRequestView; request: TeamRequestView }> {
  const { team, member } = await teamFor(session, teamId);
  return call(member, team.hostNodeId, 'retry', { teamId, ref });
}
export async function hubProposals(session: AuthSession, teamId: string, limit?: number): Promise<TeamProposal[]> {
  const { team, member } = await teamFor(session, teamId);
  return (await call<{ proposals: TeamProposal[] }>(member, team.hostNodeId, 'proposals', { teamId, ...(limit ? { limit } : {}) })).proposals;
}
export async function hubDecideProposal(session: AuthSession, teamId: string, proposalId: string, decision: 'approve' | 'reject'): Promise<{ proposal: TeamProposal }> {
  const { team, member } = await teamFor(session, teamId);
  const result = await call<{ proposal: TeamProposal }>(member, team.hostNodeId, 'decide_proposal', { teamId, proposalId, decision });
  held.clear();
  return result;
}
/** What else waits in the chat for a person: access a member asked for, and automations it proposed. */
export async function hubAccessRequests(session: AuthSession, teamId: string): Promise<TeamAccessRequest[]> {
  const { team, member } = await teamFor(session, teamId);
  return (await call<{ requests: TeamAccessRequest[] }>(member, team.hostNodeId, 'access_requests', { teamId })).requests;
}
export async function hubAutomations(session: AuthSession, teamId: string): Promise<Awaited<ReturnType<typeof listTeamAutomations>>> {
  const { team, member } = await teamFor(session, teamId);
  return call(member, team.hostNodeId, 'automations', { teamId });
}
export async function hubDecideAutomation(session: AuthSession, teamId: string, requestId: string, decision: 'approve' | 'reject'): Promise<{ request: TeamAutomationRequest }> {
  const { team, member } = await teamFor(session, teamId);
  return call(member, team.hostNodeId, 'decide_automation', { teamId, requestId, decision });
}
/** Deletes a team on its host. Everyone's cached overview is dropped, so no picker keeps offering it. */
export async function hubDelete(session: AuthSession, teamId: string): Promise<{ deleted: string }> {
  const { team, member } = await teamFor(session, teamId);
  const result = await call<{ deleted: string }>(member, team.hostNodeId, 'delete', { teamId });
  held.clear();
  return result;
}
