// Keeps AWS's own AI-DLC (awslabs/aidlc-workflows) up to date: the `aidlc` tool on this machine, which every project
// without a pin follows, and the version a pinned project stays on. It only uses that tool's public commands.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hasProjectAidlcConfig, readProjectAidlcConfig } from "../aidlc/repo-files.js";
import { listProjects } from "../store.js";
import type { ProjectRecord } from "../types.js";

const LATEST_RELEASE = "https://github.com/awslabs/aidlc-workflows/releases/latest/download";
const DAY_MS = 24 * 60 * 60_000;
/** Folders an agent's AI-DLC files are in. Each holds a stamp with the version that wrote them. */
const AGENT_FOLDERS = [".claude", ".codex", ".kiro", ".cursor", ".aidlc"];
/** AWS stamps these two with another name than its `--harness` option takes. */
const HARNESS_NAMES: Record<string, string> = { "kiro-ide": "kiro", kiro: "kiro-v2" };
/** A stable or preview version, as AWS writes them. */
export const FRAMEWORK_VERSION = /^\d+\.\d+\.\d+(?:-preview\.\d{8}\.\d+)?$/;

/** Something AWS's tool refused or could not do, in its own words. */
export class AidlcFrameworkError extends Error {}

interface ToolAnswer { code: number; message: string; data?: Record<string, unknown> }

export interface FrameworkStatus {
  /** Null: AWS's tool is not on this machine. */
  installed: string | null;
  latest: string | null;
  updateAvailable: boolean;
  /** The version the project is held on, from AWS's own `.aidlc-version`. */
  pinned: string | null;
  /** The version of the AI-DLC files each agent has in the project. */
  files: Array<{ harness: string; version: string }>;
  /** Why the newest version is not known. */
  problem: string | null;
  /** How the last change asked for here ended, in AWS's words. */
  outcome: { ok: boolean; message: string } | null;
}

export interface WaitingUpdate { version: string; projectId: string; projectName: string; failure: string | null }

let waiting: WaitingUpdate | null = null;
/** A newer AWS release that this machine has not got, for a project that follows AWS. Known from the daily check. */
export const waitingFrameworkUpdate = (): WaitingUpdate | null => waiting;

function answerOf(command: string, args: string[], cwd: string): Promise<ToolAnswer | null> {
  const PATH = [process.env.PATH, path.join(os.homedir(), ".local", "bin")].filter(Boolean).join(path.delimiter);
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env: { ...process.env, PATH }, timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") { resolve(null); return; }
      // It answers in JSON whether or not it succeeds, so the exit code adds nothing.
      const json = stdout.trim().split("\n").at(-1)!;
      if (json.startsWith("{")) resolve(JSON.parse(json) as ToolAnswer);
      else reject(new AidlcFrameworkError((stderr.trim() || error?.message || "AWS's aidlc tool gave no answer").slice(0, 500)));
    });
  });
}

const aidlc = (...args: string[]) => answerOf("aidlc", [...args, "--json"], os.homedir());

/** Runs a command that changes something and has to succeed. */
async function change(...args: string[]): Promise<ToolAnswer> {
  const answer = await aidlc(...args);
  if (!answer) throw new AidlcFrameworkError("AWS's AI-DLC is not installed on this machine yet. Install it first");
  if (answer.code !== 0) throw new AidlcFrameworkError(answer.message);
  return answer;
}

