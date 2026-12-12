import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getClusterNode } from "../cluster.js";
import { isTrustedTwin, listTwinRelays } from "../cluster-sharing-policy.js";
import { conversationEventPrivacy } from "../conversation-privacy.js";
import { receiveReplicationBatch, type ReplicationEvent } from "../replication.js";
import { ClusterV2HttpError } from "../cluster-v2-errors.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { clearHarnessSessionCache } from "../harnesses.js";
import { peerAway } from "../peer-presence.js";
import { getSettings } from "../settings.js";
import { applyRelayedProjects, recordRelayedProjects, relayedProjectIds, relayedProjectSchema, relayedProjectsFor } from "../store.js";
import { ensureHubSchema } from "./cluster-hubs.js";
import { removeTranscriptsDeletedBy } from "./deleted-transcripts.js";
import type { PeerEndpoint } from "../cluster-peer-endpoints.js";
import { EVENT_SCOPES, replicationEventProject, replicationPeers, signedPeerPost } from "./replication-v2.js";
import { settled, warnOnChange } from "./quiet-log.js";
import { broadcastReplicationInvalidations } from "./realtime.js";

/* Twins keep the same projects, also the ones another machine owns and shares with only one of
   them through a cluster (cluster-sharing-policy.ts, receivesThroughTwin). The machine that holds
   such a project tells each twin the whole list of them; the twin makes the projects and answers
   with the ones it took. Files, conversations and the rest then travel between the two twins like
   those of any project they share. A project the owner takes back leaves the list, and the twin
   drops it with the next list. */
const target = "/api/cluster/v2/twins/relayed-projects";
export const twinRelaySchema = z.object({ projects: z.array(relayedProjectSchema).max(10000) }).strict();
const replySchema = z.object({ accepted: z.array(z.string().min(1).max(300)).max(10000) }).strict();

