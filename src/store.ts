import { visitorClusterIds } from "./auth.js";
import { canonicalLocalHome } from './accounts.js';
import { isLocalTeamScope, verifyReceivedMember } from './assistant-teams/access.js';
import { teamProjectClusterIds } from './assistant-teams/shared-clusters.js';
import { inheritWorkspaceSharing } from "./selected-sharing.js";
import { NotFoundError } from "./not-found.js";
import { actingAccount, type ActingAccount } from "./account-context.js";
import { accountInCluster } from "./cluster-accounts.js";
import { actorOwns, adminAccountId, forgetResourceOwner, newResourceOwner, resourceOwner, setResourceOwner } from "./ownership.js";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { resolveDataDirectory } from "./data-directory.js";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { openNodeDatabase } from "./node-database.js";
import { nanoid } from "nanoid";
import { z } from "zod";
import { ensureDedicatedSecretTypesMigration, ensureWorkspaceSecretsMigration, rekeySecretAssignments } from "./secrets-migration.js";
import { getClusterNode } from "./cluster.js";
import {
  applyResourcePolicy, deleteSharedResource, ensureResourceSharingSchema, registerLocalSharingResource,
  ResourceSharingError, hasCurrentResourcePolicyContext, type SignedResourcePolicy,
} from "./cluster-sharing.js";
import {
  answerIsNotKept, asOneLookup, listTwinRelays, projectPassedOnByTwin, receivesProjectFromOwner, registerOwnedResource,
  resourceClusterIds, setTwinRelays, untilWriteOrLeaseEnd,
} from "./cluster-sharing-policy.js";
import {
  ensureProjectMetadataSchema, metadataForProject, portableProjectMetadataSchema, projectMetadataEnvelopeSchema, projectMetadataVisible,
  recordProjectMetadataReceipt, storedProjectMetadata, validateProjectMetadataVersion, type ProjectMetadataEnvelope,
} from "./cluster-project-metadata.js";
import type { ProjectRecord, WorkspaceId, WorkspaceRecord } from "./types.js";

interface AddProjectOptions {
  /** Server-owned team allocation only; never accepted from project HTTP input. */
  teamScope?: { clusterId: string; executorAccountId: string };
  synced?: boolean;
  macPath?: string;
  syncFolderId?: string;
  type?: WorkspaceId;
  color?: string;
  /** @deprecated Accepted for compatibility; projects never generate instructions. */
  writeInstructions?: boolean;
}

