import { randomUUID } from "node:crypto";
import { NotFoundError } from "./not-found.js";
import { ownedByAdmin } from "./ownership.js";
import { mkdirSync } from "node:fs";
import { resolveDataDirectory } from "./data-directory.js";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openNodeDatabase } from "./node-database.js";
import { appendAuditEvent, ensureAuditSchema } from "./audit.js";
import { getClusterNode } from "./cluster.js";
import type { PeerEndpoint } from "./cluster-peer-endpoints.js";
import { ClusterV2HttpError } from "./cluster-v2-errors.js";
import { isTrustedTwin } from "./cluster-sharing-policy.js";
import { getConversationOwnership } from "./conversation-ownership.js";
import { isPeerUnreachable } from "./peer-presence.js";
import { isHarnessId } from "./types.js";
import { decryptSecretValue, encryptSecretValue, clearSecretAccountFiles, ensureSecretSchema, getScopeSecretAccounts, normalizeWebsiteOrigin, secretMadeElsewhere, setScopeSecretAccounts, SECRET_PROVIDERS, type SecretKind, type SecretProvider, type SecretScopeType } from "./secrets.js";

/** The material a replicating account carries to a peer. Values travel in the event body,
    which the mesh transport already authenticates and encrypts in flight; each side stores
    them under its own key. */
export interface SecretAssignmentPayload {
  scopeType: "workspace" | "project" | "conversation";
  scopeId: string;
}

export interface SecretAccountPayload {
  label: string;
  provider: SecretProvider;
  /** Cluster export preference; twins receive owned accounts regardless of this flag. */
  replicate?: boolean;
  projectId?: string;
  variables: Array<{ name: string; kind: SecretKind; value: string }>;
  /** Optional for compatibility with events sent by older nodes. */
  workspaceIds?: string[];
  /** Every scope attachment, including projects the receiving node may not share yet. */
  assignments?: SecretAssignmentPayload[];
  /** Website accounts keep their origin binding on every node, so values stay out of the shell. */
  websiteOrigin?: string | null;
}

export interface SecretCredentialEvent {
  id: string;
  entityKey: string;
  operation: "upsert";
  value: SecretAccountPayload;
  updatedAt: string;
  originNodeId: string;
  createdAt: string;
}

interface EventRow { event_id: string; entity_key: string; operation: "upsert"; payload_encrypted: string; updated_at: string; origin_node_id: string; created_at: string }
interface VersionRow { updated_at: string; origin_node_id: string }

const dataDir = resolveDataDirectory();
const databasePath = path.join(dataDir, "node.db");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let database: DatabaseSync | undefined;

function db(): DatabaseSync {
  if (database) return database;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  database = openNodeDatabase(databasePath);
  database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  ensureSecretSchema(database);
  ensureAuditSchema(database);
  database.exec(`
    CREATE TABLE IF NOT EXISTS secret_credential_events (event_id TEXT PRIMARY KEY, entity_key TEXT NOT NULL, operation TEXT NOT NULL, payload_encrypted TEXT NOT NULL, updated_at TEXT NOT NULL, origin_node_id TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS secret_credential_deliveries (event_id TEXT NOT NULL, peer_id TEXT NOT NULL, attempts INTEGER NOT NULL, next_attempt_at TEXT NOT NULL, delivered_at TEXT, last_error TEXT, PRIMARY KEY(event_id, peer_id));
    CREATE TABLE IF NOT EXISTS secret_credential_inbox (event_id TEXT PRIMARY KEY, origin_node_id TEXT NOT NULL, received_at TEXT NOT NULL);
  `);
  return database;
}

function compareVersion(left: VersionRow, right: VersionRow): number {
  return left.updated_at === right.updated_at ? left.origin_node_id.localeCompare(right.origin_node_id) : left.updated_at.localeCompare(right.updated_at);
}