// The administration flush runs every few seconds. A twin is told again only when the list differs
// from the one it last answered, or a failed attempt is due a retry. What it last answered is kept
// in the database: a twin that was away when a project was taken back still has it, and must hear
// the shorter list after this node restarts too.
const RETRY_MS = 15_000, MAX_RETRY_MS = 5 * 60_000, UNSUPPORTED_RETRY_MS = 60 * 60_000;
const retries = new Map<string, { count: number; state: string; at: number }>();
const digest = (projects: unknown): string => createHash("sha256").update(JSON.stringify(projects)).digest("hex");
const NOTHING = digest([]);
function ensureRelaySchema(db: DatabaseSync): void {
  ensureHubSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cluster_v2_twin_relay_sent(peer_id TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cluster_v2_twin_relay_cursors(peer_id TEXT PRIMARY KEY, seq INTEGER NOT NULL)`);
}
/** The list a twin last answered; a twin that was never told anything holds the empty one. */
function answeredState(db: DatabaseSync, peer: string): string {
  return (db.prepare("SELECT state FROM cluster_v2_twin_relay_sent WHERE peer_id=?").get(peer) as { state: string } | undefined)?.state ?? NOTHING;
}

export async function flushTwinRelays(peerId?: string): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  ensureRelaySchema(db);
  const twins = replicationPeers(db, local.id).filter((peer) => isTrustedTwin(db, local.id, peer.nodeId));
  for (const peer of retries.keys()) if (!twins.some((twin) => twin.nodeId === peer)) retries.delete(peer);
  if (peerId) retries.delete(peerId);
  for (const twin of twins) {
    if (peerId ? twin.nodeId !== peerId : peerAway(twin.nodeId)) continue;
    const projects = await relayedProjectsFor(twin.nodeId), offered = new Set(projects.map((project) => project.id));
    const held = await relayedProjectIds(twin.nodeId);
    // What left the list stops being shared with the twin now, whether or not it can be told.
    if (held.some((id) => !offered.has(id))) await recordRelayedProjects(twin.nodeId, held.filter((id) => offered.has(id)));
    // A project of another twin of this node needs no forwarding: its owner sends the twin everything itself.
    const forwarded = new Set(projects.filter((project) => !project.ownerIsTwin).map((project) => project.id));
    await forwardRelayedEvents(db, local.id, twin, new Set(held.filter((id) => forwarded.has(id))));
    const state = digest(projects), retry = retries.get(twin.nodeId);
    // Asked for one twin (its repair): it is told again whatever it answered before.
    if ((!peerId && answeredState(db, twin.nodeId) === state) || (retry?.state === state && retry.at > Date.now())) continue;
    try {
      const reply = replySchema.parse(await signedPeerPost(twin, target, { projects }));
      const taken = reply.accepted.filter((id) => offered.has(id));
      await recordRelayedProjects(twin.nodeId, taken);
      // A project the twin just took has a history of events it never saw.
      if (taken.some((id) => !held.includes(id) && forwarded.has(id))) forgetEventCursor(db, twin.nodeId);
      db.prepare("INSERT INTO cluster_v2_twin_relay_sent VALUES(?,?) ON CONFLICT(peer_id) DO UPDATE SET state=excluded.state").run(twin.nodeId, state);
      retries.delete(twin.nodeId);
      settled(`twin-relay:${twin.nodeId}`);
    } catch (error) {
      const count = (retries.get(twin.nodeId)?.count ?? 0) + 1;
      // A twin on a release from before this (404) is asked again once an hour.
      const unsupported = error instanceof ClusterV2HttpError && error.statusCode === 404;
      retries.set(twin.nodeId, { count, state, at: Date.now() + (unsupported ? UNSUPPORTED_RETRY_MS : Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (count - 1))) });
      if (!unsupported) warnOnChange(`twin-relay:${twin.nodeId}`, `Projects could not be passed on to twin ${twin.nodeId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/*
 * What each twin last passed on, per project. A twin sends its whole list whenever any of it changes, and clearing a
 * project's conversation cache makes its next listing read every transcript again: on 2026-12-12 each request from
 * the homeserver cleared 18 projects on the Mac, nearly all of them unchanged.
 */
const lastRelayed = new Map<string, string>();
/** The accepted projects whose passed-on description differs from what `sender` passed on last (each once). */
export function changedRelayedProjects(sender: string, projects: ReadonlyArray<{ id: string }>, accepted: readonly string[]): string[] {
  const sent = new Map(projects.map((project) => [project.id, JSON.stringify(project)]));
  return [...new Set(accepted)].filter((id) => {
    const key = `${sender}\n${id}`, value = sent.get(id);
    if (value !== undefined && lastRelayed.get(key) === value) return false;
    if (value !== undefined) lastRelayed.set(key, value);
    return true;
  });
}

export async function receiveTwinRelays(sender: string, input: unknown): Promise<{ accepted: string[] }> {
  const payload = twinRelaySchema.parse(input), db = await clusterV2Database(), local = await getClusterNode();
  if (!isTrustedTwin(db, local.id, sender)) throw new ClusterV2HttpError(403, "Forbidden");
  const accepted = await applyRelayedProjects(sender, payload.projects, getSettings().projects.homePath);
  for (const id of changedRelayedProjects(sender, payload.projects, accepted)) clearHarnessSessionCache(id);
  return { accepted };
}

/* What other machines record about a passed-on project (its conversations, who runs each, names)
   reaches this node through the cluster, signed by its origin. The twin is in no such cluster and
   cannot check those signatures; it takes them from its twin, which did. This node's own events
   reach the twin directly, like those of any project the two share. */
const eventTarget = "/api/cluster/v2/twins/relayed-events";
const SCAN_ROWS = 500, EVENT_BATCH = 100;
const eventSchema = z.object({
  id: z.string().uuid(), originNodeId: z.string().uuid(), entityType: z.string().min(1).max(80),
  entityKey: z.string().min(1).max(300), operation: z.enum(["upsert", "delete", "settings", "control"]),
  payload: z.unknown(), createdAt: z.string().datetime(),
}).strict();
export const twinRelayEventsSchema = z.object({
  events: z.array(z.object({ projectId: z.string().min(1).max(300), event: eventSchema }).strict()).max(EVENT_BATCH),
}).strict();
const eventRetries = new Map<string, { count: number; at: number }>();

function forgetEventCursor(db: DatabaseSync, peer: string): void {
  db.prepare("DELETE FROM cluster_v2_twin_relay_cursors WHERE peer_id=?").run(peer);
  eventRetries.delete(peer);
}

/** Sends the next stretch of the cluster event log to a twin: the events about the projects passed on to it. */
async function forwardRelayedEvents(db: DatabaseSync, local: string, twin: PeerEndpoint, relayed: Set<string>): Promise<void> {
  if (!relayed.size || (eventRetries.get(twin.nodeId)?.at ?? 0) > Date.now()) return;
  const cursor = (db.prepare("SELECT seq FROM cluster_v2_twin_relay_cursors WHERE peer_id=?").get(twin.nodeId) as { seq: number } | undefined)?.seq ?? 0;
  const rows = db.prepare("SELECT seq,event FROM cluster_v2_relay_log WHERE seq>? ORDER BY seq LIMIT ?").all(cursor, SCAN_ROWS) as unknown as Array<{ seq: number; event: string }>;
  if (!rows.length) return;
  const events = new Map<string, { projectId: string; event: ReplicationEvent }>();
  for (const row of rows) {
    const event = JSON.parse(row.event) as ReplicationEvent;
    if (event.originNodeId === local || event.originNodeId === twin.nodeId || EVENT_SCOPES[event.entityType] !== "project") continue;
    // A private conversation stays where its people put it.
    if (conversationEventPrivacy(db, event)) continue;
    const projectId = replicationEventProject(db, event);
    if (projectId && relayed.has(projectId)) events.set(event.id, { projectId, event });
  }
  try {
    const pending = [...events.values()];
    for (let start = 0; start < pending.length; start += EVENT_BATCH) await signedPeerPost(twin, eventTarget, { events: pending.slice(start, start + EVENT_BATCH) });
    db.prepare("INSERT INTO cluster_v2_twin_relay_cursors VALUES(?,?) ON CONFLICT(peer_id) DO UPDATE SET seq=excluded.seq").run(twin.nodeId, rows[rows.length - 1].seq);
    eventRetries.delete(twin.nodeId);
    settled(`twin-relay-events:${twin.nodeId}`);
  } catch (error) {
    const count = (eventRetries.get(twin.nodeId)?.count ?? 0) + 1;
    eventRetries.set(twin.nodeId, { count, at: Date.now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (count - 1)) });
    warnOnChange(`twin-relay-events:${twin.nodeId}`, `Events of passed-on projects could not be sent to twin ${twin.nodeId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function receiveTwinRelayEvents(sender: string, input: unknown): Promise<{ received: string[] }> {
  const payload = twinRelayEventsSchema.parse(input), db = await clusterV2Database(), local = await getClusterNode();
  if (!isTrustedTwin(db, local.id, sender)) throw new ClusterV2HttpError(403, "Forbidden");
  const relayed = new Set(listTwinRelays(db, sender, local.id));
  const events = payload.events.filter(({ projectId, event }) => relayed.has(projectId) && event.originNodeId !== local.id
    && EVENT_SCOPES[event.entityType] === "project" && (replicationEventProject(db, event as ReplicationEvent) ?? projectId) === projectId)
    .map(({ event }) => event as ReplicationEvent);
  const received: string[] = [];
  // One event this release cannot apply must not hold back the rest, now or on the next attempt.
  try { received.push(...(events.length ? await receiveReplicationBatch({ events }) : [])); }
  catch { for (const event of events) try { received.push(...await receiveReplicationBatch({ events: [event] })); } catch (error) { console.warn(`An event of a passed-on project was not applied (${event.entityType}): ${error instanceof Error ? error.message : String(error)}`); } }
  const applied = events.filter((event) => received.includes(event.id));
  await removeTranscriptsDeletedBy(applied);
  broadcastReplicationInvalidations(applied);
  return { received };
}
