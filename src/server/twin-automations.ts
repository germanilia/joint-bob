// A twin's automations, kept here too, so they are listed and can be changed while the twin is away.
//
// Each automation still lives on, and runs on, the machine that owns it. What this machine keeps is the
// owner's last list (peer_snapshots, scope "automations"): the owner pushes it after every change, and it
// is fetched again whenever the list is opened or the twin comes back. A change made here while the twin is
// away waits in twin_automation_edits and goes out, in order, when it answers again. The owner applies each
// waiting change once, and only over an automation not changed after it. When both twins changed it, the list
// shows the conflict and the person chooses which change to keep.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getClusterNode } from "../cluster.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { inBackground, isPeerUnreachable, peerAway } from "../peer-presence.js";
import { WebhookError, type Webhook, type WebhookInput } from "../webhooks.js";
import { signedAutomationFetch } from "./automation-peers.js";
import { peerSnapshot, staleSnapshotReason, storedPeerSnapshot, storePeerSnapshot } from "./peer-snapshots.js";
import { listRuntimePeers } from "./runtime-peers.js";

const SCOPE = "automations";
/** How long a change the owner refused is mentioned above the list. A conflict stays until the person chooses. */
const NOTICE_MS = 24 * 60 * 60_000;
/** How long the owner remembers which waiting changes it applied, so a resent one is not applied twice. */
const APPLIED_MS = 30 * 24 * 60 * 60_000;

/**
 * A change that waited for its twin: the owner applies it once (`id`), and only over an automation not changed since
 * `at`, unless the person chose it over the twin's change (`force`).
 */
export interface QueuedEdit { id: string; at: string; force?: true }
type WaitingCommand = ({ action: "update"; id: string; input: WebhookInput } | { action: "delete"; id: string }) & { force?: true };
type Peer = { id: string; name: string; url: string };
/** Stored as 'replaced' since 2.350.0, when the newer change won on its own; it now waits for the person's choice. */
const CONFLICT = "replaced";
interface EditRow { edit_id: string; peer_node_id: string; automation_id: string; automation_name: string; command: string; edited_at: string; status: "pending" | typeof CONFLICT | "refused"; message: string | null }
/** A change made here that the twin did not apply because the automation was changed there too. */
export interface TwinEditConflict { editId: string; automationId: string; name: string; machine: string; action: "update" | "delete"; editedAt: string }

function ensureSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS twin_automation_edits(seq INTEGER PRIMARY KEY AUTOINCREMENT, edit_id TEXT NOT NULL UNIQUE, peer_node_id TEXT NOT NULL,
    automation_id TEXT NOT NULL, automation_name TEXT NOT NULL, command TEXT NOT NULL, edited_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','replaced','refused')), message TEXT, settled_at TEXT);
  CREATE TABLE IF NOT EXISTS twin_automation_applied(edit_id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
}

/** A peer that does not answer: the owner's stored list stands in. signedAutomationFetch reports it as a 503. */
const notAnswering = (error: unknown) => isPeerUnreachable(error) || error instanceof WebhookError && error.statusCode === 503;

function pendingEdits(db: DatabaseSync, peerId: string): EditRow[] {
  ensureSchema(db);
  return db.prepare("SELECT * FROM twin_automation_edits WHERE peer_node_id=? AND status='pending' ORDER BY seq").all(peerId) as unknown as EditRow[];
}

/** The list as it will be once the waiting changes are applied. */
function withPendingEdits<T extends Webhook>(automations: T[], edits: EditRow[]): T[] {
  let result = automations;
  for (const edit of edits) {
    const command = JSON.parse(edit.command) as WaitingCommand;
    if (command.action === "delete") { result = result.filter((item) => item.id !== command.id); continue; }
    const { creatorAccountId: _creator, ...settings } = command.input;
    result = result.map((item) => item.id === command.id ? { ...item, ...settings } as T : item);
  }
  return result;
}

/**
 * What another machine holds, for the Automations list: its live answer, or the last one it gave when it is
 * slow or away (`stale` then says how old). A twin's waiting changes are shown as made.
 */
export async function peerAutomations<T extends Webhook>(peer: Peer): Promise<{ automations: T[]; stale: string | null }> {
  const snapshot = await peerSnapshot(SCOPE, peer.id, async () => ({ automations: (await signedAutomationFetch(peer, { action: "list" }, 10_000) as { automations: T[] }).automations }), { waitMs: 5_000, unreachable: notAnswering });
  const edits = pendingEdits(await clusterV2Database(), peer.id);
  // It answered while changes still wait for it: send them now rather than on its next return.
  if (edits.length && snapshot.fresh) void flushTwinEdits(peer.id);
  return { automations: withPendingEdits(snapshot.value.automations, edits), stale: snapshot.fresh ? null : staleSnapshotReason(snapshot.fetchedAt) };
}

/** Whether a change to an automation on `nodeId` waits here: the twin is away, or earlier changes still wait for it. */
export async function twinEditMustWait(nodeId: string, command: { action: string; edit?: QueuedEdit }): Promise<boolean> {
  if (command.action !== "update" && command.action !== "delete" || command.edit) return false;
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!isTrustedTwin(db, local.id, nodeId)) return false;
  return peerAway(nodeId) || pendingEdits(db, nodeId).length > 0;
}

