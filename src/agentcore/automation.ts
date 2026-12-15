// What an automation needs to run on AgentCore, shared by schedules and webhooks.
import { genericSecretEnvironment } from "../secrets.js";
import { getProject } from "../store.js";
import { worktreeGitBase, type ProjectWorktree } from "../project-worktrees.js";
import { projectOrigin, type AgentcoreGit } from "./git.js";
import { attachGit, withAgentcoreRun, type RemoteRun } from "./runs.js";

/** The remote and base commit the microVM clones. Git is a prerequisite: a project without them cannot run on AgentCore. */
export async function agentcoreGitFor(projectId: string, worktree: ProjectWorktree): Promise<AgentcoreGit> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Automation project not found");
  const base = await worktreeGitBase(worktree);
  if (!base) throw new Error("AgentCore automations need a worktree made from the remote's main branch");
  return { remote: await projectOrigin(project.path), base };
}

/** Runs `work` (the turn) with the conversation's agent in a microVM that holds a git clone of the worktree. */
export function runOnAgentcore<T>(input: { projectId: string; sessionId: string; runId: string; worktree: ProjectWorktree; git: AgentcoreGit }, work: (remote: RemoteRun) => Promise<T>): Promise<T> {
  return withAgentcoreRun({ runId: input.runId, cwd: input.worktree.path }, async (remote) => {
    remote.bind(input.projectId, input.sessionId);
    try {
      await attachGit(remote, input.worktree.path, input.git, genericSecretEnvironment(input.projectId));
      return await work(remote);
    } finally { remote.unbind(input.projectId, input.sessionId); }
  });
}