async function newestRelease(installed: string | null): Promise<{ latest: string | null; updateAvailable: boolean; problem: string | null }> {
  try {
    if (installed) {
      const { data, message } = (await aidlc("update", "--check"))!;
      const latest = typeof data?.latestVersion === "string" ? data.latestVersion : null;
      return { latest, updateAvailable: data?.state === "behind", problem: latest ? null : message };
    }
    const response = await fetch(`${LATEST_RELEASE}/version.json`, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return { latest: (await response.json() as { version: string }).version, updateAvailable: false, problem: null };
  } catch (error) {
    return { latest: null, updateAvailable: false, problem: `AWS's releases could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function installedVersion(): Promise<string | null> {
  const answer = await aidlc("version") as { binaryVersion?: string } | null;
  return answer?.binaryVersion ?? null;
}

async function projectFiles(projectPath: string): Promise<FrameworkStatus["files"]> {
  const stamps = AGENT_FOLDERS.map((folder) => path.join(projectPath, folder, "tools", "data", "aidlc-stamp.json")).filter(existsSync);
  return Promise.all(stamps.map(async (file) => {
    const { distribution, frameworkVersion } = JSON.parse(await readFile(file, "utf8")) as { distribution: string; frameworkVersion: string };
    return { harness: HARNESS_NAMES[distribution] ?? distribution, version: frameworkVersion };
  }));
}

export async function frameworkStatus(project: ProjectRecord): Promise<FrameworkStatus> {
  const pin = path.join(project.path, ".aidlc-version");
  const installed = await installedVersion();
  const [newest, files, pinned] = await Promise.all([newestRelease(installed), projectFiles(project.path), existsSync(pin) ? readFile(pin, "utf8") : null]);
  return { installed, ...newest, files, pinned: pinned?.trim() || null, outcome };
}

let working = false;
let outcome: FrameworkStatus["outcome"] = null;
export const frameworkWorking = (): boolean => working;

/** Two of these at once would work on the same files. */
async function alone(work: () => Promise<string>): Promise<string> {
  if (working) throw new AidlcFrameworkError("AI-DLC is being changed already. Wait until that is done");
  working = true;
  outcome = null;
  try {
    const message = await work();
    outcome = { ok: true, message };
    return message;
  } catch (error) {
    outcome = { ok: false, message: error instanceof Error ? error.message : String(error) };
    throw error;
  } finally { working = false; }
}

/** Installs AWS's tool, or moves it to AWS's newest release. Projects without a pin follow when they are opened next. */
export function updateFramework(): Promise<string> {
  return alone(async () => {
    if (await installedVersion()) {
      const { message } = await change("update");
      waiting = null;
      return message;
    }
    const response = await fetch(`${LATEST_RELEASE}/install.sh`, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new AidlcFrameworkError(`AWS's installer could not be downloaded: GitHub answered ${response.status}`);
    const folder = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aidlc-"));
    try {
      const script = path.join(folder, "install.sh");
      await writeFile(script, await response.text());
      const answer = (await answerOf("sh", [script, "--yes", "--json"], folder))!;
      if (answer.code !== 0) throw new AidlcFrameworkError(answer.message);
      return answer.message;
    } finally { await rm(folder, { recursive: true, force: true }); }
  });
}

/** Holds the project on one version, or lets it follow the machine again (null), and brings its files to that version. */
export function pinFramework(project: ProjectRecord, version: string | null): Promise<string> {
  return alone(async () => {
    const target = ["--project-dir", project.path, "--yes"];
    const answer = await aidlc("config", ...(version ? ["--pin", version] : ["--unpin"]), ...target);
    if (!answer) throw new AidlcFrameworkError("AWS's AI-DLC is not installed on this machine yet. Install it first");
    if (answer.code === 3) throw new AidlcFrameworkError(`AWS has no release ${version} that can be installed`);
    if (answer.code !== 0) throw new AidlcFrameworkError(answer.message);
    if (waiting?.projectId === project.id) waiting = null;
    for (const { harness } of await projectFiles(project.path)) {
      const refreshed = (await aidlc("config", "--harness", harness, ...target))!;
      if (refreshed.code !== 0) throw new AidlcFrameworkError(`The version was changed, but the ${harness} files were not brought to it: ${refreshed.message}`);
    }
    return version ? `This project stays on AI-DLC ${version}. Commit .aidlc-version and the changed AI-DLC files so everyone has it.` : "This project follows the machine's AI-DLC version again. Commit the removed .aidlc-version and the changed AI-DLC files.";
  });
}

/** Looks for a new AWS release for the projects that follow AWS. It installs one only when a project asks for that. */
export async function followFrameworkReleases(): Promise<void> {
  const following = (await listProjects()).filter((project) => hasProjectAidlcConfig(project.path) && !existsSync(path.join(project.path, ".aidlc-version")));
  const installed = following.length ? await installedVersion() : null;
  if (!installed) { waiting = null; return; }
  const { latest, updateAvailable, problem } = await newestRelease(installed);
  if (problem) { console.warn("AI-DLC release check failed:", problem); return; }
  if (!updateAvailable) { waiting = null; return; }
  waiting = { version: latest!, projectId: following[0].id, projectName: following[0].name, failure: null };
  const automatic = await Promise.all(following.map(async (project) => {
    // A config another machine wrote with a newer Joint Bob cannot be read here; it must not stop the others.
    try { return (await readProjectAidlcConfig(project.path))!.upstream.autoUpdate; }
    catch (error) { console.warn(`AI-DLC settings of ${project.name} could not be read`, error); return false; }
  }));
  if (!automatic.includes(true)) return;
  try { console.info(`AI-DLC: ${await updateFramework()}`); }
  catch (error) { waiting = { ...waiting, failure: error instanceof Error ? error.message : String(error) }; }
}

/** The first check runs well after startup, clear of the release health check. */
export function scheduleFrameworkReleaseChecks(): void {
  const check = () => void followFrameworkReleases().catch((error) => console.warn("AI-DLC release check failed", error));
  setTimeout(check, 10 * 60_000).unref();
  setInterval(check, DAY_MS).unref();
}