function eventFromRow(row: EventRow): SecretCredentialEvent {
  return {
    id: row.event_id, entityKey: row.entity_key, operation: "upsert",
    value: JSON.parse(decryptSecretValue(row.payload_encrypted)) as SecretAccountPayload,
    updatedAt: row.updated_at, originNodeId: row.origin_node_id, createdAt: row.created_at,
  };
}

/** Wire input from a peer that may be running a different build, so every field is checked
    before anything is written (NFR7): a malformed batch is rejected, never half-applied. */
function validateEvent(event: SecretCredentialEvent): void {
  if (!UUID_PATTERN.test(event.id)) throw new Error("Secret credential event ID must be a UUID");
  if (!UUID_PATTERN.test(event.entityKey)) throw new Error("Secret credential event key must be a secret account UUID");
  if (event.operation !== "upsert") throw new Error("Secret credential event operation must be upsert");
  if (!event.updatedAt || Number.isNaN(Date.parse(event.updatedAt))) throw new Error("Secret credential event needs an ISO updatedAt");
  if (!event.originNodeId) throw new Error("Secret credential event needs an origin node ID");
  const value = event.value;
  if (!value || typeof value.label !== "string" || !value.label.trim() || value.label.length > 64) throw new Error("Secret credential event needs a label");
  if (!(SECRET_PROVIDERS as readonly string[]).includes(value.provider)) throw new Error("Secret credential event provider is invalid");
  if (value.replicate !== undefined && typeof value.replicate !== "boolean") throw new Error("Secret credential event replicate flag is invalid");
  if (value.projectId !== undefined && (typeof value.projectId !== "string" || !value.projectId.trim() || value.projectId.length > 300)) throw new Error("Secret credential event project ID is invalid");
  if (value.provider === "website" && value.websiteOrigin == null) throw new Error("Website secret accounts require a website origin");
  if (value.websiteOrigin != null && (typeof value.websiteOrigin !== "string" || normalizeWebsiteOrigin(value.websiteOrigin) !== value.websiteOrigin)) throw new Error("Secret credential event website origin is invalid");
  if (!Array.isArray(value.variables) || value.variables.length < 1 || value.variables.length > 20) throw new Error("Secret credential event needs between 1 and 20 variables");
  for (const variable of value.variables) {
    if (!variable || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable.name)) throw new Error("Secret credential event variable name is invalid");
    if (variable.kind !== "value" && variable.kind !== "file") throw new Error("Secret credential event variable kind must be value or file");
    if (value.websiteOrigin != null && variable.kind === "file") throw new Error("Website credential accounts cannot contain file variables");
    if (typeof variable.value !== "string" || variable.value.length > 100000) throw new Error("Secret credential event variable value is invalid");
  }
  if (value.workspaceIds !== undefined && (!Array.isArray(value.workspaceIds) || value.workspaceIds.length > 100 || new Set(value.workspaceIds).size !== value.workspaceIds.length || value.workspaceIds.some((id) => typeof id !== "string" || !id || id !== id.trim() || id.length > 300))) {
    throw new Error("Secret credential event workspace IDs are invalid");
  }
  if (value.assignments !== undefined && (!Array.isArray(value.assignments) || value.assignments.length > 200 || new Set(value.assignments.map((entry) => `${entry?.scopeType}:${entry?.scopeId}`)).size !== value.assignments.length || value.assignments.some((entry) => !entry || typeof entry !== "object" || !["workspace", "project", "conversation"].includes(entry.scopeType) || typeof entry.scopeId !== "string" || !entry.scopeId.trim() || entry.scopeId.length > 300))) {
    throw new Error("Secret credential event assignments are invalid");
  }
}