/** Keeps a change for the twin that owns the automation and answers as if it were made. */
export async function queueTwinEdit(nodeId: string, command: WaitingCommand): Promise<unknown> {
  const db = await clusterV2Database();
  const known = await storedPeerSnapshot<{ automations: Webhook[] }>(SCOPE, nodeId);
  const current = withPendingEdits(known?.automations ?? [], pendingEdits(db, nodeId)).find((item) => item.id === command.id);
  if (!current) throw new WebhookError(404, "That automation is not known here; wait for its machine to answer");
  db.prepare("INSERT INTO twin_automation_edits(edit_id,peer_node_id,automation_id,automation_name,command,edited_at,status) VALUES(?,?,?,?,?,?,'pending')")
    .run(randomUUID(), nodeId, command.id, current.name, JSON.stringify(command), new Date().toISOString());
  void flushTwinEdits(nodeId);
  if (command.action === "delete") return { ok: true, queued: true };
  return { automation: withPendingEdits([current], pendingEdits(db, nodeId))[0], queued: true };
}

const flushing = new Map<string, Promise<void>>();
/** Sends the changes waiting for a twin, oldest first, one pass at a time. Stops at the first it cannot reach. */
export function flushTwinEdits(peerId: string): Promise<void> {
  const next = (flushing.get(peerId) ?? Promise.resolve()).then(() => flushOnce(peerId));
  const settled = next.catch((error) => console.warn(`Sending waiting automation changes to ${peerId} failed`, error));
  flushing.set(peerId, settled);
  void settled.finally(() => { if (flushing.get(peerId) === settled) flushing.delete(peerId); });
  return settled;
}

async function flushOnce(peerId: string): Promise<void> {
  const db = await clusterV2Database();
  const edits = pendingEdits(db, peerId);
  if (!edits.length) return;
  const peer = (await listRuntimePeers()).find((candidate) => candidate.id === peerId);
  if (!peer) return;
  for (const edit of edits) {
    const { force, ...waiting } = JSON.parse(edit.command) as WaitingCommand;
    const command = { ...waiting, edit: { id: edit.edit_id, at: edit.edited_at, ...(force ? { force } : {}) } };
    try {
      await inBackground(() => signedAutomationFetch(peer, command, 30_000));
    } catch (error) {
      // Away, starting, or busy with a run or a move of this automation: it is sent again on the next return or list.
      if (!(error instanceof WebhookError) || error.statusCode === 503 || error.statusCode === 409) return;
      const status = error.statusCode === 412 ? CONFLICT : "refused";
      db.prepare("UPDATE twin_automation_edits SET status=?, message=?, settled_at=? WHERE edit_id=?").run(status, error.message, new Date().toISOString(), edit.edit_id);
      continue;
    }
    db.prepare("DELETE FROM twin_automation_edits WHERE edit_id=?").run(edit.edit_id);
  }
  db.prepare("DELETE FROM twin_automation_edits WHERE status='refused' AND settled_at<?").run(new Date(Date.now() - NOTICE_MS).toISOString());
}

