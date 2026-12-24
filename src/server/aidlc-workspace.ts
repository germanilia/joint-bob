// A workspace's AI-DLC: an orchestrator project that holds the shared settings, specs and conversations, and the
// projects its conversations work across. Each of those gets a worktree of its own for each conversation, so a
// change is always committed to the repository of the folder it was made in.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AidlcWorkspaceProject } from "../aidlc/launch.js";
import { aidlcWorkspaceProjectIds, applyAidlcRepoPlan, readProjectAidlcConfig } from "../aidlc/repo-files.js";
import { recommendedAidlcConfig, type AidlcConfig } from "../aidlc/schema.js";
import { createProjectWorktree, deleteProjectWorktree, listProjectWorktrees, markWorktreeConversation, type ProjectWorktree } from "../project-worktrees.js";
import { genericSecretEnvironment } from "../secrets.js";
import { getProject, listProjects } from "../store.js";
import type { HarnessId, ProjectRecord } from "../types.js";
import { assertProjectEditable, projectView } from "./projects.js";
import { broadcastToProject } from "./realtime.js";

const exec = promisify(execFile);
/** A request about a workspace's AI-DLC that cannot be done; the message is for the person. */
export class AidlcWorkspaceError extends Error {}

const workspaceOf = (project: ProjectRecord): string => project.type ?? "personal";

export async function workspaceOrchestrator(workspaceId: string): Promise<ProjectRecord | undefined> {
  return (await listProjects()).find((project) => workspaceOf(project) === workspaceId && aidlcWorkspaceProjectIds(project.path).length > 0);
}

/** The projects the orchestrator lists that are still in its workspace. The list is a file in a repository, so no further. */
export async function workspaceMembers(orchestrator: ProjectRecord): Promise<ProjectRecord[]> {
  const listed = await Promise.all(aidlcWorkspaceProjectIds(orchestrator.path).map((id) => getProject(id)));
  return listed.filter((project): project is ProjectRecord => Boolean(project) && project!.id !== orchestrator.id && workspaceOf(project!) === workspaceOf(orchestrator));
}

/** Why a project cannot take part here; null when it can. */
export async function projectProblem(project: ProjectRecord): Promise<string | null> {
  if ((await projectView(project)).locallyOwned === false) return "It is on another machine";
  return existsSync(project.path) ? null : "Its folder is not on this machine";
}

/** The orchestrator writes no code, so it starts without any delivery automation. */
function orchestratorDefaults(): AidlcConfig {
  const config = recommendedAidlcConfig();
  return { ...config, modules: Object.fromEntries(Object.keys(config.modules).map((id) => [id, { enabled: false }])) as AidlcConfig["modules"] };
}

/** Writes which projects the orchestrator works across and commits it, creating the repository the first time. */
export async function writeWorkspaceProjects(folder: string, members: ProjectRecord[]): Promise<void> {
  const git = (...args: string[]) => exec("git", ["-C", folder, ...args], { timeout: 60_000 }).then(({ stdout }) => stdout.trim());
  if (!existsSync(path.join(folder, ".git"))) await git("init", "-q", "-b", "main");
  const { workspace: _previous, ...config } = await readProjectAidlcConfig(folder) ?? orchestratorDefaults();
  const workspace = members.length ? { projects: members.map(({ id, name }) => ({ id, name: name.slice(0, 80) })) } : undefined;
  await applyAidlcRepoPlan(folder, { ...config, ...(workspace ? { workspace } : {}) }, { commit: false });
  await git("add", "-A", "--", ".aidlc");
  if (!await git("diff", "--cached", "--name-only", "--", ".aidlc")) return;
  await git("-c", "user.name=Joint Bob", "-c", "user.email=joint-bob@localhost", "commit", "-q", "-m", "chore(aidlc): projects of the workspace", "--", ".aidlc");
}

/** The worktree a conversation was given in a project; `conversationIds` are the names it goes by. */
export async function conversationWorktreeIn(projectId: string, conversationIds: string[]): Promise<ProjectWorktree | undefined> {
  return (await listProjectWorktrees(projectId)).find((worktree) => worktree.createdBy && conversationIds.includes(worktree.createdBy.conversationId));
}

export interface WorkspaceConversation { engine: HarnessId; sessionId: string; title: string }

async function chosenMembers(orchestrator: ProjectRecord, projectIds: string[]): Promise<ProjectRecord[]> {
  const members = (await workspaceMembers(orchestrator)).filter((project) => projectIds.includes(project.id));
  if (members.length !== new Set(projectIds).size) throw new AidlcWorkspaceError("Choose projects of this workspace's AI-DLC");
  for (const project of members) {
    const problem = await projectProblem(project);
    if (problem) throw new AidlcWorkspaceError(`${project.name}: ${problem.toLowerCase()}. Leave it out, or start on the machine that has it`);
    await assertProjectEditable(project);
  }
  return members;
}

/** Gives the conversation a worktree in each chosen project. Either all of them get one, or none is left behind. */
export async function openWorkspaceConversation(orchestrator: ProjectRecord, projectIds: string[], { engine, sessionId, title }: WorkspaceConversation): Promise<AidlcWorkspaceProject[]> {
  const created: ProjectWorktree[] = [];
  const projects: AidlcWorkspaceProject[] = [];
  try {
    for (const project of await chosenMembers(orchestrator, projectIds)) {
      let worktree = await conversationWorktreeIn(project.id, [sessionId]);
      if (!worktree) {
        worktree = await createProjectWorktree(project, {
          name: `${title.replace(/\s+/g, " ").trim().slice(0, 55)} ${sessionId.slice(0, 8)}`,
          createdBy: { engine, conversationId: sessionId }, gitEnvironment: genericSecretEnvironment(project.id),
        });
        created.push(worktree);
      }
      await markWorktreeConversation(project.id, worktree.id, engine, sessionId);
      projects.push({ projectId: project.id, name: project.name, path: worktree.path, worktreeId: worktree.id, config: await readProjectAidlcConfig(project.path) });
      broadcastToProject(project.id, { type: "worktreesChanged" });
    }
  } catch (error) {
    for (const worktree of created) await deleteProjectWorktree(worktree.projectId, worktree.id).catch((failure) => console.warn("A worktree of an unstarted conversation was left", failure));
    throw error;
  }
  return projects;
}
