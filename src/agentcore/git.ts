// Git is what an AgentCore automation is made of: the microVM gets a clone of the project's remote at the worktree's
// base commit, and anything that must outlive the run leaves by a push from there (docs/AGENTCORE-AUTOMATIONS-PLAN.md).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface AgentcoreGit { remote: string; base: string }

/** `git@github.com:owner/repo.git` and `ssh://git@github.com/owner/repo` become their https form: the microVM signs in with a token, not a key. */
export function httpsRemote(remote: string): string {
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(remote);
  if (scp) return `https://${scp[1]}/${scp[2]}`;
  const ssh = /^ssh:\/\/(?:[\w.-]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(remote);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return remote;
}

/** The project's `origin`, or the reason the project cannot run on AgentCore. */
export async function projectOrigin(projectPath: string): Promise<string> {
  const failure = "AgentCore automations need a git project with an origin remote";
  const { stdout } = await run("git", ["-C", projectPath, "remote", "get-url", "origin"], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).catch(() => ({ stdout: "" }));
  const remote = stdout.trim();
  if (!remote) throw new Error(failure);
  const https = httpsRemote(remote);
  if (!/^https:\/\//.test(https)) throw new Error(`${failure} that can be reached over https (found ${remote})`);
  return https;
}

/** Run in the microVM, in the worktree: the files already there become a clone at `base`, signed in by the run's GH_TOKEN. */
export const ATTACH_GIT_SCRIPT = `set -e
git init -q -b main
git remote add origin "$JB_GIT_REMOTE"
git config credential.helper '!gh auth git-credential'
git config user.name "Joint Bob"
git config user.email "joint-bob@localhost"
git fetch -q --depth 1 origin "$JB_GIT_BASE"
git reset -q "$JB_GIT_BASE"
`;

export const agentcoreGitInstruction = (git: AgentcoreGit): string =>
  `This run is in an AgentCore microVM that is deleted when it ends. The worktree is a git clone of ${git.remote} at ${git.base}, signed in to push with this project's GH_TOKEN. Anything that must outlive the run has to be pushed.`;
