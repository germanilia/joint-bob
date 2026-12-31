// Which AI-DLC version a folder uses. AWS keeps the process files in the folder, and its own session hook rewrites them
// to the machine's version unless the folder is pinned. So a new conversation brings its folder to the newest version,
// and an existing one holds it, with a pin, until the person says to upgrade. The version belongs to the folder:
// conversations sharing a folder share it, and a worktree keeps its own.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AIDLC_SESSION_HEADER } from "../aidlc/launch.js";
import { startAidlcProgress } from "../aidlc/progress.js";
import { hasProjectAidlcConfig } from "../aidlc/repo-files.js";
import { listConversationSegments } from "../conversation-records.js";
import type { HarnessOpenOptions, HarnessRuntime } from "../harnesses/runtime.js";
import { isInternalSession } from "../internal-sessions.js";
import { save, settingsDatabase, value } from "../settings-store.js";
import type { HarnessId } from "../types.js";
import { change, installedVersion, latestFramework, projectFiles } from "./aidlc-framework.js";

/** AWS's name for each agent it ships files for. It has none for Pi or Antigravity. */
const AGENTS: Partial<Record<HarnessId, string>> = { claude: "claude", codex: "codex", kiro: "kiro-v2" };
const PIN_FILE = ".aidlc-version";

/** A pin Joint Bob made. `kept` is the newer version the person answered "keep" to; `excluded` that git was told to ignore the pin. */
interface Hold { version: string; kept: string | null; excluded: boolean }

export interface VersionNotice {
  offer: { from: string; to: string } | null;
  /** Why the folder could not be brought to the version it should have. */
  problem: string | null;
}

const problems = new Map<string, string>();
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
const holdKey = (folder: string) => `aidlc.hold.${folder}`;

const configure = (folder: string, ...args: string[]) => change("config", ...args, "--project-dir", folder, "--yes");

async function pinnedVersion(folder: string): Promise<string | null> {
  const pin = path.join(folder, PIN_FILE);
  return existsSync(pin) ? (await readFile(pin, "utf8")).trim() : null;
}

/** Joint Bob's own pin, while it is still the one in the folder. */
async function ownHold(folder: string): Promise<Hold | null> {
  const stored = value(holdKey(folder));
  const hold = stored ? JSON.parse(stored) as Hold : null;
  return hold && await pinnedVersion(folder) === hold.version ? hold : null;
}

/** A pin someone else made, for everyone on the project. Joint Bob never moves it. */
const teamPin = async (folder: string) => Boolean(await pinnedVersion(folder)) && !await ownHold(folder);

async function behind(folder: string): Promise<{ from: string; to: string } | null> {
  const files = await projectFiles(folder);
  const to = files.length ? await installedVersion() : null;
  if (!to) return null;
  const from = files.map((file) => file.version).reduce((oldest, version) => newer(oldest, version) ? version : oldest);
  return newer(to, from) ? { from, to } : null;
}

/** The hold's pin is this machine's business, so git is told not to offer it for a commit. */
async function excludePin(folder: string, exclude: boolean): Promise<boolean> {
  const file = path.join(folder, ".git", "info", "exclude");
  if (!existsSync(file)) return false;
  const lines = (await readFile(file, "utf8")).split("\n");
  if (exclude && lines.includes(PIN_FILE)) return false;
  const next = exclude ? [...lines.filter(Boolean), PIN_FILE, ""] : lines.filter((line) => line !== PIN_FILE);
  await writeFile(file, next.join("\n"));
  return exclude;
}

async function hold(folder: string, version: string, kept: string | null): Promise<void> {
  const current = await ownHold(folder);
  if (!current) await configure(folder, "--pin", version);
  const excluded = current?.excluded ?? await excludePin(folder, true);
  save(settingsDatabase(), holdKey(folder), JSON.stringify({ version: current?.version ?? version, kept, excluded } satisfies Hold));
}

async function release(folder: string): Promise<void> {
  const current = await ownHold(folder);
  if (!current) return;
  await configure(folder, "--unpin");
  if (current.excluded) await excludePin(folder, false);
  save(settingsDatabase(), holdKey(folder), "");
}

/** Writes the machine's version of each agent's files into the folder. AWS refuses, changing nothing, where the person edited one. */
async function refresh(folder: string, agents: string[]): Promise<void> {
  for (const agent of agents) await configure(folder, "--harness", agent);
}