function insertEvent(handle: DatabaseSync, event: SecretCredentialEvent): void {
  handle.prepare("INSERT OR IGNORE INTO secret_credential_events (event_id, entity_key, operation, payload_encrypted, updated_at, origin_node_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(event.id, event.entityKey, event.operation, encryptSecretValue(JSON.stringify(event.value)), event.updatedAt, event.originNodeId, event.createdAt);
}

function workspaceIds(handle: DatabaseSync, accountId: string): string[] {
  return (handle.prepare("SELECT scope_id FROM secret_assignments WHERE scope_type = 'workspace' AND account_id = ? ORDER BY scope_id").all(accountId) as unknown as Array<{ scope_id: string }>).map((row) => row.scope_id);
}

function assignments(handle: DatabaseSync, accountId: string): SecretAssignmentPayload[] {
  return (handle.prepare("SELECT scope_type, scope_id FROM secret_assignments WHERE account_id = ? ORDER BY scope_type, scope_id").all(accountId) as unknown as Array<{ scope_type: SecretAssignmentPayload["scopeType"]; scope_id: string }>)
    .map((row) => ({ scopeType: row.scope_type, scopeId: row.scope_id }));
}

/** Website sign-in still requires one account per origin in a scope; ordinary accounts
    with overlapping variables can coexist and are selected explicitly by the agent. */
function assertNoScopeCollision(handle: DatabaseSync, scopeType: SecretAssignmentPayload["scopeType"], scopeId: string, accountId: string, value: SecretAccountPayload): void {
  if (value.websiteOrigin == null) return;
  const duplicate = handle.prepare("SELECT 1 FROM secret_assignments s JOIN secret_accounts a ON a.id = s.account_id WHERE s.scope_type = ? AND s.scope_id = ? AND a.id != ? AND a.website_origin = ?").get(scopeType, scopeId, accountId, value.websiteOrigin);
  if (duplicate) throw new Error("Selected website accounts have duplicate origins");
}

function applyWorkspaceAssignments(handle: DatabaseSync, accountId: string, value: SecretAccountPayload): void {
  const ids = value.workspaceIds;
  if (ids === undefined) return;
  for (const id of ids) assertNoScopeCollision(handle, "workspace", id, accountId, value);
  handle.prepare("DELETE FROM secret_assignments WHERE scope_type = 'workspace' AND account_id = ?").run(accountId);
  const insert = handle.prepare("INSERT INTO secret_assignments (scope_type, scope_id, account_id) SELECT 'workspace', id, ? FROM workspaces WHERE id = ?");
  for (const id of ids) if (ownedByAdmin("workspace", id, handle)) insert.run(accountId, id);
}

/** Applies the full attachment set. Project and conversation rows are stored even when the
    scope does not exist on this node yet, so an attachment activates on its own once the
    project arrives through a later invitation. */
function applyAssignments(handle: DatabaseSync, accountId: string, value: SecretAccountPayload): void {
  if (value.assignments === undefined) return;
  handle.prepare("DELETE FROM secret_assignments WHERE account_id = ?").run(accountId);
  const local = handle.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cluster_v2_local_secret_assignments'").get()
    ? handle.prepare("SELECT scope_type AS scopeType, scope_id AS scopeId FROM cluster_v2_local_secret_assignments WHERE account_id = ?").all(accountId) as unknown as SecretAssignmentPayload[] : [];
  const insert = handle.prepare("INSERT OR IGNORE INTO secret_assignments (scope_type, scope_id, account_id) VALUES (?, ?, ?)");
  for (const entry of [...value.assignments, ...local]) {
    if (entry.scopeType === "workspace" && !handle.prepare("SELECT 1 FROM workspaces WHERE id = ?").get(entry.scopeId)) continue;
    // Never onto a member's project or workspace.
    if ((entry.scopeType === "project" || entry.scopeType === "workspace") && !ownedByAdmin(entry.scopeType, entry.scopeId, handle)) continue;
    assertNoScopeCollision(handle, entry.scopeType, entry.scopeId, accountId, value);
    insert.run(entry.scopeType, entry.scopeId, accountId);
  }
}

/** A locally created account belongs to twins only when the admin owns it and its project.
    Imported project accounts stay on the explicitly granted cluster path. */
export function ownsSecretForTwin(handle: DatabaseSync, nodeId: string, accountId: string, projectId?: string | null): boolean {
  if (!projectId) return ownedByAdmin("secret", accountId, handle);
  if (!ownedByAdmin("project", projectId, handle)) return false;
  return !handle.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sharing_resource_owners'").get()
    || !handle.prepare("SELECT 1 FROM sharing_resource_owners WHERE kind = 'project' AND resource_id = ? AND owner_node_id <> ?").get(projectId, nodeId);
}

/** Rebuilds the twin outbox from the admin's own accounts, never received copies. */
function refreshOutbox(handle: DatabaseSync, nodeId: string): void {
  const obsolete = `SELECT e.event_id FROM secret_credential_events e LEFT JOIN secret_accounts a ON a.id=e.entity_key
    WHERE a.id IS NULL OR e.updated_at<>a.updated_at`;
  handle.prepare(`DELETE FROM secret_credential_deliveries WHERE event_id IN (${obsolete})`).run();
  handle.prepare(`DELETE FROM secret_credential_events WHERE event_id IN (${obsolete})`).run();
  const replicating = (handle.prepare("SELECT id, label, provider, replicate, project_id, variables_encrypted, website_origin, updated_at, origin_node_id FROM secret_accounts WHERE origin_node_id = '' OR origin_node_id = ?").all(nodeId) as unknown as Array<{ id: string; label: string; provider: SecretProvider; replicate: number; project_id: string | null; variables_encrypted: string; website_origin: string | null; updated_at: string; origin_node_id: string }>)
    .filter((row) => ownsSecretForTwin(handle, nodeId, row.id, row.project_id));
  const eligible = new Set(replicating.map(account => account.id));
  for (const row of handle.prepare("SELECT event_id, entity_key FROM secret_credential_events WHERE origin_node_id = ?").all(nodeId) as Array<{ event_id: string; entity_key: string }>) {
    if (eligible.has(row.entity_key)) continue;
    handle.prepare("DELETE FROM secret_credential_deliveries WHERE event_id = ?").run(row.event_id);
    handle.prepare("DELETE FROM secret_credential_events WHERE event_id = ?").run(row.event_id);
  }
  for (const account of replicating) {
    const originNodeId = account.origin_node_id || nodeId;
    if (!account.origin_node_id) handle.prepare("UPDATE secret_accounts SET origin_node_id = ? WHERE id = ?").run(nodeId, account.id);
    const known = handle.prepare("SELECT payload_encrypted FROM secret_credential_events WHERE entity_key = ? AND updated_at = ? AND origin_node_id = ?").get(account.id, account.updated_at, originNodeId) as { payload_encrypted: string } | undefined;
    const knownPayload = known ? JSON.parse(decryptSecretValue(known.payload_encrypted)) as SecretAccountPayload : undefined;
    if (knownPayload?.assignments !== undefined && knownPayload.replicate !== undefined) continue;
    const updatedAt = known ? new Date(Math.max(Date.now(), Date.parse(account.updated_at) + 1)).toISOString() : account.updated_at;
    if (known) handle.prepare("UPDATE secret_accounts SET updated_at = ? WHERE id = ?").run(updatedAt, account.id);
    insertEvent(handle, {
      id: randomUUID(), entityKey: account.id, operation: "upsert",
      value: { label: account.label, provider: account.provider, replicate: Boolean(account.replicate), ...(account.project_id ? { projectId: account.project_id } : {}), variables: JSON.parse(decryptSecretValue(account.variables_encrypted)), ...(account.website_origin ? { websiteOrigin: account.website_origin } : {}), workspaceIds: workspaceIds(handle, account.id), assignments: assignments(handle, account.id) },
      updatedAt, originNodeId, createdAt: new Date().toISOString(),
    });
  }
}

/** Enrols owned accounts for active twins. Callers must authorize the twin relationship;
    ordinary cluster sharing uses scoped credentials, not this outbox. */
export async function enqueueSecretCredentialSync(peerIds: string[], actorId?: string): Promise<number> {
  const local = await getClusterNode();
  const handle = db();
  const at = new Date().toISOString();
  handle.exec("BEGIN IMMEDIATE");
  try {
    refreshOutbox(handle, local.id);
    let enrolled = 0;
    for (const peerId of peerIds) {
      enrolled += Number(handle.prepare("INSERT OR IGNORE INTO secret_credential_deliveries (event_id, peer_id, attempts, next_attempt_at, delivered_at, last_error) SELECT event_id, ?, 0, ?, NULL, NULL FROM secret_credential_events WHERE origin_node_id=?").run(peerId, at, local.id).changes);
      handle.prepare("UPDATE secret_credential_deliveries SET attempts = 0, next_attempt_at = ?, last_error = NULL WHERE peer_id = ? AND delivered_at IS NULL").run(at, peerId);
    }
    // A row for a pass that queued something for a peer, none for a pass that found nothing new.
    // Twins are flushed every few seconds, and a row per pass was 27,000 rows a day that said nothing.
    if (enrolled > 0) appendAuditEvent(handle, { eventType: "secrets.credentials.sync", actorType: actorId ? "user" : "system", actorId, entityType: "secrets.credentials", entityId: "sync", details: { peers: peerIds.length, enrolled } });
    handle.exec("COMMIT");
    return enrolled;
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}

/** Returns only what an explicit `enqueueSecretCredentialSync` has already enrolled for this peer. */
export async function secretCredentialEventsForPeer(peerId: string, now = new Date()): Promise<SecretCredentialEvent[]> {
  const rows = db().prepare("SELECT e.event_id, e.entity_key, e.operation, e.payload_encrypted, e.updated_at, e.origin_node_id, e.created_at FROM secret_credential_events e JOIN secret_credential_deliveries d ON d.event_id = e.event_id WHERE d.peer_id = ? AND d.delivered_at IS NULL AND d.next_attempt_at <= ? ORDER BY e.created_at, e.event_id LIMIT 100").all(peerId, now.toISOString()) as unknown as EventRow[];
  return rows.map(eventFromRow);
}

export async function receiveSecretCredentialEvents(events: SecretCredentialEvent[]): Promise<string[]> {
  for (const event of events) validateEvent(event);
  const handle = db();
  handle.exec("BEGIN IMMEDIATE");
  try {
    const received: string[] = [];
    const inbox = handle.prepare("INSERT OR IGNORE INTO secret_credential_inbox (event_id, origin_node_id, received_at) VALUES (?, ?, ?)");
    for (const event of events) {
      if (!inbox.run(event.id, event.originNodeId, new Date().toISOString()).changes) { received.push(event.id); continue; }
      const current = handle.prepare("SELECT updated_at, origin_node_id, project_id FROM secret_accounts WHERE id = ?").get(event.entityKey) as (VersionRow & { project_id: string | null }) | undefined;
      const scopedCopy = handle.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cluster_v2_scoped_secret_copies'").get()
        && handle.prepare("SELECT 1 FROM cluster_v2_scoped_secret_copies WHERE account_id = ? AND peer_id = ?").get(event.entityKey, event.originNodeId);
      const order = current ? compareVersion({ updated_at: event.updatedAt, origin_node_id: event.originNodeId }, current) : 1;
      // Equal versions can promote a scoped copy after pairing. Never replace a member's
      // account or attach a project-owned account to a member's project.
      if ((order > 0 || order === 0 && scopedCopy) && ownedByAdmin("secret", event.entityKey, handle)
        && (!current?.project_id || ownedByAdmin("project", current.project_id, handle))
        && (!event.value.projectId || ownedByAdmin("project", event.value.projectId, handle))) {
        // Re-encrypted here with this node's own key, never stored under the sender's.
        handle.prepare("INSERT INTO secret_accounts (id, label, provider, variables_encrypted, replicate, project_id, website_origin, origin_node_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label, provider = excluded.provider, variables_encrypted = excluded.variables_encrypted, replicate = excluded.replicate, project_id = excluded.project_id, website_origin = excluded.website_origin, origin_node_id = excluded.origin_node_id, updated_at = excluded.updated_at")
          .run(event.entityKey, event.value.label, event.value.provider, encryptSecretValue(JSON.stringify(event.value.variables)), event.value.replicate === false ? 0 : 1, event.value.projectId ?? null, event.value.websiteOrigin ?? null, event.originNodeId, event.updatedAt, event.updatedAt);
        // A former cluster copy now follows its owner's twin snapshots. An empty scoped
        // snapshot must not delete it after the promotion.
        if (scopedCopy) handle.prepare("DELETE FROM cluster_v2_scoped_secret_copies WHERE account_id = ? AND peer_id = ?").run(event.entityKey, event.originNodeId);
        applyAssignments(handle, event.entityKey, event.value);
        if (event.value.assignments === undefined) applyWorkspaceAssignments(handle, event.entityKey, event.value);
      }
      insertEvent(handle, event);
      received.push(event.id);
    }
    handle.exec("COMMIT");
    return received;
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}

/** Every account this machine made and still has, whoever owns it here: a twin removes its copy of any other. */
export async function originSecretAccountIds(): Promise<string[]> {
  const local = await getClusterNode();
  return (db().prepare("SELECT id FROM secret_accounts WHERE origin_node_id = '' OR origin_node_id = ? ORDER BY id").all(local.id) as unknown as Array<{ id: string }>).map((row) => row.id);
}

/** Removes the copies of accounts their owner has deleted. Cluster copies follow their own snapshots. */
export async function removeDeletedTwinSecrets(originNodeId: string, accountIds: string[]): Promise<string[]> {
  const handle = db(), live = new Set(accountIds);
  const has = (name: string) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const scoped = has("cluster_v2_scoped_secret_copies") ? "AND id NOT IN (SELECT account_id FROM cluster_v2_scoped_secret_copies)" : "";
  const tables = ["secret_assignments", "cluster_v2_local_secret_assignments"].filter(has);
  handle.exec("BEGIN IMMEDIATE");
  try {
    const removed = (handle.prepare(`SELECT id FROM secret_accounts WHERE origin_node_id = ? ${scoped}`).all(originNodeId) as unknown as Array<{ id: string }>)
      .map((row) => row.id).filter((id) => !live.has(id) && ownedByAdmin("secret", id, handle));
    for (const id of removed) {
      for (const table of tables) handle.prepare(`DELETE FROM ${table} WHERE account_id = ?`).run(id);
      handle.prepare("DELETE FROM secret_accounts WHERE id = ?").run(id);
    }
    handle.exec("COMMIT");
    for (const id of removed) clearSecretAccountFiles(id);
    return removed;
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}

export interface SecretAttachmentChange extends SecretAssignmentPayload { accountId: string; attached: boolean }

/** A twin attached or detached an account this machine owns: kept here, so every twin receives it. */
export async function applyTwinAttachment(change: SecretAttachmentChange): Promise<void> {
  const local = await getClusterNode(), handle = db();
  const account = handle.prepare("SELECT project_id FROM secret_accounts WHERE id = ? AND (origin_node_id = '' OR origin_node_id = ?)").get(change.accountId, local.id) as { project_id: string | null } | undefined;
  if (!account || !ownsSecretForTwin(handle, local.id, change.accountId, account.project_id)) throw new NotFoundError("Secret account not found");
  if (change.scopeType !== "conversation" && !ownedByAdmin(change.scopeType, change.scopeId, handle)) throw new NotFoundError("Secret scope not found");
  const { accountIds } = await getScopeSecretAccounts(change.scopeType, change.scopeId);
  if (accountIds.includes(change.accountId) === change.attached) return;
  await setScopeSecretAccounts(change.scopeType, change.scopeId, change.attached ? [...accountIds, change.accountId] : accountIds.filter((id) => id !== change.accountId));
}

/** The machine that claimed a conversation, when any has. */
async function conversationOwner(scopeType: SecretScopeType, scopeId: string): Promise<string | undefined> {
  if (scopeType !== "conversation") return undefined;
  const [engine, sessionId] = scopeId.split(":", 2);
  if (!isHarnessId(engine) || !sessionId) return undefined;
  return (await getConversationOwnership(engine, sessionId))?.ownerNodeId;
}

/** A change to a conversation's accounts that the machine running it would not take. Told to the person as it is. */
export class SecretAttachmentRefused extends Error {
  readonly expose = true;
  readonly status = 409;
}

/** The routes to this machine's peers. The signed request is passed in, so this can be asked without a network. */
export interface ConversationRunnerTransport {
  peer: (nodeId: string) => PeerEndpoint | undefined;
  post: (peer: PeerEndpoint, target: string, payload: unknown) => Promise<unknown>;
}

export const CONVERSATION_RUNNER_ATTACHMENT_PATH = "/api/cluster/v2/twins/credentials/conversation-attachment";

/** Why a peer refused, as it said it: without the status the transport puts in front. */
const refusalReason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Peer returned \d+(?:: )?/, "");

/** Takes back on the machine that runs the conversation the changes it already took. Returns what it did not take back. */
async function untake(peer: PeerEndpoint, taken: SecretAttachmentChange[], transport: ConversationRunnerTransport): Promise<string[]> {
  const left: string[] = [];
  for (const change of taken) {
    try { await transport.post(peer, CONVERSATION_RUNNER_ATTACHMENT_PATH, { ...change, attached: !change.attached }); }
    catch { left.push(change.accountId); }
  }
  return left;
}

/**
 * The agents of a conversation read the secrets of the machine that runs it. A conversation another machine runs is told
 * of each change made here to the accounts twin sync does not carry to it. A change it does not take is refused after the
 * ones it took are taken back there, so the caller can undo the whole change here.
 */
export async function mirrorOnConversationRunner(scopeType: SecretScopeType, scopeId: string, accountIds: string[], previous: string[], transport: ConversationRunnerTransport): Promise<void> {
  const owner = await conversationOwner(scopeType, scopeId);
  if (!owner) return;
  const local = (await getClusterNode()).id;
  if (owner === local) return;
  const handle = db();
  const changed = [...new Set([...previous, ...accountIds])].filter((id) => previous.includes(id) !== accountIds.includes(id));
  // An account made here reaches a twin that runs the conversation together with the account itself.
  const told = changed.filter((id) => secretMadeElsewhere(id) || !isTrustedTwin(handle, local, owner));
  if (!told.length) return;
  const label = (accountId: string) => (handle.prepare("SELECT label FROM secret_accounts WHERE id = ?").get(accountId) as { label: string }).label;
  const peer = transport.peer(owner);
  const name = peer?.name ?? owner;
  const taken: SecretAttachmentChange[] = [];
  for (const accountId of told) {
    const attached = accountIds.includes(accountId);
    const undone = `"${label(accountId)}" was not ${attached ? "attached" : "removed"}`;
    if (!peer) throw new SecretAttachmentRefused(`${name} runs this conversation and cannot be reached from this machine, so ${undone}.`);
    const change = { accountId, scopeType, scopeId, attached };
    try { await transport.post(peer, CONVERSATION_RUNNER_ATTACHMENT_PATH, change); }
    catch (error) {
      const left = taken.length ? await untake(peer, taken, transport) : [];
      const leftover = left.length ? ` "${left.map((id) => label(id)).join("\", \"")}" was ${left.length === 1 ? "attached there and could not be taken back; remove it" : "changed there and could not be changed back; remove them"} on that machine.` : " Nothing was changed.";
      if (isPeerUnreachable(error)) throw new SecretAttachmentRefused(`${name} runs this conversation and did not answer, so ${undone}. Try again when it is online.${leftover}`);
      throw new SecretAttachmentRefused(`${name} runs this conversation and did not take "${label(accountId)}": ${refusalReason(error)}.${leftover}`);
    }
    taken.push(change);
  }
}

/**
 * The attachments made here to conversations other machines run, given to those machines again. Twin sync never carries
 * them, so each is repeated whenever its machine is heard from: a machine keeps what it already has, and one that refuses
 * does not stop the next.
 */
export async function catchUpConversationRunnerAttachments(transport: ConversationRunnerTransport, onlyOwner?: string): Promise<void> {
  const handle = db();
  // The table is made the first time a secret is shared; until then nothing was attached anywhere else.
  if (!handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cluster_v2_local_secret_assignments'").get()) return;
  const scopes = new Map<string, string[]>();
  for (const row of handle.prepare("SELECT scope_id, account_id FROM cluster_v2_local_secret_assignments WHERE scope_type='conversation' ORDER BY scope_id, account_id").all() as Array<{ scope_id: string; account_id: string }>) {
    scopes.set(row.scope_id, [...(scopes.get(row.scope_id) ?? []), row.account_id]);
  }
  for (const [scopeId, accountIds] of scopes) {
    const owner = await conversationOwner("conversation", scopeId);
    if (!owner || (onlyOwner && owner !== onlyOwner)) continue;
    try { await mirrorOnConversationRunner("conversation", scopeId, accountIds, [], transport); }
    catch (error) { console.warn(`Conversation secrets stay on this machine: ${error instanceof Error ? error.message : "the machine that runs the conversation did not answer"}`); }
  }
}

/**
 * One of the person's twins changed the accounts of a conversation this machine runs. The account is here already, as a
 * twin's or a cluster member's copy: only the attachment travels. Anything else is refused, and the sender tells the person.
 */
export async function applyConversationRunnerAttachment(senderNodeId: string, change: SecretAttachmentChange): Promise<void> {
  const local = await getClusterNode(), handle = db();
  if (!isTrustedTwin(handle, local.id, senderNodeId)) throw new ClusterV2HttpError(403, "Forbidden");
  if (await conversationOwner(change.scopeType, change.scopeId) !== local.id) throw new ClusterV2HttpError(404, "This machine does not run the conversation");
  const { accountIds } = await getScopeSecretAccounts(change.scopeType, change.scopeId);
  if (accountIds.includes(change.accountId) === change.attached) return;
  if (!handle.prepare("SELECT 1 FROM secret_accounts WHERE id = ?").get(change.accountId)) throw new ClusterV2HttpError(422, "This machine does not have that secret account");
  await setScopeSecretAccounts(change.scopeType, change.scopeId, change.attached ? [...accountIds, change.accountId] : accountIds.filter((id) => id !== change.accountId));
}

export async function recordSecretCredentialReceipt(peerId: string, eventIds: string[]): Promise<void> {
  if (!eventIds.length) return;
  const handle = db();
  handle.exec("BEGIN IMMEDIATE");
  try {
    const update = handle.prepare("UPDATE secret_credential_deliveries SET delivered_at = COALESCE(delivered_at, ?), last_error = NULL WHERE peer_id = ? AND event_id = ?");
    for (const id of eventIds) update.run(new Date().toISOString(), peerId, id);
    handle.exec("COMMIT");
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}

export async function recordSecretCredentialFailure(peerId: string, eventIds: string[], message: string, now = new Date()): Promise<void> {
  if (!eventIds.length) return;
  const handle = db();
  handle.exec("BEGIN IMMEDIATE");
  try {
    const current = handle.prepare("SELECT attempts FROM secret_credential_deliveries WHERE peer_id = ? AND event_id = ? AND delivered_at IS NULL");
    const update = handle.prepare("UPDATE secret_credential_deliveries SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE peer_id = ? AND event_id = ? AND delivered_at IS NULL");
    for (const id of eventIds) {
      const row = current.get(peerId, id) as { attempts: number } | undefined;
      if (!row) continue;
      const attempts = row.attempts + 1;
      update.run(attempts, new Date(now.getTime() + Math.min(300, 2 ** Math.min(attempts, 8)) * 1000).toISOString(), message, peerId, id);
    }
    handle.exec("COMMIT");
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}
