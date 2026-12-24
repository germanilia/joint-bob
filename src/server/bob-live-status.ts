import type { AuthSession } from "../auth.js";
import { readBackgroundTasks } from "../background-tasks.js";
import { getClusterNode } from "../cluster.js";
import type { BoardCard } from "../control-center/board.js";
import type { BobLiveStatus } from "../control-center/bob-context.js";
import { listMoveNodes } from "../control-center/moves-runtime.js";
import { resolveDataDirectory } from "../data-directory.js";
import { getHarness } from "../harnesses.js";
import { peerAway } from "../peer-presence.js";
import { listPersonalAssistants } from "../personal-assistants.js";
import { listProjectWorktrees } from "../project-worktrees.js";
import { isHarnessId, type ProjectRecord } from "../types.js";
import { localBrowserStatus } from "./browser.js";
import { listAutomations } from "./control-center-automations.js";
import { loadSystemMessages } from "./control-center-system.js";
import { bobTeamHints } from "./team-follows.js";

const SOURCE_TIMEOUT_MS = 1_200;

async function bounded<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), SOURCE_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Collects live operational status across all Joint Bob subsystems visible to this signed-in account. */
export async function collectBobLiveStatus(
  session: AuthSession,
  projects: ProjectRecord[],
  cards: BoardCard[],
): Promise<BobLiveStatus> {
  const local = await getClusterNode();
  const identities = [...new Set(cards.slice(0, 30).map((card) => `${card.projectId}:${card.conversationId}`))];

  const [nodes, browsers, automations, worktrees, assistants, teams, alerts] = await Promise.all([
    bounded(async () => {
      const machines = await listMoveNodes();
      return machines.map((machine) => ({
        name: machine.name,
        local: machine.id === local.id,
        online: machine.id === local.id ? true : !peerAway(machine.id),
      }));
    }, [{ name: local.name, local: true, online: true }]),

    bounded(async () => {
      const status = await localBrowserStatus();
      return {
        nodeName: status.node.name,
        available: status.capability.available,
        runningCount: status.runningCount,
      };
    }, null),

    bounded(async () => {
      const listed = await listAutomations(session);
      return listed.rows.slice(0, 20).map((row) => ({
        name: row.name,
        kind: row.kind,
        enabled: row.enabled,
        state: row.last.state,
      }));
    }, []),

    bounded(async () => {
      const entries = await Promise.all(projects.slice(0, 15).map(async (project) => {
        const list = await listProjectWorktrees(project.id).catch(() => []);
        return list.map((wt) => ({
          projectName: project.name,
          name: wt.name,
          prNumber: wt.pullRequest?.number ?? null,
          prState: wt.pullRequest ? (wt.pullRequest.mergedCommit ? "merged" : "open") : null,
        }));
      }));
      return entries.flat().slice(0, 20);
    }, []),

    bounded(async () => {
      const list = await listPersonalAssistants(session.accountId);
      return list.slice(0, 15).map((item) => ({ name: item.name, purpose: item.instructions.replace(/\s+/g, " ").trim().slice(0, 80) }));
    }, []),

    bounded(() => bobTeamHints(session), []),

    bounded(async () => {
      const messages = await loadSystemMessages(session);
      return messages.slice(0, 10).map((item) => `${item.title}: ${item.short}`);
    }, []),
  ]);

  let tasks: BobLiveStatus["tasks"] = [];
  if (identities.length) {
    try {
      const stored = readBackgroundTasks(resolveDataDirectory(), identities, 20);
      tasks = stored.tasks
        .filter((task) => ["starting", "running", "stopping", "failed", "timed_out"].includes(task.status))
        .slice(0, 15)
        .map((task) => ({
          label: task.name,
          status: task.status,
          projectName: local.name,
        }));
    } catch {
      tasks = [];
    }
  }

  return { nodes, tasks, browsers, automations, worktrees, assistants, teams, alerts };
}

/** Reads a bounded snippet of recent messages from one accessible conversation for Bob to answer or summarize. */
export async function readConversationSnippet(
  project: ProjectRecord,
  conversation: { engine: string; path: string; title: string },
  limit = 10,
  charLimit = 3_600,
): Promise<string | null> {
  if (!conversation.path || !isHarnessId(conversation.engine)) return null;
  try {
    const messages = await getHarness(conversation.engine).sessions.loadMessages(project, conversation.path);
    if (!messages.length) return null;
    const recent = messages.slice(-limit);
    const lines = recent.map((entry) => {
      const role = entry.role === "user" ? "User" : entry.role === "assistant" ? "Assistant" : entry.role;
      const text = (entry.text ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
      return `${role}: ${text}`;
    });
    return `Recent messages in "${conversation.title}" (${project.name}, showing last ${recent.length} of ${messages.length}):\n${lines.join("\n")}`.slice(0, charLimit);
  } catch {
    return null;
  }
}