/** Lines for above the list: changes still waiting, and those a twin refused; plus the conflicts the person chooses between. */
export async function twinEditNotices(): Promise<{ notices: string[]; conflicts: TwinEditConflict[] }> {
  const db = await clusterV2Database();
  ensureSchema(db);
  const names = new Map((await listRuntimePeers()).map((peer) => [peer.id, peer.name]));
  const rows = db.prepare("SELECT * FROM twin_automation_edits WHERE status<>'refused' OR settled_at>=? ORDER BY seq").all(new Date(Date.now() - NOTICE_MS).toISOString()) as unknown as EditRow[];
  const notices: string[] = [];
  const conflicts: TwinEditConflict[] = [];
  const waiting = new Map<string, number>();
  for (const row of rows) {
    const machine = names.get(row.peer_node_id) ?? row.peer_node_id;
    if (row.status === "pending") waiting.set(machine, (waiting.get(machine) ?? 0) + 1);
    else if (row.status === CONFLICT) conflicts.push({ editId: row.edit_id, automationId: row.automation_id, name: row.automation_name, machine, action: (JSON.parse(row.command) as WaitingCommand).action, editedAt: row.edited_at });
    else notices.push(`Your change to "${row.automation_name}" was not applied on ${machine}: ${row.message}`);
  }
  for (const [machine, count] of waiting) notices.unshift(`${count === 1 ? "1 change waits" : `${count} changes wait`} for ${machine} to answer; it is sent when it does.`);
  return { notices, conflicts };
}

/**
 * The person's choice for a conflict. "theirs" keeps the change made on the twin and drops this one. "mine" sends
 * this one again, marked to replace the twin's; it waits if the twin is away.
 */
export async function chooseTwinEdit(editId: string, keep: "mine" | "theirs"): Promise<void> {
  const db = await clusterV2Database();
  ensureSchema(db);
  const row = db.prepare("SELECT * FROM twin_automation_edits WHERE edit_id=? AND status=?").get(editId, CONFLICT) as unknown as EditRow | undefined;
  if (!row) throw new WebhookError(404, "That conflict is no longer there");
  if (keep === "theirs") { db.prepare("DELETE FROM twin_automation_edits WHERE edit_id=?").run(editId); return; }
  db.prepare("UPDATE twin_automation_edits SET status='pending', message=NULL, settled_at=NULL, command=? WHERE edit_id=?").run(JSON.stringify({ ...JSON.parse(row.command) as WaitingCommand, force: true }), editId);
  await flushTwinEdits(row.peer_node_id);
}

/**
 * On the owner, before a change that waited on the twin: undefined to apply it, or the answer when it was already
 * applied (resent after a lost answer) or the automation is already gone. Refused with 412 when the automation
 * changed after the waiting change was made: the twin then asks the person which change to keep.
 */
export function waitingEditOutcome(db: DatabaseSync, edit: QueuedEdit, hook: Webhook | undefined, ownerName: string): "applied" | undefined {
  ensureSchema(db);
  if (db.prepare("SELECT 1 FROM twin_automation_applied WHERE edit_id=?").get(edit.id)) return "applied";
  if (!hook) return undefined;
  if (!edit.force && hook.updatedAt > edit.at) throw new WebhookError(412, `"${hook.name}" was changed on ${ownerName} after this change was made`);
  return undefined;
}

/** On the owner, after a waiting change was applied. */
export function recordWaitingEdit(db: DatabaseSync, edit: QueuedEdit): void {
  ensureSchema(db);
  db.prepare("INSERT OR IGNORE INTO twin_automation_applied VALUES(?,?)").run(edit.id, new Date().toISOString());
  db.prepare("DELETE FROM twin_automation_applied WHERE applied_at<?").run(new Date(Date.now() - APPLIED_MS).toISOString());
}

/** On the owner, after any change: its twins store the new list at once, so it is current there while this machine is away. */
export async function pushAutomationsToTwins(automations: Webhook[]): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const twins = (await listRuntimePeers()).filter((peer) => isTrustedTwin(db, local.id, peer.id));
  await Promise.all(twins.map((twin) => inBackground(() => signedAutomationFetch(twin, { action: "mirror", automations }, 10_000)).catch((error) => {
    // A twin that is away fetches the list when it returns.
    if (!notAnswering(error)) console.warn(`Sending automations to ${twin.name} failed`, error);
  })));
}

/** On the twin: what its twin pushed. */
export async function storeTwinAutomations(peerId: string, automations: Webhook[]): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!isTrustedTwin(db, local.id, peerId)) throw new WebhookError(403, "Only a twin keeps another machine's automations");
  await storePeerSnapshot(SCOPE, peerId, { automations });
}

/** A twin came back, or this machine did: send what waits for it and fetch its list. */
export async function catchUpTwinAutomations(peerId?: string): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const twins = (await listRuntimePeers()).filter((peer) => isTrustedTwin(db, local.id, peer.id) && (!peerId || peer.id === peerId));
  await Promise.all(twins.map(async (twin) => {
    await flushTwinEdits(twin.id);
    await peerAutomations(twin).catch((error) => { if (!notAnswering(error)) throw error; });
  }));
}