interface ProjectRow {
  id: string;
  name: string;
  workspace_id: WorkspaceId;
  color: string | null;
  path: string;
  mac_path: string | null;
  sync_folder_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ProjectLocationRow {
  nodeId: string;
  path: string;
}

interface LegacyStore {
  projects?: ProjectRecord[];
}

export class WorkspaceError extends Error {}

/** These names are taken by the managed home's own folders, so a workspace cannot use them. */
const reservedWorkspaceIds = new Set(["projects", "tickets"]);

const dataDir = resolveDataDirectory();
const legacyStorePath = path.join(dataDir, "projects.json");
const databasePath = path.join(dataDir, "node.db");
let database: DatabaseSync | null = null;
let databaseInitialization: Promise<DatabaseSync> | null = null;
let localNodeId = "";

function trimEdgeChars(value: string, chars: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && chars.includes(value[start])) start += 1;
  while (end > start && chars.includes(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

function slug(value: string): string {
  return trimEdgeChars(value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"), "-") || "project";
}

function generatedSyncFolderId(project: Pick<ProjectRecord, "id" | "name">): string {
  return `joint-bob-${slug(project.name)}-${project.id}`;
}

function rowToProject(db: DatabaseSync, row: ProjectRow): ProjectRecord {
  // What a record takes from other tables is kept until the next write. The record itself, its
  // locations and its cluster list are made anew each time, because callers change them.
  const kept = untilWriteOrLeaseEnd(db, "rowToProject", [row.id], () => {
    const locationRows = db.prepare(`
    SELECT node_id AS nodeId, path
    FROM project_locations
    WHERE project_id = ?
    ORDER BY node_id
  `).all(row.id) as unknown as ProjectLocationRow[];
    const sharing = db.prepare("SELECT owner_node_id FROM sharing_resource_owners WHERE kind='project' AND resource_id=?")
      .get(row.id) as { owner_node_id: string } | undefined;
    return {
      locations: locationRows.map((location) => ({ nodeId: location.nodeId, path: location.path })),
      sharing: sharing && { ownerNodeId: sharing.owner_node_id, clusterIds: resourceClusterIds(db, localNodeId, "project", row.id) },
    };
  });
  const locations = kept.locations.map((location) => ({ nodeId: location.nodeId, path: location.path }));
  const sharing = kept.sharing;
  return {
    id: row.id,
    name: row.name,
    type: row.workspace_id,
    ...(row.color ? { color: row.color } : {}),
    path: row.path,
    ...(row.mac_path ? { macPath: row.mac_path } : {}),
    ...(row.sync_folder_id ? { syncFolderId: row.sync_folder_id } : {}),
    ...(locations.length ? { locations } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(sharing ? {
      ownerNodeId: sharing.ownerNodeId,
      locallyOwned: sharing.ownerNodeId === localNodeId,
      clusterIds: [...sharing.clusterIds],
    } : {}),
  };
}

function saveProjectLocations(db: DatabaseSync, project: ProjectRecord, sourceNodeId?: string): void {
  const locations = [...(project.locations ?? [])];
  if (sourceNodeId) locations.push({ nodeId: sourceNodeId, path: project.path });
  const save = db.prepare(`
    INSERT INTO project_locations (project_id, node_id, path)
    VALUES (?, ?, ?)
    ON CONFLICT(project_id, node_id) DO UPDATE SET path = excluded.path
  `);
  for (const location of locations) save.run(project.id, location.nodeId, path.resolve(location.path));
}

function projectValues(project: ProjectRecord): SQLInputValue[] {
  return [
    project.id,
    project.name,
    project.type ?? "personal",
    project.color ?? null,
    project.path,
    project.macPath ?? null,
    project.syncFolderId ?? null,
    project.createdAt,
    project.updatedAt,
  ];
}

function saveProject(db: DatabaseSync, project: ProjectRecord): void {
  db.prepare(`
    INSERT INTO projects (id, name, workspace_id, color, path, mac_path, sync_folder_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      workspace_id = excluded.workspace_id,
      color = excluded.color,
      path = excluded.path,
      mac_path = excluded.mac_path,
      sync_folder_id = excluded.sync_folder_id,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `).run(...projectValues(project));
}

function saveNewLocalProject(db: DatabaseSync, project: ProjectRecord, teamScope?: AddProjectOptions['teamScope']): void {
  db.exec("SAVEPOINT project_create");
  try {
    saveProject(db, project);
    if (teamScope) db.prepare('INSERT INTO assistant_team_projects VALUES(?,?,?)').run(project.id, teamScope.clusterId, teamScope.executorAccountId);
    registerLocalSharingResource(db, localNodeId, { kind: "project", id: project.id });
    inheritWorkspaceSharing(db, localNodeId, project.id, project.type ?? "personal");
    db.exec("RELEASE project_create");
  } catch (error) {
    db.exec("ROLLBACK TO project_create; RELEASE project_create");
    throw error;
  }
}

function resolveProjectId(db: DatabaseSync, id: string): string | undefined {
  const project = db.prepare("SELECT id FROM projects WHERE id = ?").get(id) as { id: string } | undefined;
  if (project) return project.id;
  const alias = db.prepare("SELECT project_id FROM project_aliases WHERE alias_id = ?").get(id) as { project_id: string } | undefined;
  if (!alias) return undefined;
  return (db.prepare("SELECT id FROM projects WHERE id = ?").get(alias.project_id) as { id: string } | undefined)?.id;
}

interface VersionRow {
  updated_at: string;
  origin_node_id: string;
}

interface NameState extends VersionRow {
  kind: "override" | "tombstone";
  name?: string;
}

/* Asked on every visibility check. Tables are made when a feature is first used and are not dropped
   while the node runs, so one that was found stays found. Only for the opened store database and
   outside a transaction: the start-up migrations rename and drop tables, and a rollback takes a new
   table away again. A missing table is looked for every time. */
const tablesFound = new WeakMap<DatabaseSync, Set<string>>();
function tableExists(db: DatabaseSync, name: string): boolean {
  const found = tablesFound.get(db);
  if (found?.has(name)) return true;
  const exists = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  if (exists && db === database && db.isTransaction === false) { if (found) found.add(name); else tablesFound.set(db, new Set([name])); }
  return exists;
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).some((entry) => entry.name === column);
}

function compareVersion(left: VersionRow, right: VersionRow): number {
  return left.updated_at === right.updated_at
    ? left.origin_node_id.localeCompare(right.origin_node_id)
    : left.updated_at.localeCompare(right.updated_at);
}

function rekeyProjectNames(db: DatabaseSync, aliasId: string, projectId: string): void {
  const hasOverrides = tableExists(db, "name_overrides");
  const hasTombstones = tableExists(db, "name_override_tombstones");
  if (!hasOverrides && !hasTombstones) return;
  const states: NameState[] = [];
  if (hasOverrides) states.push(...(db.prepare("SELECT name, updated_at, origin_node_id FROM name_overrides WHERE scope = 'projects' AND key IN (?, ?)").all(aliasId, projectId) as unknown as Array<VersionRow & { name: string }>).map((state) => ({ ...state, kind: "override" as const })));
  if (hasTombstones) states.push(...(db.prepare("SELECT updated_at, origin_node_id FROM name_override_tombstones WHERE scope = 'projects' AND key IN (?, ?)").all(aliasId, projectId) as unknown as VersionRow[]).map((state) => ({ ...state, kind: "tombstone" as const })));
  if (!states.length) return;
  const winner = states.reduce((current, state) => compareVersion(state, current) > 0 ? state : current);
  if (hasOverrides) db.prepare("DELETE FROM name_overrides WHERE scope = 'projects' AND key IN (?, ?)").run(aliasId, projectId);
  if (hasTombstones) db.prepare("DELETE FROM name_override_tombstones WHERE scope = 'projects' AND key IN (?, ?)").run(aliasId, projectId);
  if (winner.kind === "override") db.prepare("INSERT INTO name_overrides (scope, key, name, updated_at, origin_node_id) VALUES ('projects', ?, ?, ?, ?)").run(projectId, winner.name!, winner.updated_at, winner.origin_node_id);
  else db.prepare("INSERT INTO name_override_tombstones (scope, key, updated_at, origin_node_id) VALUES ('projects', ?, ?, ?)").run(projectId, winner.updated_at, winner.origin_node_id);
}

function rekeyProjectQueue(db: DatabaseSync, aliasId: string, projectId: string): void {
  if (!tableExists(db, "queued_prompts")) return;
  const prefixLength = aliasId.length + 1;
  for (const table of ["queued_prompts", "queued_prompt_tombstones"]) {
    db.prepare(`UPDATE ${table} SET queue_key = ? || substr(queue_key, ?)
      WHERE substr(queue_key, 1, ?) = ?`).run(projectId, prefixLength, prefixLength, `${aliasId}:`);
  }
  for (const table of ["queued_prompt_sequences", "queued_prompt_settings", "queued_prompt_control"]) {
    if (!tableExists(db, table)) continue;
    const rows = db.prepare(`SELECT * FROM ${table} WHERE substr(queue_key, 1, ?) = ?`).all(prefixLength, `${aliasId}:`);
    for (const row of rows) {
      const key = projectId + String(row.queue_key).slice(aliasId.length);
      if (table === "queued_prompt_sequences") {
        db.prepare(`INSERT INTO queued_prompt_sequences VALUES (?, ?) ON CONFLICT(queue_key)
          DO UPDATE SET sequence = MAX(sequence, excluded.sequence)`).run(key, row.sequence);
      } else if (table === "queued_prompt_control") {
        db.prepare(`INSERT INTO queued_prompt_control VALUES (?, ?, ?) ON CONFLICT(queue_key)
          DO UPDATE SET sequence = excluded.sequence, paused = excluded.paused
          WHERE excluded.sequence > sequence`).run(key, row.sequence, row.paused);
      } else {
        db.prepare(`INSERT INTO queued_prompt_settings VALUES (?, ?, ?) ON CONFLICT(queue_key)
          DO UPDATE SET sequence = excluded.sequence, settings = excluded.settings
          WHERE excluded.sequence > sequence`).run(key, row.sequence, row.settings);
      }
    }
    db.prepare(`DELETE FROM ${table} WHERE substr(queue_key, 1, ?) = ?`).run(prefixLength, `${aliasId}:`);
  }
}

function rekeyProjectState(db: DatabaseSync, aliasId: string, projectId: string): void {
  rekeyProjectNames(db, aliasId, projectId);
  rekeySecretAssignments(db, aliasId, projectId);
  rekeyProjectQueue(db, aliasId, projectId);
}

function saveProjectAlias(db: DatabaseSync, aliasId: string, projectId: string): void {
  if (aliasId === projectId) return;
  if (db.prepare("SELECT id FROM projects WHERE id = ?").get(aliasId)) throw new Error("Project alias cannot replace a canonical project ID");
  if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId)) throw new Error("Project alias target must be a canonical project");
  db.prepare(`
    INSERT INTO project_aliases (alias_id, project_id, created_at)
    VALUES (?, ?, ?)
    ON CONFLICT(alias_id) DO UPDATE SET project_id = excluded.project_id
  `).run(aliasId, projectId, new Date().toISOString());
  rekeyProjectState(db, aliasId, projectId);
}

async function migrateLegacyProjects(db: DatabaseSync): Promise<void> {
  const count = db.prepare("SELECT COUNT(*) AS count FROM projects").get() as { count: number };
  if (count.count > 0) return;
  let legacy: LegacyStore;
  try {
    legacy = JSON.parse(await fs.readFile(legacyStorePath, "utf8")) as LegacyStore;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  db.exec("BEGIN");
  try {
    for (const project of legacy.projects ?? []) saveProject(db, project);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Renames the pre-workspace schema in place. The ids, labels and project memberships are
    untouched, and no directory is moved: only the table and column names change. */
function migrateWorkspaceSchema(db: DatabaseSync): void {
  if (tableExists(db, "project_types") && !tableExists(db, "workspaces")) db.exec("ALTER TABLE project_types RENAME TO workspaces");
  if (tableExists(db, "projects") && tableHasColumn(db, "projects", "project_type") && !tableHasColumn(db, "projects", "workspace_id")) {
    // SQLite rewrites the column name inside the legacy CHECK too, which dropWorkspaceCheckConstraint then removes.
    db.exec("ALTER TABLE projects RENAME COLUMN project_type TO workspace_id");
  }
}

/** Homes created before user-defined workspaces still carry a two-value CHECK; rebuild the table to drop it. */
function dropWorkspaceCheckConstraint(db: DatabaseSync): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get() as { sql: string } | undefined;
  if (!row || !/CHECK\s*\(\s*workspace_id/i.test(row.sql)) return;
  // Foreign keys stay off across the swap so dropping the old table does not cascade into
  // project_locations and project_aliases. PRAGMA foreign_keys is a no-op inside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE projects_rebuilt (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          workspace_id TEXT NOT NULL DEFAULT 'personal',
          path TEXT NOT NULL UNIQUE,
          mac_path TEXT,
          sync_folder_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO projects_rebuilt (id, name, workspace_id, path, mac_path, sync_folder_id, created_at, updated_at)
          SELECT id, name, workspace_id, path, mac_path, sync_folder_id, created_at, updated_at FROM projects;
        DROP TABLE projects;
        ALTER TABLE projects_rebuilt RENAME TO projects;
        CREATE UNIQUE INDEX IF NOT EXISTS projects_sync_folder_id
          ON projects(sync_folder_id) WHERE sync_folder_id IS NOT NULL;
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

/** The GitHub credential group model is gone; its tables are dropped once the migration has read them. */
const legacyGitHubTables = [
  "github_accounts", "github_project_auth", "github_auth_migrations", "github_legacy_file_migrations",
  "github_account_tombstones", "github_project_auth_tombstones", "github_credential_events",
  "github_credential_deliveries", "github_credential_inbox",
];

function dropLegacyGitHubSchema(db: DatabaseSync): void {
  if (tableHasColumn(db, "workspaces", "github_group")) db.exec("ALTER TABLE workspaces DROP COLUMN github_group");
  for (const table of legacyGitHubTables) db.exec(`DROP TABLE IF EXISTS ${table}`);
}

/** Nodes start without workspaces. Test fixtures, which create projects in "personal" and
    "work", ask for those two on a brand-new node. */
function seedTestWorkspaces(db: DatabaseSync): void {
  if (process.env.JOINT_BOB_TEST_DEFAULT_WORKSPACES !== "1") return;
  if ((db.prepare("SELECT COUNT(*) AS total FROM workspaces").get() as { total: number }).total > 0) return;
  const now = new Date().toISOString();
  const seed = db.prepare("INSERT INTO workspaces (id, label, created_at, updated_at) VALUES (?, ?, ?, ?)");
  seed.run("personal", "Personal", now, now);
  seed.run("work", "Work", now, now);
}

/** One in-flight initialisation is shared, so concurrent first callers cannot build rival handles. */
async function projectDatabase(): Promise<DatabaseSync> {
  if (database) return database;
  databaseInitialization ??= initializeProjectDatabase().catch((error) => {
    databaseInitialization = null;
    throw error;
  });
  return databaseInitialization;
}

async function initializeProjectDatabase(): Promise<DatabaseSync> {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const db = openNodeDatabase(databasePath);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    // The rename runs before the CREATE TABLE block: otherwise an empty `workspaces`
    // would already exist and the legacy `project_types` could not be renamed onto it.
    migrateWorkspaceSchema(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        workspace_id TEXT NOT NULL DEFAULT 'personal',
        color TEXT,
        path TEXT NOT NULL UNIQUE,
        mac_path TEXT,
        sync_folder_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS projects_sync_folder_id
        ON projects(sync_folder_id) WHERE sync_folder_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS project_locations (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (project_id, node_id)
      );
      CREATE TABLE IF NOT EXISTS project_aliases (
        alias_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_aliases_project_id ON project_aliases(project_id);
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    if (!tableHasColumn(db, "projects", "workspace_id")) {
      db.exec("ALTER TABLE projects ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'personal'");
    }
    dropWorkspaceCheckConstraint(db);
    seedTestWorkspaces(db);
    if (!tableHasColumn(db, "projects", "color")) {
      db.exec("ALTER TABLE projects ADD COLUMN color TEXT");
    }
    // Reads the github_* tables and workspaces.github_group, so it must precede the drop below.
    ensureWorkspaceSecretsMigration(db);
    ensureDedicatedSecretTypesMigration(db);
    dropLegacyGitHubSchema(db);
    await migrateLegacyProjects(db);
    ensureResourceSharingSchema(db);
    mergeAllTwinWorkspaceCopies(db);
    localNodeId = (await getClusterNode()).id;
    // Older deletions removed the native row but left a live owner policy behind.
    // Only the original owner can retire it; remote metadata may still be in transit.
    const orphaned = db.prepare(`SELECT p.resource_id id,p.generation FROM cluster_v2_resource_policy p
      JOIN sharing_resource_owners o ON o.kind=p.kind AND o.resource_id=p.resource_id
      LEFT JOIN projects r ON r.id=p.resource_id
      WHERE p.kind='project' AND p.deleted=0 AND p.owner_node_id=? AND o.owner_node_id=? AND r.id IS NULL`)
      .all(localNodeId, localNodeId) as Array<{ id: string; generation: number }>;
    for (const row of orphaned) deleteSharedResource(db, localNodeId, "project", row.id, row.generation);
  } catch (error) {
    db.close();
    throw error;
  }
  database = db;
  return db;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await projectDatabase();
  const rows = db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as unknown as ProjectRow[];
  // Three kept answers are asked for every row; as one lookup they share one reading of the write counters.
  return asOneLookup(db, () => rows.filter((row) => projectMetadataVisible(db, localNodeId, row.id) && projectVisibleToActor(db, row.id)).map((row) => rowToProject(db, row)));
}

/**
 * The wall between people on this node. The node itself sees every project. A person sees
 * their own projects, and projects received from a cluster they joined; never another local
 * person's, even one shared into the same cluster. Twin copies are the admin's own machine's.
 * A visitor from another node sees projects shared into a cluster their home node is in.
 */
function sharedTeamHostPresent(db: DatabaseSync, clusterId: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM sharing_memberships WHERE cluster_id=? AND node_id=?').get(clusterId, localNodeId));
}
function projectVisibleToActor(db: DatabaseSync, projectId: string, account: ActingAccount | undefined = actingAccount()): boolean {
  if (!account) return true;
  // Asked for the same person and project on every request. The answer is kept until the next write,
  // under everything about the person that it is read from.
  const actor = JSON.stringify([account.accountId, account.username, account.role, account.isRemoteLogin, account.homeNodeId]);
  return untilWriteOrLeaseEnd(db, "projectVisibleToActor", [actor, projectId], () => visibleToActor(db, projectId, account));
}
function visibleToActor(db: DatabaseSync, projectId: string, account: ActingAccount): boolean {
  const teamClusters = tableExists(db, 'assistant_team_projects') ? teamProjectClusterIds(db, projectId) : undefined;
  if (teamClusters) {
    // A team's members are read from the sign-in tables through another connection.
    answerIsNotKept();
    // A member of the team's own cluster, or of one it is shared with.
    return teamClusters.some((clusterId) => {
      try {
        if (!isLocalTeamScope(clusterId) && !sharedTeamHostPresent(db, clusterId)) return false;
        verifyReceivedMember(db, { clusterId, accountId: account.accountId, username: account.username, homeNodeId: account.homeNodeId ?? canonicalLocalHome(db) });
        return true;
      } catch { return false; }
    });
  }
  const owner = (db.prepare("SELECT owner_node_id FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(projectId) as { owner_node_id: string } | undefined)?.owner_node_id ?? localNodeId;
  const sharedIn = (): string[] => { try { return resourceClusterIds(db, localNodeId, "project", projectId); } catch { return []; } };
  const clusters = () => owner === localNodeId ? [] : sharedIn();
  if (account.isRemoteLogin) {
    // A visitor's clusters are read from the sign-in tables through another connection.
    answerIsNotKept();
    // A visitor sees projects shared into the clusters they joined at home, as it states them.
    if (!account.homeNodeId || !tableExists(db, "sharing_memberships")) return false;
    const homeClusters = new Set((db.prepare("SELECT cluster_id FROM sharing_memberships WHERE node_id = ?").all(account.homeNodeId) as unknown as Array<{ cluster_id: string }>).map((row) => row.cluster_id));
    const joined = new Set(visitorClusterIds(account.accountId).filter((clusterId) => homeClusters.has(clusterId)));
    return sharedIn().some((clusterId) => joined.has(clusterId));
  }
  if (owner === localNodeId) return actorOwns("project", projectId, account, db);
  if (isActiveTwin(db, owner)) return account.role === "admin";
  if (clusters().some((clusterId) => accountInCluster(db, account.accountId, clusterId))) return true;
  // A project a twin passed on is the admin's, like the twin's own.
  return account.role === "admin" && projectPassedOnByTwin(db, localNodeId, projectId);
}

/** Who this project's agents run as on this node: a local project's owner, the admin for a
    twin's copy of the admin's own projects, or the cluster account for a received project. */
export async function projectRuntimeOwner(projectId: string): Promise<{ accountId: string | undefined } | { clusterId: string } | undefined> {
  const db = await projectDatabase();
  const canonical = resolveProjectId(db, projectId);
  if (!canonical) return undefined;
  const owner = (db.prepare("SELECT owner_node_id FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(canonical) as { owner_node_id: string } | undefined)?.owner_node_id ?? localNodeId;
  if (owner === localNodeId) return { accountId: resourceOwner("project", canonical, db) };
  if (isActiveTwin(db, owner)) return { accountId: undefined };
  let clusters: string[] = [];
  try { clusters = resourceClusterIds(db, localNodeId, "project", canonical); } catch { clusters = []; }
  return clusters.length ? { clusterId: [...clusters].sort()[0] } : { accountId: undefined };
}

/** Whether the acting person may see this project; for checks outside the store. */
export async function projectVisible(projectId: string, account: ActingAccount | undefined = actingAccount()): Promise<boolean> {
  const db = await projectDatabase();
  const canonical = resolveProjectId(db, projectId);
  return Boolean(canonical && projectVisibleToActor(db, canonical, account));
}

/** True when the project is one of this person's own (this node's, or an active twin's) and no cluster can see it. */
export async function projectPrivateToOwner(projectId: string): Promise<boolean> {
  const db = await projectDatabase();
  const canonical = resolveProjectId(db, projectId);
  if (!canonical) return false;
  const owner = (db.prepare("SELECT owner_node_id FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(canonical) as { owner_node_id: string } | undefined)?.owner_node_id ?? localNodeId;
  if (owner !== localNodeId && !isActiveTwin(db, owner)) return false;
  // A project with no owner row was never registered for sharing. Any other failure propagates: unknown is not private.
  if (!db.prepare("SELECT 1 FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(canonical)) return true;
  return resourceClusterIds(db, localNodeId, "project", canonical).length === 0;
}

export async function canonicalProjectId(projectId: string): Promise<string | undefined> {
  return resolveProjectId(await projectDatabase(), projectId);
}

function applyProjectResourcePolicyInDatabase(
  db: DatabaseSync, localNodeId: string, senderNodeId: string, input: SignedResourcePolicy,
): void {
  ensureResourceSharingSchema(db);
  if (input.body.kind !== "project") throw new ResourceSharingError("Invalid project policy", 400);
  const resourceId = input.body.resourceId;
  const canonical = resolveProjectId(db, resourceId);
  const hadOwnership = Boolean(db.prepare(
    "SELECT 1 FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(resourceId));
  applyResourcePolicy(db, localNodeId, senderNodeId, input);
  if (input.body.operation === "upsert" && canonical && (canonical !== resourceId || !hadOwnership)) {
    throw new ResourceSharingError("Project identity requires adoption", 409);
  }
}

export async function applyProjectResourcePolicy(
  localNodeId: string, senderNodeId: string, input: SignedResourcePolicy,
): Promise<void> {
  const db = await projectDatabase();
  db.exec("SAVEPOINT project_policy_receive");
  try {
    applyProjectResourcePolicyInDatabase(db, localNodeId, senderNodeId, input);
    db.exec("RELEASE project_policy_receive");
  } catch (error) {
    db.exec("ROLLBACK TO project_policy_receive; RELEASE project_policy_receive");
    throw error;
  }
}

function replicaWorkspace(db: DatabaseSync, owner: string): string {
  ensureProjectMetadataSchema(db);
  const workspaceId = `shared-${createHash("sha256").update(owner).digest("hex").slice(0, 24)}`;
  const registry = db.prepare("SELECT owner_node_id FROM cluster_v2_project_workspaces WHERE workspace_id=?")
    .get(workspaceId) as { owner_node_id: string } | undefined;
  if (registry && registry.owner_node_id !== owner) throw new ResourceSharingError("Shared workspace owner conflict", 409);
  const workspace = db.prepare("SELECT id FROM workspaces WHERE id=?").get(workspaceId);
  if (workspace && !registry) throw new ResourceSharingError("Shared workspace identity conflict", 409);
  if (!workspace) {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO workspaces(id,label,created_at,updated_at) VALUES(?,?,?,?)")
      .run(workspaceId, "Shared projects", now, now);
    if (!registry) db.prepare("INSERT INTO cluster_v2_project_workspaces(workspace_id,owner_node_id) VALUES(?,?)")
      .run(workspaceId, owner);
  }
  return workspaceId;
}

function isActiveTwin(db:DatabaseSync,nodeId:string):boolean{
  return tableExists(db,'cluster_v2_twin_relationships')&&Boolean(db.prepare("SELECT 1 FROM cluster_v2_twin_relationships WHERE peer_node_id=? AND status='active'").get(nodeId));
}

/** A twin's workspaces are this node's own, so fold any per-owner copy a cluster share made back into them. */
function mergeTwinWorkspaceCopies(db:DatabaseSync,owner:string):void{
  const copies=db.prepare('SELECT source_workspace_id,workspace_id FROM cluster_v2_shared_workspaces WHERE owner_node_id=? AND workspace_id<>source_workspace_id').all(owner) as Array<{source_workspace_id:string;workspace_id:string}>;
  for(const copy of copies){
    const now=new Date().toISOString();
    db.prepare('INSERT INTO workspaces(id,label,created_at,updated_at) SELECT ?,label,?,? FROM workspaces WHERE id=? ON CONFLICT(id) DO NOTHING').run(copy.source_workspace_id,now,now,copy.workspace_id);
    db.prepare('UPDATE projects SET workspace_id=? WHERE workspace_id=?').run(copy.source_workspace_id,copy.workspace_id);
    db.prepare("UPDATE OR IGNORE secret_assignments SET scope_id=? WHERE scope_type='workspace' AND scope_id=?").run(copy.source_workspace_id,copy.workspace_id);
    db.prepare("DELETE FROM secret_assignments WHERE scope_type='workspace' AND scope_id=?").run(copy.workspace_id);
    db.prepare('UPDATE cluster_v2_shared_workspaces SET workspace_id=? WHERE owner_node_id=? AND source_workspace_id=?').run(copy.source_workspace_id,owner,copy.source_workspace_id);
    db.prepare('DELETE FROM workspaces WHERE id=?').run(copy.workspace_id);
  }
}

function mergeAllTwinWorkspaceCopies(db:DatabaseSync):void{
  if(!tableExists(db,'cluster_v2_shared_workspaces'))return;
  const owners=db.prepare('SELECT DISTINCT owner_node_id FROM cluster_v2_shared_workspaces WHERE workspace_id<>source_workspace_id').all() as Array<{owner_node_id:string}>;
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const {owner_node_id} of owners)if(isActiveTwin(db,owner_node_id))mergeTwinWorkspaceCopies(db,owner_node_id);
    db.exec('COMMIT');
  }catch(error){
    db.exec('ROLLBACK');
    throw error;
  }
}

function incomingWorkspace(db:DatabaseSync,envelope:ProjectMetadataEnvelope):string{
  const workspace=envelope.metadata.workspace,body=envelope.statement.body;
  if(!workspace)return replicaWorkspace(db,body.ownerNodeId);
  // A cluster share from a twin reuses the twin's workspace id, like a twin share does.
  return mirrorSharedWorkspace(db,body.ownerNodeId,workspace,body.context.kind==='twin'||isActiveTwin(db,body.ownerNodeId));
}

function mirrorSharedWorkspace(db:DatabaseSync,ownerNodeId:string,workspace:{id:string;label:string},merged:boolean):string{
  const id=merged?workspace.id:`shared-${createHash('sha256').update(`${ownerNodeId}\0${workspace.id}`).digest('hex').slice(0,24)}`;
  if(reservedWorkspaceIds.has(id))throw new ResourceSharingError('Shared workspace ID is reserved',409);
  const mapping=db.prepare('SELECT workspace_id FROM cluster_v2_shared_workspaces WHERE owner_node_id=? AND source_workspace_id=?').get(ownerNodeId,workspace.id) as {workspace_id:string}|undefined;
  if(!merged&&db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id)&&mapping?.workspace_id!==id)throw new ResourceSharingError('Shared workspace identity conflict',409);
  const now=new Date().toISOString();
  db.prepare(`INSERT INTO workspaces(id,label,created_at,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO NOTHING`).run(id,workspace.label,now,now);
  db.prepare('INSERT OR REPLACE INTO cluster_v2_shared_workspaces VALUES(?,?,?)').run(ownerNodeId,workspace.id,id);
  return id;
}

/** A workspace another node shares with a cluster appears here even before it holds a project, so projects and conversations can be started in it. */
export async function mirrorOwnerWorkspace(ownerNodeId:string,workspace:{id:string;label:string}):Promise<string>{
  const db=await projectDatabase();
  ensureProjectMetadataSchema(db);
  return mirrorSharedWorkspace(db,ownerNodeId,workspace,isActiveTwin(db,ownerNodeId));
}

function saveIncomingProject(db: DatabaseSync, envelope: ProjectMetadataEnvelope, managedHome: string): void {
  const body = envelope.statement.body;
  saveReplicaProject(db, body.ownerNodeId, body.resourceId, envelope.metadata, incomingWorkspace(db, envelope), managedHome);
}

function saveReplicaProject(db: DatabaseSync, ownerNodeId: string, projectId: string, metadata: ProjectMetadataEnvelope["metadata"], workspaceId: string, managedHome: string): void {
  const row = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId) as ProjectRow | undefined;
  if(tableExists(db,'name_overrides'))db.prepare("UPDATE name_overrides SET name=?,updated_at=? WHERE scope='projects' AND key=? AND origin_node_id=? AND updated_at<=?")
    .run(metadata.name,metadata.updatedAt,projectId,ownerNodeId,metadata.updatedAt);
  if (row) {
    saveProject(db, { ...rowToProject(db, row), name: metadata.name, type: workspaceId,
      ...(metadata.syncFolderId ? { syncFolderId: metadata.syncFolderId } : {}),
      ...(metadata.color ? { color: metadata.color } : { color: undefined }),
      createdAt: metadata.createdAt, updatedAt: metadata.updatedAt });
    return;
  }
  const digest = createHash("sha256").update(`${ownerNodeId}\0${projectId}`).digest("hex");
  const replicaPath = path.join(managedHome, workspaceId, "projects", digest);
  if (db.prepare("SELECT 1 FROM projects WHERE path=? AND id<>?").get(replicaPath, projectId)) {
    throw new ResourceSharingError("Project path conflict", 409);
  }
  saveProject(db, { id: projectId, name: metadata.name, type: workspaceId,
    ...(metadata.color ? { color: metadata.color } : {}), path: replicaPath,
    ...(metadata.syncFolderId ? { syncFolderId: metadata.syncFolderId } : {}),
    createdAt: metadata.createdAt, updatedAt: metadata.updatedAt });
}

/* Projects a twin passes on (see receivesThroughTwin in cluster-sharing-policy.ts). The holder
   sends the whole list each time, so a project that left the list is withdrawn by its absence. */
export const relayedProjectSchema = z.object({
  id: z.string().min(1).max(300), ownerNodeId: z.string().uuid(), metadata: portableProjectMetadataSchema,
  // Where the project lies on the other machines that have it: conversations are found by the folder they ran in.
  locations: z.array(z.object({ nodeId: z.string().uuid(), path: z.string().min(1).max(4096) }).strict()).max(1000),
  // The owner is a twin of the sender. The receiver takes such a project only when the owner gave
  // it the project too: nothing is made for it, the two only learn that they hold the same project.
  ownerIsTwin: z.literal(true).optional(),
}).strict();
export type RelayedProject = z.infer<typeof relayedProjectSchema>;

/** What this node holds from another machine and passes on to `twinNodeId`: only what it has from
    the owner itself, what the twin cannot get from the owner, and what the admin here may see.

    A project owned by another twin of this node is named too, marked `ownerIsTwin`. With three
    machines that are all twins of each other, each knows only its own pairs: this node cannot tell
    that `twinNodeId` is the owner's twin as well, so the two never sent each other that project's
    conversations and files, and a conversation started on one could not be moved to the other.
    The twin answers for the ones the owner gave it, and both then treat the project as shared. */
export async function relayedProjectsFor(twinNodeId: string): Promise<RelayedProject[]> {
  const db = await projectDatabase();
  ensureResourceSharingSchema(db); ensureProjectMetadataSchema(db);
  const rows = db.prepare(`SELECT p.resource_id id,p.owner_node_id owner FROM cluster_v2_resource_policy p JOIN projects j ON j.id=p.resource_id
    WHERE p.kind='project' AND p.deleted=0 AND p.owner_node_id NOT IN (?,?) ORDER BY p.resource_id`).all(localNodeId, twinNodeId) as unknown as Array<{ id: string; owner: string }>;
  const admin = adminAccountId(db);
  const source = db.prepare("SELECT source_workspace_id id FROM cluster_v2_shared_workspaces WHERE owner_node_id=? AND workspace_id=?");
  const locations = db.prepare("SELECT node_id nodeId,path FROM project_locations WHERE project_id=? AND node_id NOT IN (?,?) ORDER BY node_id");
  return asOneLookup(db, () => rows.flatMap((row): RelayedProject[] => {
    try {
      if (!receivesProjectFromOwner(db, localNodeId, row.id) || receivesProjectFromOwner(db, twinNodeId, row.id)) return [];
      if (!projectMetadataVisible(db, localNodeId, row.id)) return [];
      // A twin's own projects reach its twins by twin sharing, not through this node: the twin is
      // only asked whether it has this one. A copy made for it gave it the same conversations under
      // two projects, and it refused its twin's conversation records from then on.
      if (isActiveTwin(db, row.owner)) {
        const { workspace: _workspace, ...named } = metadataForProject(db, row.id);
        return [{ id: row.id, ownerNodeId: row.owner, metadata: named, locations: [], ownerIsTwin: true }];
      }
      // With several people here a cluster's projects are its members', and twins are the admin's machines.
      if (admin && !isActiveTwin(db, row.owner) && !resourceClusterIds(db, localNodeId, "project", row.id).some((clusterId) => accountInCluster(db, admin, clusterId))) return [];
      const { workspace, ...metadata } = metadataForProject(db, row.id);
      // The owner's name for the workspace, so the twin files the project under the same one as this node.
      const original = workspace && source.get(row.owner, workspace.id) as { id: string } | undefined;
      return [{ id: row.id, ownerNodeId: row.owner, metadata: { ...metadata, ...(workspace && original ? { workspace: { id: original.id, label: workspace.label } } : {}) },
        locations: (locations.all(row.id, localNodeId, twinNodeId) as unknown as Array<{ nodeId: string; path: string }>).map(({ nodeId, path: location }) => ({ nodeId, path: location })) }];
    } catch { return []; }
  }));
}

/** Takes the projects twin `senderNodeId` passes on. Returns the ones now held here through it. */
export async function applyRelayedProjects(senderNodeId: string, input: unknown, managedHome: string): Promise<string[]> {
  const projects = z.array(relayedProjectSchema).max(10000).parse(input);
  const db = await projectDatabase();
  ensureResourceSharingSchema(db); ensureProjectMetadataSchema(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!isActiveTwin(db, senderNodeId)) throw new ResourceSharingError("Only an active twin passes projects on", 403);
    const accepted: string[] = [];
    for (const project of projects) {
      db.exec("SAVEPOINT relayed_project");
      try {
        if (takeRelayedProject(db, senderNodeId, project, managedHome)) accepted.push(project.id);
        db.exec("RELEASE relayed_project");
      } catch (error) {
        db.exec("ROLLBACK TO relayed_project; RELEASE relayed_project");
        console.warn(`Project ${project.id} passed on by twin ${senderNodeId} was not taken: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    setTwinRelays(db, senderNodeId, localNodeId, accepted);
    db.exec("COMMIT");
    return accepted;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function takeRelayedProject(db: DatabaseSync, senderNodeId: string, project: RelayedProject, managedHome: string): boolean {
  const owner = project.ownerNodeId;
  if (owner === localNodeId || owner === senderNodeId) return false;
  const canonical = resolveProjectId(db, project.id);
  if (canonical && canonical !== project.id) return false;
  const policy = db.prepare("SELECT owner_node_id,deleted FROM cluster_v2_resource_policy WHERE kind='project' AND resource_id=?").get(project.id) as { owner_node_id: string; deleted: number } | undefined;
  const installed = db.prepare("SELECT owner_node_id FROM sharing_resource_owners WHERE kind='project' AND resource_id=?").get(project.id) as { owner_node_id: string } | undefined;
  if ((policy && (policy.owner_node_id !== owner || policy.deleted)) || (installed && installed.owner_node_id !== owner)) return false;
  // The sender's twin owns it: taken only as a project this node has from that owner already.
  if (project.ownerIsTwin) return Boolean(canonical && policy && installed) && receivesProjectFromOwner(db, localNodeId, project.id);
  // A project of that id that was never registered for sharing is this node's own.
  if (canonical && !installed) return false;
  if (!installed) registerOwnedResource(db, { kind: "project", id: project.id, ownerNodeId: owner }, localNodeId);
  if (!policy) db.prepare("INSERT INTO cluster_v2_resource_policy(kind,resource_id,owner_node_id,generation,deleted) VALUES ('project',?,?,1,0)").run(project.id, owner);
  // What the owner itself sends this node stands; the twin's copy only fills in where there is none.
  if (receivesProjectFromOwner(db, localNodeId, project.id)) return true;
  const location = db.prepare("INSERT INTO project_locations (project_id,node_id,path) VALUES (?,?,?) ON CONFLICT(project_id,node_id) DO UPDATE SET path=excluded.path");
  const workspaceId = project.metadata.workspace
    ? mirrorSharedWorkspace(db, owner, project.metadata.workspace, isActiveTwin(db, owner))
    : replicaWorkspace(db, owner);
  saveReplicaProject(db, owner, project.id, project.metadata, workspaceId, managedHome);
  for (const known of project.locations) if (known.nodeId !== localNodeId && known.nodeId !== senderNodeId) location.run(project.id, known.nodeId, known.path);
  return true;
}

/** The projects this node has on record as passed on to `twinNodeId`. */
export async function relayedProjectIds(twinNodeId: string): Promise<string[]> {
  return listTwinRelays(await projectDatabase(), localNodeId, twinNodeId);
}
/** Records what `twinNodeId` took of the projects passed on to it. */
export async function recordRelayedProjects(twinNodeId: string, projectIds: readonly string[]): Promise<void> {
  setTwinRelays(await projectDatabase(), localNodeId, twinNodeId, projectIds);
}

export async function applyProjectMetadata(
  localNodeId: string, senderNodeId: string, input: unknown, managedHome: string,
): Promise<void> {
  const envelope = projectMetadataEnvelopeSchema.parse(input);
  const body = envelope.statement.body;
  if (body.kind !== "project" || body.operation !== "upsert") throw new ResourceSharingError("Invalid project metadata policy", 400);
  if (senderNodeId !== body.ownerNodeId || body.writerNodeId !== body.ownerNodeId) {
    throw new ResourceSharingError("Only original owner may send project metadata", 403);
  }
  const db = await projectDatabase();
  // Reserve the writer before reading: a WAL snapshot cannot be upgraded after another
  // connection commits, and busy_timeout cannot wait out SQLITE_BUSY_SNAPSHOT.
  db.exec("BEGIN IMMEDIATE");
  try {
    applyProjectResourcePolicyInDatabase(db, localNodeId, senderNodeId, envelope.statement);
    if (!hasCurrentResourcePolicyContext(db, localNodeId, envelope.statement)) {
      throw new ResourceSharingError("Unauthorized project metadata context", 403);
    }
    if (isActiveTwin(db, body.ownerNodeId)) mergeTwinWorkspaceCopies(db, body.ownerNodeId);
    const isNewer = validateProjectMetadataVersion(db, envelope);
    const nativeProject = db.prepare("SELECT 1 FROM projects WHERE id=?").get(body.resourceId);
    if (isNewer) saveIncomingProject(db, envelope, managedHome);
    else if (!nativeProject) {
      const metadata = storedProjectMetadata(db, body.ownerNodeId, body.resourceId);
      if (!metadata) throw new Error("Stored project metadata is missing");
      saveIncomingProject(db, { ...envelope, metadata }, managedHome);
    }
    recordProjectMetadataReceipt(db, envelope);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function projectAliasIds(projectId: string): Promise<string[]> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) return [];
  return (db.prepare("SELECT alias_id FROM project_aliases WHERE project_id = ? ORDER BY alias_id").all(canonicalId) as Array<{ alias_id: string }>).map((row) => row.alias_id);
}

export async function registerProjectAliases(projectId: string, aliasIds: string[]): Promise<void> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) throw new Error("Project not found");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const aliasId of [...new Set(aliasIds)].sort()) {
      if (aliasId !== canonicalId) saveProjectAlias(db, aliasId, canonicalId);
      // A replicated secret may already be attached to the remote id before this node knows
      // the project; once the alias lands, rekey the attachment to the local canonical id.
      if (aliasId !== canonicalId && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secret_assignments'").get()) {
        // Insert-then-delete: a plain UPDATE would hit the composite primary key when the
        // account already carries both the alias and the canonical attachment.
        db.prepare("INSERT OR IGNORE INTO secret_assignments (scope_type, scope_id, account_id) SELECT 'project', ?, account_id FROM secret_assignments WHERE scope_type = 'project' AND scope_id = ?").run(canonicalId, aliasId);
        db.prepare("DELETE FROM secret_assignments WHERE scope_type = 'project' AND scope_id = ?").run(aliasId);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function getProject(projectId: string): Promise<ProjectRecord | undefined> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) return undefined;
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(canonicalId) as ProjectRow | undefined;
  if (!row) return undefined;
  // Three kept answers in a row; as one lookup they share one reading of the write counters.
  return asOneLookup(db, () => {
    if (!projectMetadataVisible(db, localNodeId, row.id)) return undefined;
    if (!projectVisibleToActor(db, row.id)) return undefined;
    return rowToProject(db, row);
  });
}

export async function addProject(name: string, folderPath: string, options: AddProjectOptions = {}): Promise<ProjectRecord> {
  const resolvedPath = path.resolve(folderPath);
  await fs.mkdir(resolvedPath, { recursive: true });
  const info = await fs.stat(resolvedPath);
  if (!info.isDirectory()) throw new Error("Project path must be a directory");

  const db = await projectDatabase();
  const row = db.prepare("SELECT * FROM projects WHERE path = ?").get(resolvedPath) as ProjectRow | undefined;
  // A folder someone else registered is never handed back, nor named.
  if (row && !projectVisibleToActor(db, row.id)) throw new Error("That folder is already a project");
  if (row) {
    const duplicate = rowToProject(db, row);
    const requestedMacPath = options.macPath ? path.resolve(options.macPath) : undefined;
    if ((requestedMacPath && duplicate.macPath !== requestedMacPath) || (options.type && duplicate.type !== options.type)) {
      if (requestedMacPath) duplicate.macPath = requestedMacPath;
      if (options.type) duplicate.type = options.type;
      duplicate.updatedAt = new Date().toISOString();
      saveProject(db, duplicate);
    }
    return duplicate;
  }

  const now = new Date().toISOString();
  const projectName = name.trim() || path.basename(resolvedPath) || resolvedPath;
  const id = nanoid(10);
  const configuredRemotePath = options.macPath;
  const project: ProjectRecord = {
    id,
    name: projectName,
    type: options.type ?? "personal",
    path: resolvedPath,
    ...(options.color ? { color: options.color } : {}),
    ...(configuredRemotePath ? { macPath: path.resolve(configuredRemotePath) } : {}),
    ...(options.synced ? { syncFolderId: options.syncFolderId ?? generatedSyncFolderId({ id, name: projectName }) } : {}),
    createdAt: now,
    updatedAt: now,
  };
  saveNewLocalProject(db, project, options.teamScope);
  setResourceOwner("project", project.id, newResourceOwner(), db);
  return project;
}

export async function importProject(project: ProjectRecord, localPath?: string, sourceNodeId?: string): Promise<ProjectRecord> {
  const db = await projectDatabase();
  const resolvedLocalPath = localPath ? path.resolve(localPath) : null;
  const incomingId = resolveProjectId(db, project.id) ?? project.id;
  const existingRow = db.prepare(`
    SELECT * FROM projects
    WHERE id = ?
      OR (sync_folder_id IS NOT NULL AND sync_folder_id = ?)
      OR (? IS NOT NULL AND path = ?)
  `).get(incomingId, project.syncFolderId ?? null, resolvedLocalPath, resolvedLocalPath) as ProjectRow | undefined;
  if (existingRow) {
    const existing = rowToProject(db, existingRow);
    existing.name = project.name;
    existing.type = project.type ?? existing.type ?? "personal";
    // The colour belongs to the shared project, so the source node's choice wins here too.
    if (project.color) existing.color = project.color;
    else delete existing.color;
    if (!existing.macPath || existing.macPath === path.resolve(project.path)) {
      existing.macPath = path.resolve(project.macPath ?? project.path);
    }
    existing.syncFolderId = project.syncFolderId ?? existing.syncFolderId;
    existing.updatedAt = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      saveProject(db, existing);
      saveProjectLocations(db, { ...project, id: existing.id }, sourceNodeId);
      saveProjectAlias(db, project.id, existing.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return (await getProject(existing.id))!;
  }
  if (!localPath) throw new Error(`Project ${project.name} requires a local folder mapping`);
  if (db.prepare("SELECT 1 FROM project_aliases WHERE alias_id = ?").get(project.id)) throw new Error("Project ID is already an alias");

  const resolvedPath = path.resolve(localPath);
  await fs.mkdir(resolvedPath, { recursive: true });
  const info = await fs.stat(resolvedPath);
  if (!info.isDirectory()) throw new Error("Local project mapping must be a directory");
  const imported: ProjectRecord = {
    ...project,
    path: resolvedPath,
    macPath: path.resolve(project.macPath ?? project.path),
    updatedAt: new Date().toISOString(),
  };
  db.exec("BEGIN IMMEDIATE");
  try {
    saveProject(db, imported);
    saveProjectLocations(db, imported, sourceNodeId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return (await getProject(imported.id))!;
}

export async function renameProject(projectId: string, name: string): Promise<ProjectRecord> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Project not found");
  project.name = name.trim();
  project.updatedAt = new Date().toISOString();
  saveProject(await projectDatabase(), project);
  return project;
}

export async function updateProjectColor(projectId: string, color: string | null): Promise<ProjectRecord> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Project not found");
  if (color) project.color = color;
  else delete project.color;
  project.updatedAt = new Date().toISOString();
  saveProject(await projectDatabase(), project);
  return project;
}

export async function updateProjectWorkspaceAndPath(projectId: string, workspaceId: WorkspaceId, folderPath: string): Promise<ProjectRecord> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) throw new Error("Project not found");
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(canonicalId) as unknown as ProjectRow;
  const project = rowToProject(db, row);
  const nextPath = path.resolve(folderPath);
  const updatedAt = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE projects SET workspace_id = ?, path = ?, updated_at = ? WHERE id = ?").run(workspaceId, nextPath, updatedAt, canonicalId);
    db.prepare("UPDATE project_locations SET path = ? WHERE project_id = ? AND path = ?").run(nextPath, canonicalId, project.path);
    inheritWorkspaceSharing(db, localNodeId, canonicalId, workspaceId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return (await getProject(canonicalId))!;
}

/** The project's folder on this machine becomes `folderPath`; nothing on disk moves (used when a project's files already lie elsewhere). */
export async function updateProjectPath(projectId: string, folderPath: string): Promise<ProjectRecord> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) throw new Error("Project not found");
  const before = (db.prepare("SELECT path FROM projects WHERE id = ?").get(canonicalId) as { path: string }).path;
  const nextPath = path.resolve(folderPath);
  if (db.prepare("SELECT 1 FROM projects WHERE path = ? AND id <> ?").get(nextPath, canonicalId)) throw new ResourceSharingError("Project path conflict", 409);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE projects SET path = ? WHERE id = ?").run(nextPath, canonicalId);
    db.prepare("UPDATE project_locations SET path = ? WHERE project_id = ? AND path = ?").run(nextPath, canonicalId, before);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return (await getProject(canonicalId))!;
}

export async function updateProjectMacPath(projectId: string, macPath: string): Promise<ProjectRecord> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Project not found");
  project.macPath = path.resolve(macPath);
  project.updatedAt = new Date().toISOString();
  saveProject(await projectDatabase(), project);
  return project;
}

export async function updateProjectSyncFolderId(projectId: string, syncFolderId: string): Promise<ProjectRecord> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Project not found");
  project.syncFolderId = syncFolderId;
  project.updatedAt = new Date().toISOString();
  saveProject(await projectDatabase(), project);
  return project;
}

export async function removeProject(projectId: string): Promise<void> {
  const db = await projectDatabase();
  let ownedAccountIds: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const canonicalId = resolveProjectId(db, projectId);
    if (!canonicalId) { db.exec("COMMIT"); return; }
    const aliasIds = (db.prepare("SELECT alias_id FROM project_aliases WHERE project_id = ?").all(canonicalId) as Array<{ alias_id: string }>).map((row) => row.alias_id);
    const projectIds = [canonicalId, ...aliasIds];
    const placeholders = projectIds.map(() => "?").join(", ");
    // Rows the removed project board left behind go with their project.
    if (tableExists(db, "tasks")) db.prepare(`DELETE FROM tasks WHERE project_id IN (${placeholders})`).run(...projectIds);
    if (tableExists(db, "task_tombstones")) db.prepare(`DELETE FROM task_tombstones WHERE project_id IN (${placeholders})`).run(...projectIds);
    if (tableExists(db, "task_migrations")) db.prepare(`DELETE FROM task_migrations WHERE project_id IN (${placeholders})`).run(...projectIds);
    if (tableExists(db, "task_handoffs")) db.prepare(`DELETE FROM task_handoffs WHERE project_id IN (${placeholders})`).run(...projectIds);
    if (tableExists(db, "name_overrides")) db.prepare(`DELETE FROM name_overrides WHERE scope = 'projects' AND key IN (${placeholders})`).run(...projectIds);
    if (tableExists(db, "name_override_tombstones")) db.prepare(`DELETE FROM name_override_tombstones WHERE scope = 'projects' AND key IN (${placeholders})`).run(...projectIds);
    db.prepare(`DELETE FROM secret_assignments WHERE scope_type = 'project' AND scope_id IN (${placeholders})`).run(...projectIds);
    // Accounts the project owns go with it; their decrypted files are removed after the commit.
    ownedAccountIds = (db.prepare(`SELECT id FROM secret_accounts WHERE project_id IN (${placeholders})`).all(...projectIds) as Array<{ id: string }>).map((row) => row.id);
    db.prepare(`DELETE FROM secret_assignments WHERE account_id IN (SELECT id FROM secret_accounts WHERE project_id IN (${placeholders}))`).run(...projectIds);
    db.prepare(`DELETE FROM secret_accounts WHERE project_id IN (${placeholders})`).run(...projectIds);
    const policy = db.prepare("SELECT owner_node_id,generation,deleted FROM cluster_v2_resource_policy WHERE kind='project' AND resource_id=?")
      .get(canonicalId) as { owner_node_id: string; generation: number; deleted: number } | undefined;
    // A replica may remove its local row, but it cannot sign an owner-wide deletion.
    if (policy?.owner_node_id === localNodeId && !policy.deleted) {
      deleteSharedResource(db, localNodeId, "project", canonicalId, policy.generation);
    }
    db.prepare("DELETE FROM projects WHERE id = ?").run(canonicalId);
    forgetResourceOwner("project", canonicalId, db);
    if (tableExists(db, "cluster_v2_transcript_errors")) db.prepare("DELETE FROM cluster_v2_transcript_errors WHERE project_id=?").run(canonicalId);
    if (tableExists(db, "cluster_v2_transcript_progress")) db.prepare("DELETE FROM cluster_v2_transcript_progress WHERE project_id=?").run(canonicalId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  for (const id of ownedAccountIds) await fs.rm(path.join(resolveDataDirectory(), "secret-files", id), { recursive: true, force: true });
}

export const PROJECT_TOUCH_EVERY_MS = 60_000;
export async function touchProject(projectId: string): Promise<void> {
  const db = await projectDatabase();
  const canonicalId = resolveProjectId(db, projectId);
  if (!canonicalId) return;
  // The time only orders the project list. Every conversation list request used to write it
  // (25 a minute on the homeserver, 2026-11-27), and each write changed the project's shared
  // details, so they were signed and sent to every peer again and every kept lookup was dropped.
  // The project already first in the list stays first; another moves up at most once a minute.
  const row = db.prepare("SELECT updated_at updatedAt, (SELECT MAX(updated_at) FROM projects) newest FROM projects WHERE id = ?").get(canonicalId) as { updatedAt: string; newest: string } | undefined;
  if (!row || row.updatedAt === row.newest || Date.now() - Date.parse(row.updatedAt) < PROJECT_TOUCH_EVERY_MS) return;
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), canonicalId);
}

export function workspaceIdFromLabel(label: string): string {
  return trimEdgeChars(label.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-"), "-._");
}

export async function listWorkspaces(): Promise<WorkspaceRecord[]> {
  const db = await projectDatabase();
  const account = actingAccount();
  const rows = (db.prepare("SELECT id, label FROM workspaces ORDER BY created_at, id").all() as unknown as Array<{ id: string; label: string }>)
    .filter((row) => actorOwns("workspace", row.id, account, db));
  // A cluster copy of another node's workspace keeps its label, so it names that node to
  // tell it apart. A twin's workspace merges into this node's own under the same id.
  const sharedTable = db.prepare("SELECT 1 FROM sqlite_master WHERE name='cluster_v2_shared_workspaces'").get();
  const endpointTable = db.prepare("SELECT 1 FROM sqlite_master WHERE name='cluster_v2_peer_endpoints'").get();
  const owner = sharedTable ? db.prepare("SELECT owner_node_id FROM cluster_v2_shared_workspaces WHERE workspace_id=? AND workspace_id<>source_workspace_id LIMIT 1") : undefined;
  const name = endpointTable ? db.prepare("SELECT name FROM cluster_v2_peer_endpoints WHERE node_id=? LIMIT 1") : undefined;
  return rows.map((row) => {
    const nodeId = (owner?.get(row.id) as { owner_node_id: string } | undefined)?.owner_node_id;
    if (!nodeId) return { id: row.id, label: row.label };
    return { id: row.id, label: row.label, source: { nodeId, name: (name?.get(nodeId) as { name: string } | undefined)?.name ?? nodeId } };
  });
}

export async function saveWorkspace(input: { id?: string; label: string }): Promise<WorkspaceRecord> {
  const db = await projectDatabase();
  const label = input.label.trim();
  if (!label || label.length > 40) throw new WorkspaceError("Workspace name must be 1 to 40 characters");
  // Canonicalise first: an explicit id like "../tickets" must be reduced before the reserved check.
  const slug = workspaceIdFromLabel(input.id?.trim() || label).replace(/-{2,}/g, "-");
  if (!slug) throw new WorkspaceError("Workspace name must contain a letter or a number");
  if (reservedWorkspaceIds.has(slug)) throw new WorkspaceError(`"${slug}" is reserved by the managed workspace`);
  // A member's workspaces carry their name, so two people's "Personal" never collide.
  const account = actingAccount();
  const owner = newResourceOwner(account);
  const memberPrefix = account && account.role !== "admin" && owner ? `${account.username}--` : "";
  const id = input.id && input.id.startsWith(memberPrefix) && memberPrefix ? input.id : `${memberPrefix}${slug}`;
  const existing = db.prepare("SELECT 1 FROM workspaces WHERE id = ?").get(id);
  if (existing && !actorOwns("workspace", id, account, db)) throw new WorkspaceError("Choose another workspace name");
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO workspaces (id, label, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      updated_at = excluded.updated_at
  `).run(id, label, now, now);
  if (!existing) setResourceOwner("workspace", id, owner, db);
  return { id, label };
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  const db = await projectDatabase();
  ensureProjectMetadataSchema(db);
  if (!db.prepare("SELECT 1 FROM workspaces WHERE id = ?").get(workspaceId) || !actorOwns("workspace", workspaceId, actingAccount(), db)) throw new NotFoundError("Workspace not found");
  const used = db.prepare("SELECT COUNT(*) AS total FROM projects WHERE workspace_id = ?").get(workspaceId) as { total: number };
  if (used.total > 0) throw new WorkspaceError("Move or delete this workspace's projects before deleting it");
  if ((await listWorkspaces()).length <= 1) throw new WorkspaceError("Keep at least one workspace");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM secret_assignments WHERE scope_type = 'workspace' AND scope_id = ?").run(workspaceId);
    db.prepare("DELETE FROM cluster_v2_project_workspaces WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM cluster_v2_shared_workspaces WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
    forgetResourceOwner("workspace", workspaceId, db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