/** A new conversation: the newest AWS release on the machine, and its files in the folder. */
async function bringToLatest(folder: string, added: string | null): Promise<void> {
  // Without AWS's answer the folder still gets the machine's version, and the failure is shown.
  const failure = await latestFramework().then(() => null, (error: Error) => error);
  const to = await installedVersion();
  if (!to) throw failure;
  await release(folder);
  const stale = (await projectFiles(folder)).filter((file) => file.version !== to).map((file) => file.harness);
  await refresh(folder, [...stale, ...(added ? [added] : [])]);
  if (failure) throw failure;
}

async function prepareFolder(folder: string, engine: HarnessId, isNew: boolean, text: string): Promise<void> {
  if (!hasProjectAidlcConfig(folder)) return;
  const files = await projectFiles(folder);
  // AWS's files are added for a conversation started with AI-DLC, and for one that asks with the `/aidlc` command.
  const asked = /^\s*\/aidlc\b/.test(text) || (isNew && text.includes(AIDLC_SESSION_HEADER));
  const agent = asked ? AGENTS[engine] : undefined;
  const added = agent && !files.some((file) => file.harness === agent) ? agent : null;
  if (!added && !files.length) return;
  if (await teamPin(folder)) {
    if (added) await refresh(folder, [added]);
  } else if (isNew || !files.length) await bringToLatest(folder, added);
  else {
    if (!await ownHold(folder)) {
      const offer = await behind(folder);
      if (offer) await hold(folder, offer.from, null);
    }
    if (added) await refresh(folder, [added]);
  }
}

export async function versionNotice(folder: string): Promise<VersionNotice> {
  const none = { offer: null, problem: problems.get(folder) ?? null };
  if (!hasProjectAidlcConfig(folder) || await teamPin(folder)) return none;
  const offer = await behind(folder);
  return offer && (await ownHold(folder))?.kept !== offer.to ? { ...none, offer } : none;
}

/** The person's answer to the offer: move the folder to the machine's version, or keep it where it is. */
export async function answerOffer(folder: string, upgrade: boolean): Promise<void> {
  const offer = await behind(folder);
  if (!offer || await teamPin(folder)) return;
  problems.delete(folder);
  if (!upgrade) { await hold(folder, offer.from, offer.to); return; }
  await release(folder);
  try { await refresh(folder, (await projectFiles(folder)).map((file) => file.harness)); }
  catch (error) {
    // The files did not move, so the folder goes back on hold.
    await hold(folder, offer.from, null);
    throw error;
  }
}

async function isNewConversation(options: HarnessOpenOptions, messages: number): Promise<boolean> {
  // Joint Bob's own runs never move a folder to another version; a switch of agents is the same conversation.
  if (messages || isInternalSession(options.sessionId)) return false;
  return (await listConversationSegments(options.projectId, options.conversationId ?? options.sessionId)).length <= 1;
}

const followed = new WeakSet<HarnessRuntime>();

/** Puts the folder's AI-DLC version right before every turn: chat, automation or worktree. A failure is shown, not fatal. */
export function followAidlc(runtime: HarnessRuntime, engine: HarnessId): HarnessRuntime {
  if (followed.has(runtime) || typeof runtime.open !== "function") return runtime;
  followed.add(runtime);
  const open = runtime.open.bind(runtime);
  runtime.open = async (options) => {
    const session = await open(options);
    const prompt = session.prompt.bind(session);
    session.prompt = async (input) => {
      const messages = session.messages.length;
      return prompt({ ...input, beforeStart: async () => {
        await input.beforeStart?.();
        if (hasProjectAidlcConfig(options.cwd) && !isInternalSession(options.sessionId)) {
          const conversationId = options.conversationId ?? options.sessionId;
          startAidlcProgress(options.projectId, conversationId, options.cwd, input.text);
          (await import("./aidlc-progress.js")).publishAidlcProgress(options.projectId, conversationId);
        }
        try {
          await prepareFolder(options.cwd, engine, await isNewConversation(options, messages), input.text);
          problems.delete(options.cwd);
        } catch (error) {
          console.warn("AI-DLC could not be brought to the folder's version", error);
          problems.set(options.cwd, error instanceof Error ? error.message : String(error));
        }
      } });
    };
    return session;
  };
  return runtime;
}
