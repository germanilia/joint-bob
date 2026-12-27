import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { getOrCreateClusterIdentity } from "../src/cluster-identity.js";
import { addSharingMember, createSharingCluster, setTrustedTwin } from "../src/cluster-sharing-policy.js";
import { registerLocalSharingResource, ResourceSharingError } from "../src/cluster-sharing.js";
import { clusterSharingView, ensureSelectedSharingSchema, updateClusterSelection } from "../src/selected-sharing.js";
import { receiveTwinSelection } from "../src/server/twin-selection.js";

const OWNER = "00000000-0000-4000-8000-000000000001";
const TWIN = "00000000-0000-4000-8000-000000000002";
const CLUSTER = "10000000-0000-4000-8000-000000000001";

function setupOwnerDb() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "twin-selection-"));
  const db = openNodeDatabase(path.join(dir, "node.db"));
  getOrCreateClusterIdentity(db, OWNER);
  ensureSelectedSharingSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cluster_node (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, role TEXT NOT NULL, home_node_id TEXT);
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, label TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, workspace_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assistant_team_projects (project_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL);`);
  db.prepare("INSERT INTO cluster_node (singleton, id) VALUES (1, ?)").run(OWNER);
  db.prepare("INSERT INTO users (username, password_hash, role, home_node_id) VALUES ('admin', 'hash', 'admin', NULL)").run();
  db.prepare("INSERT OR IGNORE INTO workspaces (id, label, created_at) VALUES ('personal', 'Personal', '2026-01-01')").run();
  createSharingCluster(db, { id: CLUSTER, name: "Shared" }, OWNER);
  addSharingMember(db, CLUSTER, OWNER, TWIN, 1);
  setTrustedTwin(db, OWNER, TWIN, true);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function addProject(db: ReturnType<typeof openNodeDatabase>, id: string, name: string, workspaceId = "personal") {
  db.prepare("INSERT INTO projects (id, name, path, workspace_id, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01')")
    .run(id, name, `/tmp/${id}`, workspaceId);
  registerLocalSharingResource(db, OWNER, { kind: "project", id });
}

test("clusterSharingView excludes projects whose resource policy is deleted", () => {
  const { db, cleanup } = setupOwnerDb();
  try {
    addProject(db, "live-proj", "Live");
    addProject(db, "deleted-proj", "Deleted");
    db.prepare("UPDATE cluster_v2_resource_policy SET deleted=1 WHERE kind='project' AND resource_id=?").run("deleted-proj");

    const view = clusterSharingView(db, OWNER, CLUSTER);
    assert.deepEqual(view.projects.map(project => project.id), ["live-proj"]);
  } finally {
    cleanup();
  }
});

test("cluster sharing excludes received workspace copies without changing their stored selections", () => {
  const { db, cleanup } = setupOwnerDb();
  try {
    db.exec(`INSERT INTO workspaces (id, label, created_at) VALUES ('shared-personal', 'Personal', '2026-01-01');`);
    const mapWorkspace = db.prepare("INSERT INTO cluster_v2_shared_workspaces VALUES (?, ?, ?)");
    mapWorkspace.run(TWIN, "personal", "personal");
    mapWorkspace.run("00000000-0000-4000-8000-000000000003", "personal", "shared-personal");
    db.prepare("INSERT INTO cluster_v2_share_selections (cluster_id, kind, resource_id) VALUES (?, 'workspace', 'shared-personal')").run(CLUSTER);

    const view = clusterSharingView(db, OWNER, CLUSTER);
    assert.deepEqual(view.workspaces.map(workspace => workspace.id), ["personal"]);
    assert.deepEqual(view.workspaceIds, []);
    assert.throws(() => updateClusterSelection(db, OWNER, CLUSTER, [], ["shared-personal"]), /Selection must contain local-owned projects and local workspaces/);
    updateClusterSelection(db, OWNER, CLUSTER, [], ["personal"]);
    assert.deepEqual(clusterSharingView(db, OWNER, CLUSTER).workspaceIds, ["personal"]);
    assert.ok(db.prepare("SELECT 1 FROM cluster_v2_share_selections WHERE cluster_id=? AND resource_id='shared-personal'").get(CLUSTER));
  } finally {
    cleanup();
  }
});

test("receiveTwinSelection ignores stale, deleted, or dedicated project IDs in projectScopeIds", () => {
  const { db, cleanup } = setupOwnerDb();
  try {
    addProject(db, "live-proj", "Live");
    addProject(db, "untouched-proj", "Untouched");
    addProject(db, "team-proj", "Assistant team");
    db.prepare("INSERT INTO assistant_team_projects (project_id, cluster_id) VALUES ('team-proj', ?)").run(CLUSTER);

    // Pre-share untouched-proj so we verify it is preserved when omitted from projectScopeIds.
    receiveTwinSelection(db, OWNER, TWIN, {
      clusterId: CLUSTER,
      projectIds: ["untouched-proj"],
      workspaceIds: [],
      projectScopeIds: ["untouched-proj"],
      workspaceScopeIds: ["personal"],
    });

    // Twin sends a stale deleted project ID and a dedicated team project ID in projectScopeIds.
    receiveTwinSelection(db, OWNER, TWIN, {
      clusterId: CLUSTER,
      projectIds: ["live-proj"],
      workspaceIds: [],
      projectScopeIds: ["live-proj", "deleted-on-owner", "team-proj"],
      workspaceScopeIds: ["personal"],
    });

    const view = clusterSharingView(db, OWNER, CLUSTER);
    assert.deepEqual(view.projectIds, ["live-proj", "untouched-proj"]);

    // A dedicated team project selected by the twin (which cannot know it is dedicated) is skipped.
    receiveTwinSelection(db, OWNER, TWIN, {
      clusterId: CLUSTER,
      projectIds: ["live-proj", "team-proj"],
      workspaceIds: [],
      projectScopeIds: ["live-proj", "team-proj"],
      workspaceScopeIds: ["personal"],
    });
    assert.deepEqual(clusterSharingView(db, OWNER, CLUSTER).projectIds, ["live-proj", "untouched-proj"]);

    // Selecting a project this node does not own still fails with 403.
    assert.throws(
      () => receiveTwinSelection(db, OWNER, TWIN, {
        clusterId: CLUSTER,
        projectIds: ["deleted-on-owner"],
        workspaceIds: [],
        projectScopeIds: ["live-proj", "deleted-on-owner"],
        workspaceScopeIds: ["personal"],
      }),
      (error: unknown) => error instanceof ResourceSharingError && error.statusCode === 403,
    );
  } finally {
    cleanup();
  }
});
