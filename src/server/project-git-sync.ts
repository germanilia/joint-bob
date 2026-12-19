import { existsSync } from "node:fs";
import path from "node:path";
import { runInRuntime } from "../account-runtime.js";
import { readActiveBackgroundTaskIdentities } from "../background-tasks.js";
import { getClusterNode } from "../cluster.js";
import { resolveDataDirectory } from "../data-directory.js";
import { fastForwardProjectGit } from "../git-catch-up.js";
import { projectLocks } from "../project-locks.js";
import { projectFolderConfined, runtimeForProject } from "../project-runtime.js";
import { genericSecretEnvironment } from "../secrets.js";
import { listProjects } from "../store.js";
import { terminalOpenIn } from "../terminal-session.js";
import { harnessSessionBusy, harnessSessions } from "./harness-sessions.js";

const SYNC_INTERVAL_MS = 5 * 60_000;

export function scheduleProjectGitSync(isReady: () => boolean): void {
  let running = false;
  function tick(): void {
    if (!isReady() || running) return;
    running = true;
    void syncProjects().catch(error => console.warn("Project Git sync failed", error)).finally(() => { running = false; });
  }
  setTimeout(tick, 60_000).unref();
  setInterval(tick, SYNC_INTERVAL_MS).unref();
}

async function syncProjects(): Promise<void> {
  const [local, locks, projects] = await Promise.all([getClusterNode(), projectLocks(), listProjects()]);
  const dataDirectory = resolveDataDirectory();
  for (const project of projects) {
    const folder = path.resolve(project.path);
    if (locks[project.id] && locks[project.id].nodeId !== local.id) continue;
    if (!existsSync(path.join(folder, ".git"))) continue;
    const idle = () => {
      if (terminalOpenIn(folder)) return false;
      for (const session of harnessSessions.values()) {
        const cwd = path.resolve(session.cwd);
        if ((cwd === folder || cwd.startsWith(folder + path.sep)) && harnessSessionBusy(session)) return false;
      }
      const identityPrefix = JSON.stringify([project.id]).slice(0, -1) + ",";
      return ![...readActiveBackgroundTaskIdentities(dataDirectory)].some(identity => identity.startsWith(identityPrefix));
    };
    try {
      if (!idle()) continue;
      const runtime = await runtimeForProject(project.id);
      if (!await projectFolderConfined(runtime, folder, project.id)) continue;
      await runInRuntime(runtime, () => fastForwardProjectGit(folder, genericSecretEnvironment(project.id), idle));
    } catch (error) {
      console.warn(`Project Git sync failed for ${project.id}`, error instanceof Error ? error.message.slice(0, 200) : "unknown error");
    }
  }
}
