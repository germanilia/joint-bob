import path from "node:path";
import { z } from "zod";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { managedProjectRelocationPath } from "../managed-home.js";
import { projectNameOverrides } from "../names.js";
import { ProjectDirectoryImportError, relocateProjectDirectory } from "../project-directory-import.js";
import { getProjectLock, projectLocks } from "../project-locks.js";
import { getSettings } from "../settings.js";
import { listProjects, updateProjectWorkspaceAndPath } from "../store.js";
import { projectSyncStatuses, unavailableProjectStatus } from "../file-sync/facade.js";
import type { ProjectRecord, ProjectView } from "../types.js";
import { sessionWatcher } from "./chat.js";
import { harnessSessionBusy, harnessSessions } from "./harness-sessions.js";
import { projectUsage } from "../usage-ledger.js";
import { workspaceSharingSchema } from "../workspace-sharing.js";
import { aidlcWorkspaceProjectIds, hasProjectAidlcConfig } from "../aidlc/repo-files.js";
import { hasAssessment } from "../aidlc/assessment.js";

interface ProjectListOptions {
  includeSyncStatus?: boolean;
  /** Usage totals cost a ledger query per project; callers that only need the projects leave them out. */
  includeUsage?: boolean;
  /** When set, filter to projects shared with clusters this node belongs to. */
  filterForHomeNodeId?: string | null;
  /** Narrow sync status and usage queries to a single project. */
  projectId?: string;
}

/** Lists projects visible to the current user, optionally filtered for replicated users. */
export async function projectsWithSharedNames(includeSyncStatusOrOptions?: boolean | ProjectListOptions): Promise<ProjectView[]> {
  const options = typeof includeSyncStatusOrOptions === "boolean"
    ? { includeSyncStatus: includeSyncStatusOrOptions }
    : includeSyncStatusOrOptions ?? {};
  const { includeSyncStatus = true, includeUsage = true, filterForHomeNodeId, projectId } = options;
  const [listedProjects, overrides, locks, local] = await Promise.all([listProjects(), projectNameOverrides(), projectLocks(), getClusterNode()]);
  const projects = projectId ? listedProjects.filter((project) => project.id === projectId) : listedProjects;
  const statuses = includeSyncStatus ? await projectSyncStatuses(projects) : {};

  let visibleProjects = projects;
  if (filterForHomeNodeId) {
    const homeNodeClusters = await getHomeNodeClusters(filterForHomeNodeId);
    visibleProjects = projects.filter((project) => {
      if (!project.clusterIds || project.clusterIds.length === 0) return false;
      return project.clusterIds.some((clusterId) => homeNodeClusters.has(clusterId));
    });
  }

  const hidden = await hiddenFromOtherNodes();
  // A project's totals take each new model call's difference, but are read in full the first time,
  // every ten minutes while calls arrive, and after a change they cannot follow: tens of milliseconds
  // for a large project. All of them in a row held the server for over a second on a slow machine,
  // so other work gets a turn after each project that took time.
  const usage = new Map<string, ReturnType<typeof projectUsage>>();
  if (includeUsage) for (const project of visibleProjects) {
    const started = performance.now();
    usage.set(project.id, projectUsage(project.id));
    if (performance.now() - started > 5) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return visibleProjects.map((project) => {
    const lock = locks[project.id];
    return {
      ...project,
      ...(hidden.has(project.id) ? { hiddenFromOtherNodes: true } : {}),
      name: overrides[project.id] ?? project.name,
      syncStatus: statuses[project.id] ?? unavailableProjectStatus(project.syncFolderId ? "Loading sync status" : undefined),
      ...(includeUsage ? { usage: usage.get(project.id) } : {}),
      ...(lock ? { lock, lockedElsewhere: lock.nodeId !== local.id } : {}),
      aidlcEnabled: hasProjectAidlcConfig(project.path),
      aidlcAssessment: hasAssessment(project.path),
      aidlcWorkspace: aidlcWorkspaceProjectIds(project.path),
    };
  });
}

/** Projects their owner keeps off the nodes they visit (live-link.ts). */
async function hiddenFromOtherNodes(): Promise<Set<string>> {
  const db = await clusterV2Database();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_live_hidden'").get()) return new Set();
  return new Set((db.prepare("SELECT project_id FROM project_live_hidden").all() as unknown as Array<{ project_id: string }>).map((row) => row.project_id));
}

/** Gets the set of cluster IDs that a node is a member of. */
async function getHomeNodeClusters(nodeId: string): Promise<Set<string>> {
  const db = await clusterV2Database();
  const rows = db.prepare("SELECT cluster_id FROM sharing_memberships WHERE node_id = ?").all(nodeId) as unknown as Array<{ cluster_id: string }>;
  return new Set(rows.map((row) => row.cluster_id));
}

/** A project locked to a peer node must not be edited here. This prevents accidental parallel
    edits across nodes; any node may clear the lock, so it is not a security boundary. */
export class ProjectLockedError extends Error {}

export async function assertProjectEditable(project: ProjectRecord): Promise<void> {
  const lock = await getProjectLock(project.id);
  if (!lock) return;
  const local = await getClusterNode();
  if (lock.nodeId === local.id) return;
  throw new ProjectLockedError(`${project.name} is locked by ${lock.nodeName}. Unlock it to edit from this node.`);
}

export async function projectView(project: ProjectRecord): Promise<ProjectView> {
  const [view] = await projectsWithSharedNames({ projectId: project.id });
  return view!;
}

async function assertProjectRelocationIdle(project: ProjectRecord): Promise<void> {
  for (const session of harnessSessions.values()) {
    if (session.projectId === project.id && (session.clients.size || harnessSessionBusy(session))) {
      throw new ProjectDirectoryImportError("Close or finish this project's conversations before changing its type");
    }
  }
}

export async function relocateProjectWorkspace(project: ProjectRecord, nextWorkspaceId: string): Promise<ProjectRecord> {
  const destination = managedProjectRelocationPath(getSettings().projects.homePath, project.type ?? "personal", project.path, nextWorkspaceId);
  if (!destination || path.resolve(destination) === path.resolve(project.path)) return updateProjectWorkspaceAndPath(project.id, nextWorkspaceId, project.path);
  await assertProjectRelocationIdle(project);
  let moved = false;
  try {
    await relocateProjectDirectory(project.path, destination, project.macPath);
    moved = true;
    // File sync follows the project's path: its share is derived from the project record.
    const updated = await updateProjectWorkspaceAndPath(project.id, nextWorkspaceId, destination);
    sessionWatcher.ensureProject(updated);
    return updated;
  } catch (error) {
    if (!moved) throw error;
    const rollbackFailures: unknown[] = [];
    try { await relocateProjectDirectory(destination, project.path, project.macPath); }
    catch (rollbackError) { rollbackFailures.push(rollbackError); }
    if (rollbackFailures.length) throw new AggregateError([error, ...rollbackFailures], "Project relocation rollback failed");
    throw error;
  }
}

export const workspaceSchema = z.object({
  id: z.string().trim().max(40).optional(),
  label: z.string().trim().min(1).max(40),
  sharing: workspaceSharingSchema.optional(),
}).strict();
