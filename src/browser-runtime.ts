import { sameAssistantTopics } from "./assistant-resources.js";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium, type BrowserContext, type Page, type CDPSession, type Dialog, type FileChooser, type Locator, type LaunchOptions } from "playwright-core";
import { WebSocket } from "ws";
import { multiUserEnabled, runtimeCommand, runtimeEnvironment, serviceRuntime, type RuntimeAccount } from "./account-runtime.js";
import { resolveDataDirectory } from "./data-directory.js";
import { getClusterNode } from "./cluster.js";
import { BrowserStore, profileBusyMessage, type RecoveryState } from "./browser-store.js";
import { accountBrowserDirectory, prepareProfile, profileDirectory, profileLocation } from "./browser-profile-files.js";
import { adminAccountId } from "./ownership.js";
import { runtimeForAccount, runtimeForProject } from "./project-runtime.js";
import { fileURLToPath } from "node:url";
import { browserCommandSchema, browserDragSchema, browserStartSchema, type BrowserAccess, type BrowserActor, type BrowserCapability, type BrowserSessionRecord, type BrowserCommand, type BrowserLoginRequest, type BrowserProfile, type BrowserProfileGrant, type BrowserSessionView, type BrowserStart } from "./browser-types.js";
import { BrowserCommandQueue } from "./browser-command-queue.js";
import { viewerDrag, type ViewerPoint } from "./browser-viewer-drag.js";
import { startBrowserVirtualDisplay } from "./browser-virtual-display.js";
import { detectBrowserLogin, detectBrowserLoginStep } from "./browser-login-detection.js";
import { agentSignInCodesAllowed } from "./agent-sign-in-codes.js";
import { readBrowserLoginForm } from "./browser-login-form.js";
import { readLoginStep, submitLoginStep } from "./browser-login-step.js";
import type { LoginStepChooser } from "./browser-login-ai.js";
import { browserRetentionMs, profileCleanupAction, profileCleanupIntervalMs, type ProfileCleanupDecider, type ProfileCleanupRecord } from "./browser-profile-cleanup.js";
import { describeImage } from "./attachment-digest.js";
import { getSettings } from "./settings.js";

interface DetectionOptions {
  platform?: string;
  executable?: string;
  candidates?: string[];
}

export class BrowserUnavailableError extends Error {}

/** Detect installed browsers on this node; downloads happen only during installation. */
export async function browserCapability(options: DetectionOptions = {}): Promise<BrowserCapability> {
  const unavailable = (supported: boolean, reason: string): BrowserCapability => ({ supported, available: false, executable: null, reason });
  const override = options.executable ?? process.env.JOINT_BOB_BROWSER_EXECUTABLE;
  if (override && !path.isAbsolute(override)) return unavailable(true, "JOINT_BOB_BROWSER_EXECUTABLE must be an absolute executable path on this node.");
  const candidates = override ? [override] : options.candidates ?? await installedCandidates(options.platform ?? process.platform);
  for (const executable of candidates) {
    try {
      if (!(await stat(executable)).isFile()) continue;
      await access(executable, constants.X_OK);
      return { supported: true, available: true, executable, reason: null };
    } catch { /* Try other installed locations, never install. */ }
  }
  return unavailable(true, override
    ? `Browser executable unavailable on this node: ${override}. Install Chrome and set JOINT_BOB_BROWSER_EXECUTABLE to its absolute executable path.`
    : "Chrome is not installed on this node. Install Google Chrome or Playwright Chromium, or set JOINT_BOB_BROWSER_EXECUTABLE to an installed absolute executable path.");
}

async function installedCandidates(platform: string): Promise<string[]> {
  const candidates = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
  if (platform === "darwin") {
    for (const directory of ["/Applications", path.join(os.homedir(), "Applications")]) {
      candidates.unshift(path.join(directory, "Google Chrome.app/Contents/MacOS/Google Chrome"), path.join(directory, "Chromium.app/Contents/MacOS/Chromium"));
    }
  }
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "ms-playwright");
  for (const name of (await readdir(cache).catch(() => [] as string[])).sort().reverse()) {
    if (!/^chromium(?:_headless_shell)?-\d+$/.test(name)) continue;
    for (const binary of ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-linux/headless_shell", "chrome-headless-shell-linux64/headless_shell"]) candidates.push(path.join(cache, name, binary));
  }
  return [chromium.executablePath(), ...candidates];
}

// A live page emits a JPEG per repaint, and a phone on a slow link cannot
// drain them. Frames are disposable, unlike state messages: skip them well
// before the socket's 1 MiB allowance so latency stays low and the link is
// never saturated into failing.
const frameBacklogLimit = 192 * 1024;
export function shouldSendFrame(bufferedAmount: number): boolean {
  return bufferedAmount < frameBacklogLimit;
}

/** CDP can pair cached pre-resize JPEG pixels with the new viewport metadata. */
export function jpegMatchesViewport(data: string, width: number, height: number, tolerance = 0): boolean {
  const jpeg = Buffer.from(data, "base64");
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return false;
  for (let offset = 2; offset + 4 <= jpeg.length;) {
    if (jpeg[offset] !== 0xff) return false;
    const marker = jpeg[offset + 1], length = jpeg.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > jpeg.length) return false;
    if (marker === 0xc0 || marker === 0xc2) {
      return length >= 8 && Math.abs(jpeg.readUInt16BE(offset + 7) - width) <= tolerance && Math.abs(jpeg.readUInt16BE(offset + 5) - height) <= tolerance;
    }
    if (marker === 0xda || marker === 0xd9) return false;
    offset += 2 + length;
  }
  return false;
}

export function validateBrowserUploads(files: Array<{ name: string; data: string }>): Array<{ name: string; buffer: Buffer }> {
  let bytes = 0;
  const names = new Set<string>();
  return files.map(file => {
    if (!file.name || /[\\\x00-\x1f:]/.test(file.name) || file.name.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Upload name must be a safe relative file path");
    if (names.has(file.name)) throw new Error("Duplicate upload name");
    names.add(file.name);
    if (file.data.length % 4 || /[^A-Za-z0-9+/=]/.test(file.data)) throw new Error("Upload data must be valid base64");
    const buffer = Buffer.from(file.data, "base64");
    if (buffer.toString("base64") !== file.data) throw new Error("Upload data must be canonical base64");
    bytes += buffer.length;
    if (bytes > 20 * 1024 * 1024) throw new Error("Uploads exceed cumulative 20 MiB limit");
    return { name: file.name, buffer };
  });
}

interface LiveSession {
  id: string;
  projectId: string;
  conversationId: string;
  profileId: string;
  /** The account the browser runs as; the service itself without multi-user mode. */
  runtime: RuntimeAccount;
  restoring: boolean;
  context: BrowserContext;
  releaseDisplay?: () => Promise<void>;
  pages: Map<string, Page>;
  activePageId: string | null;
  human: string | null;
  chooser: { id: string; pageId: string; page: Page; chooser: FileChooser } | null;
  dialog: { id: string; pageId: string; page: Page; dialog: Dialog } | null;
  dialogSignal?: () => void;
  downloads: BrowserSessionView["downloads"];
  transfers: Set<Promise<void>>;
  viewers: Set<WebSocket>;
  errors: string[];
  queue: BrowserCommandQueue;
  cdp?: CDPSession;
  streamGeneration: number;
  lastActivityAt: number;
  /** The use last written to the store; written at most once a minute. */
  activitySavedAt: number;
  activeOperations: number;
  loginVerificationEpoch: number;
  cancelViewerDrag?: () => void;
  latestFrame?: BrowserFrame;
  credentialOrigins: string[];
  skipLoginPause: boolean;
  viewportOverrides: Set<Page>;
  loginDetection?: Promise<void>;
  stopped: boolean;
  stopSignal: AbortController;
  stopping?: Promise<void>;
}
const profileLeases = new Set<string>();
const removingProfiles = new Set<string>();
// Every page starts desktop-sized; a sign-in handoff on a phone may shrink one page
// so the site serves its mobile layout, and the override ends with the handoff.
type BrowserFrame = { type: "browserFrame"; pageId: string; width: number; height: number; data: string; frameId: number };
type ViewerFrames = { width: number; sent?: number; waiting: boolean };
const defaultViewport = { width: 1512, height: 945 };
export function browserLaunchArguments(platform = process.platform): string[] {
  // Docker and other virtual interfaces churn on Linux hosts. Chromium treats
  // each change as a broken request even when the active route did not change.
  return ["--window-size=1512,945", ...(platform === "linux" ? ["--disable-network-change-notifier"] : [])];
}
export function browserDisplay(accountIsolated: boolean, platform: string = process.platform, env = process.env, macDesktop = hasMacDesktop): { headless: boolean; args: string[]; virtual?: true } {
  const mode = env.JOINT_BOB_BROWSER_DISPLAY ?? "auto";
  if (mode === "virtual") {
    if (platform !== "linux" || accountIsolated) throw new Error("Virtual browser display requires a single-user Linux node.");
    return { headless: false, args: ["--ozone-platform=x11"], virtual: true };
  }
  if (mode !== "auto" && mode !== "headless") throw new Error("JOINT_BOB_BROWSER_DISPLAY must be auto, headless, or virtual.");
  if (mode === "headless" || accountIsolated) return { headless: true, args: [] };
  if (platform === "linux") {
    if (env.DISPLAY && /^:\d+(\.\d+)?$/.test(env.DISPLAY)) return { headless: false, args: ["--ozone-platform=x11"] };
    if (env.WAYLAND_DISPLAY && env.XDG_RUNTIME_DIR) return { headless: false, args: ["--ozone-platform=wayland"] };
  }
  return { headless: platform !== "darwin" || !macDesktop(), args: [] };
}

function hasMacDesktop(): boolean {
  return spawnSync("/bin/launchctl", ["managername"], { encoding: "utf8", timeout: 1000 }).stdout?.trim() === "Aqua";
}

const readOnly = new Set(["snapshot", "screenshot", "wait", "loginForm"]);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const defaultIdleTimeoutMs = 2 * 60 * 60 * 1000;

/** The account a profile's browser runs as: its home project's own, like that project's
    agents. A profile kept for a project this machine doesn't hold is the admin's. */
async function profileRuntime(projectId: string): Promise<RuntimeAccount> {
  if (!multiUserEnabled()) return serviceRuntime();
  try { return await runtimeForProject(projectId); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== "Project not found") throw error;
    return runtimeForAccount(adminAccountId() ?? "");
  }
}

/**
 * How Playwright starts the browser as a person's account: through a small script that runs
 * the account helper and carries Playwright's pipe (file descriptors 3 and 4, which sudo
 * drops) as standard input and output, where the command inside the account puts it back.
 */
export function accountLaunch(runtime: RuntimeAccount, executable: string): { executablePath: string; env: Record<string, string> } {
  const inside = runtimeCommand(runtime, runtime.home, "/bin/sh", ["-c", 'exec "$0" "$@" 3<&0 4>&1 1>&2 0</dev/null', executable]);
  const words = [inside.command, ...inside.args];
  const env = Object.fromEntries(Object.entries(runtimeEnvironment(runtime, process.env)).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.JOINT_BOB_BROWSER_LAUNCH_COUNT = String(words.length);
  words.forEach((word, index) => { env[`JOINT_BOB_BROWSER_LAUNCH_${index}`] = word; });
  return { executablePath: fileURLToPath(new URL("../scripts/multi-user/browser-as-account.sh", import.meta.url)), env };
}

/** What a listing reads once for all its sessions: profile labels, and which sessions have a login request or downloads at all. */
interface ListedSessions { labels: Map<string, string | undefined>; withLoginRequest: Set<string>; withDownloads: Set<string> }

/** Told when a browser starts waiting for a person to sign in. */
export type BrowserLoginListener = (session: { projectId: string; conversationId: string }, request: BrowserLoginRequest) => void;
const loginListeners = new Set<BrowserLoginListener>();
export function onBrowserLoginRequest(listener: BrowserLoginListener): void { loginListeners.add(listener); }

export class BrowserRuntime {
  private readonly store = new BrowserStore();
  private readonly sessions = new Map<string, LiveSession>();
  private readonly viewerActors = new WeakMap<WebSocket, BrowserActor>();
  private readonly viewerFrames = new WeakMap<WebSocket, ViewerFrames>();
  private frameId = 0;
  private readonly viewerRemote = new WeakMap<WebSocket, boolean>();
  private readonly requestedOrigins = new WeakMap<Page, string>();
  private readonly returnedLoginPages = new WeakSet<Page>();
  private readonly root = path.join(resolveDataDirectory(), "browser");
  private initialization?: Promise<void>;
  private readonly recoveries = new Map<string, Promise<void>>();
  private readonly cancelledRecoveries = new Set<string>();
  /** Sessions a restart is reopening, with when each was last used before it. */
  private readonly restoredUse = new Map<string, number>();
  private creates: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closing?: Promise<void>;
  private readonly idleTimeoutMs: number;
  private readonly idleTimer: NodeJS.Timeout;
  private profileCleanup?: Promise<void>;

  constructor(private readonly options: { capability?: () => Promise<BrowserCapability>; idleTimeoutMs?: number; chooseLoginStep?: LoginStepChooser; profileCleanupDecider?: () => Promise<ProfileCleanupDecider | null> } = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? defaultIdleTimeoutMs;
    if (!Number.isFinite(this.idleTimeoutMs) || this.idleTimeoutMs <= 0) throw new Error("Browser idle timeout must be positive");
    this.idleTimer = setInterval(() => {
      this.expireIdleSessions();
      void this.pruneUnusedSessions();
      if (this.initialization) this.runProfileCleanup();
    }, Math.min(this.idleTimeoutMs, 60_000));
    this.idleTimer.unref();
  }

  ready(): Promise<void> {
    if (!this.initialization) {
      this.initialization = this.restore();
      this.runProfileCleanup();
    }
    return this.initialization;
  }

  private async restore(): Promise<void> {
    const pruning = this.pruneUnusedSessions();
    const recoverable = this.store.list().filter(row => row.restoreOnRestart && row.profileId && !profileLeases.has(profileDirectory(row.profileId)));
    const cutoff = Date.now() - this.idleTimeoutMs;
    // Idle time counts from the last use, not from the last restart.
    const lastUsed = new Map(recoverable.map(row => [row.id, this.store.lastUsed(row.id)]));
    for (const row of recoverable.filter(row => lastUsed.get(row.id)! <= cutoff)) {
      this.store.finish(row.id, "interrupted", "Browser session became idle while the node was offline; reopen its saved profile explicitly.", false);
    }
    const pending = recoverable.filter(row => lastUsed.get(row.id)! > cutoff);
    this.store.interruptRunning([...profileLeases].map(directory => path.basename(directory)));
    for (const row of pending) {
      const job = (async () => {
        try {
          const profile = this.store.profile(row.profileId!);
          if (!profile.persistent) throw new Error("Legacy browser profile requires explicit start");
          // A restart never resurrects a session whose conversation lost its grant:
          // that would re-hold the profile's one-active-conversation lease and block
          // a conversation that is still allowed to use it.
          if (!this.store.profileUsable(profile.id, this.store.sessionAccess(row))) throw new Error("Browser profile grant was revoked for this conversation");
          if (!this.store.recoveryHuman(row.id) && !this.store.loginRequest(row.id)) {
            this.store.finish(row.id, "interrupted", "Browser stopped when the node restarted. Open its saved profile to continue.");
            return;
          }
          this.restoredUse.set(row.id, lastUsed.get(row.id)!);
          await this.launchSession(row, row.id, this.store.recovery(row.id));
        } catch (error) {
          // A revoked grant is permanent until re-granted: clear the restore intent so
          // the failed row does not keep holding the profile's live lease. Other
          // failures stay restore-pending, as before.
          const revoked = /grant was revoked/.test(message(error));
          if (!this.cancelledRecoveries.has(row.id)) this.store.finish(row.id, "interrupted", `Browser restore failed: ${message(error)}`, !revoked);
        }
      })().finally(() => { this.recoveries.delete(row.id); this.restoredUse.delete(row.id); });
      this.recoveries.set(row.id, job);
    }
    await Promise.all([pruning, ...this.recoveries.values()]);
  }

  /** Conversations with a team task under way: their browsers are not up for grabs. */
  private readonly runningTurns = new Set<string>();

  /** Runs a team member's task, then closes the browsers its conversation holds, so the next task can
      use those logins. One a person is watching, driving or asked to sign in to stays open. */
  async holdForTurn<T>(projectId: string, conversationId: string, turn: () => Promise<T>): Promise<T> {
    const key = `${projectId}\n${conversationId}`;
    this.runningTurns.add(key);
    try { return await turn(); }
    finally {
      this.runningTurns.delete(key);
      // The task's own outcome stands; a browser that would not close is left to the idle timeout.
      await this.releaseTurnBrowsers(projectId, conversationId)
        .catch(error => console.error("Failed to close the browser of a finished task", { projectId, conversationId, error: message(error) }));
    }
  }

  private async releaseTurnBrowsers(projectId: string, conversationId: string): Promise<void> {
    void this.ready();
    for (const row of this.store.list({ projectId, conversationId })) {
      if (!row.profileId || (row.state !== "running" && !row.restoreOnRestart)) continue;
      await this.recoveries.get(row.id);
      const live = this.sessions.get(row.id);
      const forPerson = this.store.loginRequest(row.id) !== null || (live ? live.human !== null || live.viewers.size > 0 : this.store.recoveryHuman(row.id) !== null);
      if (!forPerson) await this.closeProfileSessions(row.profileId);
    }
  }

  /** accessNodeId is the machine the caller authenticated as; it defaults to the conversation's app node. */
  async create(input: BrowserStart, credentialOrigins: string[] = [], options: { accessNodeId?: string } = {}): Promise<BrowserSessionView> {
    const start = browserStartSchema.parse(input);
    const deadline = Date.now() + 5 * 60_000;
    for (;;) {
      if (start.profileId) await this.takeTurnWithSiblingTopic(start, options.accessNodeId ?? start.appNodeId, deadline);
      const job = this.creates.then(() => { void this.ready(); return this.createSession(start, credentialOrigins, options); });
      this.creates = job.catch(() => {});
      try { return await job; }
      catch (error) {
        // Another topic of the same assistant took the login while this one waited: wait again.
        const holder = start.profileId ? this.store.profileHolder(start.profileId) : null;
        if (error instanceof Error && error.message === profileBusyMessage && holder && Date.now() < deadline
          && holder.projectId === start.projectId && sameAssistantTopics(start.projectId, holder.conversationId, start.conversationId)) continue;
        throw error;
      }
    }
  }

  /** Topics of one assistant share its browser logins one at a time. While another topic is
      using the profile — its task still running, a command running, a person watching or signing in, a restore in
      progress, or activity in the last minute — this start waits; once that browser is idle
      it is closed and this topic takes over. Only a topic granted the profile ever waits. */
  private async takeTurnWithSiblingTopic(start: BrowserStart, accessNodeId: string, deadline: number): Promise<void> {
    this.assertProfileGranted(start.profileId!, { nodeId: accessNodeId, projectId: start.projectId, conversationId: start.conversationId, workspaceId: start.workspaceId ?? null });
    for (;;) {
      const holder = this.store.profileHolder(start.profileId!);
      if (!holder || holder.projectId !== start.projectId || holder.conversationId === start.conversationId
        || !sameAssistantTopics(start.projectId, holder.conversationId, start.conversationId)) return;
      const live = this.sessions.get(holder.id);
      const busy = this.runningTurns.has(`${holder.projectId}\n${holder.conversationId}`)
        || this.recoveries.has(holder.id) || this.store.loginRequest(holder.id) !== null || (live && (live.restoring || live.human !== null || live.activeOperations > 0
        || live.viewers.size > 0 || live.lastActivityAt > Date.now() - 60_000));
      if (!busy) { await this.closeProfileSessions(start.profileId!); return; }
      if (Date.now() > deadline) throw new Error("Another topic of this assistant is using this browser login. Try again when it finishes.");
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  private async createSession(start: BrowserStart, credentialOrigins: string[], options: { accessNodeId?: string } = {}): Promise<BrowserSessionView> {
    if (this.closed) throw new Error("Browser runtime on this node is closed");
    const accessNodeId = options.accessNodeId ?? start.appNodeId;
    const access: BrowserAccess = { nodeId: accessNodeId, projectId: start.projectId, conversationId: start.conversationId, workspaceId: start.workspaceId ?? null };
    const associated = this.store.list(start);
    if (!start.profileId && !start.profileName) {
      const ids = [...new Set(associated.map(row => row.profileId).filter((id): id is string => Boolean(id)).filter(id => this.store.profileUsable(id, access)))];
      if (ids.length > 1) throw new Error("Multiple browser profiles associated; supply explicit profileId");
      start = { ...start, profileId: ids[0] };
    }
    if (start.profileId) {
      this.assertProfileGranted(start.profileId, access);
      const existing = associated.find(row => row.state === "running" && row.profileId === start.profileId);
      if (existing) {
        const live = this.sessions.get(existing.id);
        if (live) { live.credentialOrigins = credentialOrigins; live.skipLoginPause = start.skipLoginPause === true; live.loginVerificationEpoch++; this.checkpoint(live); }
        return this.view(existing.id);
      }
      const pending = associated.find(row => row.restoreOnRestart && row.profileId === start.profileId);
      if (pending) {
        if (this.recoveries.has(pending.id)) return this.view(pending.id);
        return this.launchSession(start, pending.id, this.store.recovery(pending.id), credentialOrigins);
      }
      try { this.store.assertProfileUnused(start.profileId); }
      catch { throw new Error(profileBusyMessage); }
    } else {
      const capability = await (this.options.capability ?? browserCapability)();
      if (!capability.supported || !capability.available || !capability.executable) throw new BrowserUnavailableError(capability.reason || "Browser unavailable on this node");
      const labels = new Set(this.store.profiles(start.projectId).map(profile => profile.label));
      let label = "Default";
      for (let n = 2; labels.has(label); n++) label = `Default ${n}`;
      const created = this.store.createProfile(start.projectId, start.profileName ?? label);
      // A new profile attaches to exactly the conversation that created it, wherever that
      // conversation runs; anything wider is an explicit share. A team's conversations are
      // one team's work, so a profile made in one is the team's: the next request signs in with it.
      const grant = this.store.isTeamProject(start.projectId)
        ? { scope: "project" as const, projectId: start.projectId }
        : { scope: "conversation" as const, projectId: start.projectId, conversationId: start.conversationId };
      this.store.grantProfileAccess(created.id, grant, accessNodeId);
      start = { ...start, profileId: created.id };
    }
    return this.launchSession(start, undefined, undefined, credentialOrigins, accessNodeId);
  }

  private async launchSession(start: BrowserStart, restoreId?: string, recovery?: RecoveryState, credentialOrigins: string[] = recovery?.credentialOrigins ?? [], accessNodeId?: string): Promise<BrowserSessionView> {
    const profile = this.store.profile(start.profileId!);
    const lease = profileDirectory(profile.id);
    if (removingProfiles.has(profile.id)) throw new Error("Browser profile is being deleted");
    if (profileLeases.has(lease)) throw new Error("Browser profile already in use");
    profileLeases.add(lease);
    let context: BrowserContext | undefined;
    let virtual: Awaited<ReturnType<typeof startBrowserVirtualDisplay>> | undefined;
    let session: LiveSession | undefined;
    let id = restoreId;
    try {
      // Reserve in SQLite before yielding to native launch or filesystem I/O.
      if (!id) id = this.store.create(start, accessNodeId).id;
      const capability = await (this.options.capability ?? browserCapability)();
      if (!capability.supported || !capability.available || !capability.executable) throw new BrowserUnavailableError(capability.reason || "Browser unavailable on this node");
      // With several people on the node the browser runs as the profile's own account, so
      // its logins live in that person's home and the port wall between people holds for it.
      const runtime = await profileRuntime(profile.projectId);
      const directory = await prepareProfile(profile.id, runtime);
      const display = browserDisplay(runtime.name !== null);
      const launch: LaunchOptions & { downloadsPath?: string } = runtime.name ? { ...accountLaunch(runtime, capability.executable), downloadsPath: await accountBrowserDirectory(runtime, "transfers") } : { executablePath: capability.executable };
      if (display.virtual) {
        virtual = await startBrowserVirtualDisplay();
        launch.env = virtual.env;
      }
      if (this.closed || (restoreId && this.cancelledRecoveries.has(restoreId))) throw new Error("Browser start cancelled");
      // server.ts owns TERM/INT shutdown. A second Playwright close force-kills Chrome before cookies flush.
      context = await chromium.launchPersistentContext(directory, { ...launch, headless: display.headless, handleSIGTERM: false, handleSIGINT: false, args: [...browserLaunchArguments(), ...display.args], viewport: defaultViewport, acceptDownloads: true });
      if (this.closed || (restoreId && this.cancelledRecoveries.has(restoreId))) throw new Error("Browser start cancelled");
      if (!profile.persistent) {
        // Legacy snapshot import reads the profile's own home project: the session
        // may legitimately run in another project the profile is granted to.
        try { await context.setStorageState(this.store.profileState(profile.id, profile.projectId) as Parameters<BrowserContext["setStorageState"]>[0]); }
        catch { throw new Error("Browser profile import failed"); }
        if (this.closed || (restoreId && this.cancelledRecoveries.has(restoreId))) throw new Error("Browser start cancelled");
        this.store.markPersistent(profile.id);
      }
      context.setDefaultTimeout(10000);
      context.setDefaultNavigationTimeout(20000);
      const row = this.store.get(id);
      this.store.resume(id);
      session = { id: row.id, projectId: row.projectId, conversationId: row.conversationId, profileId: profile.id, runtime, restoring: true, context, pages: new Map(), activePageId: null, human: recovery ? recovery.human : null, chooser: null, dialog: null, downloads: [], transfers: new Set(), viewers: new Set(), errors: [], queue: new BrowserCommandQueue(), streamGeneration: 0, lastActivityAt: this.restoredUse.get(row.id) ?? Date.now(), activitySavedAt: 0, activeOperations: 0, loginVerificationEpoch: 0, credentialOrigins, skipLoginPause: start.skipLoginPause === true, viewportOverrides: new Set(), stopped: false, stopSignal: new AbortController() };
      this.sessions.set(row.id, session);
      const live = session;
      if (virtual) live.releaseDisplay = virtual.release;
      context.on("page", page => this.addPage(live, page));
      context.on("close", () => { if (!live.stopped) void this.stop(live, "interrupted", "Browser context stopped unexpectedly. Explicitly restart the session.", true); });
      await Promise.race([
        this.openSessionPages(session, start.url, recovery),
        new Promise<void>(resolve => session!.stopSignal.signal.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      if (session.stopped) { await session.stopping; return this.view(row.id); }
      session.restoring = false;
      // Reopened by a restart: still idle since its last use, unless someone used it while it reopened.
      if (this.restoredUse.has(row.id)) this.saveUse(session);
      else this.used(session);
      this.checkpoint(session);
      return this.view(row.id);
    } catch (error) {
      if (session) await this.stop(session, "interrupted", message(error), Boolean(restoreId));
      else {
        await context?.close().catch(() => {});
        await virtual?.release();
        if (id) this.store.finish(id, this.cancelledRecoveries.has(id) ? "closed" : "interrupted", message(error), Boolean(restoreId) && !this.cancelledRecoveries.has(id));
      }
      profileLeases.delete(lease);
      if (error instanceof BrowserUnavailableError) throw error;
      throw new Error(`Browser start failed on this node: ${message(error)}`);
    }
  }

  private async openSessionPages(session: LiveSession, url?: string, recovery?: RecoveryState): Promise<void> {
    // Keep a replacement tab alive before closing Chromium's startup tabs.
    // Never reuse or navigate startup action URLs.
    const startupPages = [...session.context.pages()];
    const urls = recovery ? recovery.origins : [url ?? "about:blank"];
    for (const target of urls.length ? urls : ["about:blank"]) {
      if (session.stopped) return;
      const page = await session.context.newPage();
      if (session.stopped) return;
      if (target !== "about:blank") await this.navigatePage(page, target);
    }
    if (session.stopped) return;
    for (const page of startupPages) {
      if (session.stopped) return;
      await page.close();
    }
    if (session.stopped) return;
    if (recovery) session.activePageId = [...session.pages.keys()][recovery.activeIndex] ?? null;
  }

  async list(identity?: { projectId?: string; engine?: string; conversationId?: string }): Promise<BrowserSessionView[]> {
    void this.ready();
    const nodeId = (await getClusterNode()).id;
    // Asked several times a minute by every open page, over every session this node ever ran (hundreds,
    // nearly all closed). Three lookups per session are answered once for the whole list instead; a
    // session that is running is still asked itself, as its page may have changed since.
    const listed: ListedSessions = { labels: new Map(), withLoginRequest: this.store.sessionsWithLoginRequest(), withDownloads: this.store.sessionsWithDownloads() };
    return Promise.all(this.store.list(identity).map(row => this.view(row.id, row, nodeId, listed)));
  }

  /** How many sessions run now, without describing each of them. */
  runningCount(): number {
    void this.ready();
    return this.store.list().filter(row => row.state === "running").length;
  }

  /** Whether this actor is the human currently controlling the live session. */
  controlledBy(id: string, actor: BrowserActor): boolean {
    return actor.kind === "human" && this.sessions.get(id)?.human === actor.id;
  }

  async get(id: string): Promise<BrowserSessionView> {
    void this.ready();
    return this.view(id);
  }

  private async view(id: string, row = this.store.get(id), nodeId?: string, listed?: ListedSessions): Promise<BrowserSessionView> {
    const live = this.sessions.get(id);
    let profileLabel: string | undefined;
    if (row.profileId && listed?.labels.has(row.profileId)) profileLabel = listed.labels.get(row.profileId);
    else if (row.profileId) { profileLabel = this.store.profileOrNull(row.profileId)?.label; listed?.labels.set(row.profileId, profileLabel); }
    if (live) this.scheduleLoginDetection(live);
    const tabs = live ? await Promise.all([...live.pages].map(async ([id, page]) => ({ id, url: page.url(), title: live.restoring ? page.url() : await page.title().catch(() => page.url()) }))) : [];
    return { ...row, nodeId: nodeId ?? (await getClusterNode()).id, profileLabel, tabs, loginRequest: listed && !live && !listed.withLoginRequest.has(id) ? null : this.store.loginRequest(id), activePageId: live?.activePageId ?? null, owner: (live ? live.human : row.restoreOnRestart && this.store.recoveryHuman(id)) ? "human" : "agent", fileChooser: Boolean(live?.chooser), fileChooserRequest: live?.chooser ? { id: live.chooser.id, pageId: live.chooser.pageId } : null, dialog: live?.dialog ? { id: live.dialog.id, pageId: live.dialog.pageId, type: live.dialog.dialog.type(), message: live.dialog.dialog.message(), defaultValue: live.dialog.dialog.defaultValue() } : null, downloads: listed && !live && !listed.withDownloads.has(id) ? [] : this.store.downloads(id) };
  }

  /** Conversation-grant gate shared by every start path. Grants are the only way a
      conversation may open a profile; humans widen them from the viewer's Access UI. */
  private assertProfileGranted(profileId: string, access: BrowserAccess): void {
    if (!this.store.profileUsable(profileId, access)) throw new Error("Browser profile is not granted to this conversation");
  }

  profileUsable(profileId: string, access: BrowserAccess): boolean { void this.ready(); return this.store.profileUsable(profileId, access); }
  sessionAccess(record: BrowserSessionRecord): BrowserAccess { return this.store.sessionAccess(record); }
  allProfiles(): BrowserProfile[] { void this.ready(); return this.store.allProfiles().map(profile => ({ ...profile, grants: this.store.profileGrants(profile.id) })); }
  profileHolder(profileId: string): BrowserSessionRecord | null { void this.ready(); return this.store.profileHolder(profileId); }
  renameProfile(profileId: string, label: string): BrowserProfile {
    void this.ready();
    if (removingProfiles.has(profileId)) throw new Error("Browser profile is being deleted");
    return this.store.renameProfile(profileId, label);
  }
  profile(profileId: string): BrowserProfile { void this.ready(); return this.store.profile(profileId); }
  profileOrNull(profileId: string | undefined): BrowserProfile | null { if (!profileId) return null; try { return this.profile(profileId); } catch { return null; } }
  usableProfiles(access: BrowserAccess): Promise<BrowserProfile[]> { void this.ready(); return Promise.resolve(this.store.usableProfiles(access)); }
  profileGrants(profileId: string) { void this.ready(); return this.store.profileGrants(profileId); }
  grantProfileAccess(profileId: string, grant: Omit<BrowserProfileGrant, "createdAt" | "originNodeId">, originNodeId?: string) {
    void this.ready();
    if (removingProfiles.has(profileId)) throw new Error("Browser profile is being deleted");
    return this.store.grantProfileAccess(profileId, grant, originNodeId);
  }
  /** Narrowing a share also ends the remote eyes: viewers attached through the cluster
      relay — tracked by their transport, never a caller-supplied id — reconnect and are
      authorized again against the remaining grants. */
  revokeProfileAccess(profileId: string, grant: Omit<BrowserProfileGrant, "createdAt" | "originNodeId">) {
    void this.ready();
    const grants = this.store.revokeProfileAccess(profileId, grant);
    for (const session of this.sessions.values()) {
      if (session.profileId !== profileId) continue;
      for (const ws of session.viewers) if (this.viewerRemote.get(ws)) ws.close(1008, "Browser profile sharing changed; reconnect to continue viewing");
    }
    return grants;
  }

  /** Ends whichever conversation holds the profile, so another may open it. */
  async closeProfileSessions(profileId: string): Promise<number> {
    void this.ready();
    let closed = 0;
    for (const session of [...this.sessions.values()]) {
      if (session.profileId !== profileId || session.stopped) continue;
      await this.stop(session, "closed");
      closed++;
    }
    const holder = this.store.profileHolder(profileId);
    if (holder && !this.sessions.has(holder.id)) {
      this.cancelledRecoveries.add(holder.id);
      await this.recoveries.get(holder.id);
      this.store.setRestoreIntent(holder.id, false);
      this.store.finish(holder.id, "closed");
      closed++;
    }
    return closed;
  }
  dropConversationGrants(projectId: string, conversationId: string) { void this.ready(); return this.store.dropConversationGrants(projectId, conversationId); }

  profiles(projectId: string): Promise<BrowserProfile[]> { void this.ready(); return Promise.resolve(this.store.profiles(projectId)); }
  async deleteProfile(id: string, projectId: string): Promise<void> {
    void this.ready();
    const job = this.creates.then(() => this.removeProfile(id, projectId));
    this.creates = job.catch(() => {});
    return job;
  }

  private async removeProfile(id: string, projectId: string): Promise<void> {
    // Validate scope before touching the filesystem: the native login directory
    // must survive a delete request the store is about to refuse.
    this.store.assertProfileDeletable(id, projectId);
    const serviceRoot = path.resolve(resolveDataDirectory(), "browser", "profiles");
    const serviceProfile = path.resolve(profileDirectory(id));
    if (!serviceProfile.startsWith(`${serviceRoot}${path.sep}`)) throw new Error("Invalid browser profile ID");
    if (profileLeases.has(serviceProfile)) throw new Error("Browser profile in use");
    if (removingProfiles.has(id)) throw new Error("Browser profile is being deleted");
    removingProfiles.add(id);
    try {
      const runtime = await profileRuntime(this.store.profile(id).projectId);
      const locationRoot = runtime.name ? path.resolve(runtime.home, ".joint-bob-browser", "profiles") : serviceRoot;
      const location = path.resolve(await profileLocation(id, runtime));
      if (!location.startsWith(`${locationRoot}${path.sep}`)) throw new Error("Invalid browser profile path");
      await rm(location, { recursive: true, force: true });
      await rm(serviceProfile, { recursive: true, force: true });
      this.store.deleteProfile(id, projectId);
    } finally { removingProfiles.delete(id); }
  }

  // Drops a stopped session's record, downloads and staging directory. A live or
  // restore-pending session is refused so its native browser and automatic
  // restore are gone before the history disappears.
  async forget(id: string): Promise<void> {
    void this.ready();
    const job = this.creates.then(() => this.removeSessionHistory(id));
    this.creates = job.catch(() => {});
    return job;
  }

  private async removeSessionHistory(id: string): Promise<void> {
    if (this.sessions.has(id) || this.recoveries.has(id)) throw new Error("Close the browser before removing its session");
    const root = path.resolve(this.root);
    const sessionDir = path.resolve(root, id);
    if (!sessionDir.startsWith(`${root}${path.sep}`)) throw new Error("Invalid browser session ID");
    this.store.forget(id);
    await rm(sessionDir, { recursive: true, force: true });
  }

  async download(id: string, downloadId: string): Promise<{ path: string; name: string }> {
    void this.ready();
    this.store.get(id);
    const download = this.store.downloads(id).find(item => item.id === downloadId);
    if (!download?.ready) throw new Error(download?.error || "Browser download not found or not ready");
    const root = path.resolve(this.root);
    const file = path.resolve(root, id, "downloads", download.id);
    if (!file.startsWith(`${root}${path.sep}`)) throw new Error("Invalid browser download path");
    await access(file);
    return { path: file, name: download.name };
  }

  execute(id: string, input: BrowserCommand, actor: BrowserActor, remote = false): Promise<unknown> {
    // Admission stays synchronous, including while other profiles recover.
    void this.ready();
    let command: BrowserCommand;
    let session: LiveSession;
    try {
      command = browserCommandSchema.parse(input);
      if (actor.kind === "human" && (!actor.id || actor.id.length > 500)) throw new Error("Authenticated human actor ID must contain 1..500 characters");
      if (command.action === "close" && !this.sessions.has(id)) return this.endRecovery(id, actor);
      session = this.live(id);
      if (actor.kind === "agent") { session.credentialOrigins = actor.credentialOrigins ?? []; this.checkpoint(session); }
      if (actor.kind === "agent" && command.action !== "requestLogin" && this.store.loginRequest(session.id)) throw new Error("Browser login required; automation paused");
      if (command.action === "dialog" || command.action === "upload") {
        this.authorize(session, command, actor);
        if (command.action === "upload" && command.selector) {
          if (actor.kind === "human" || command.requestId) throw new Error("Use the pending file chooser, not an upload selector, for a request response");
        } else {
          const pending = command.action === "dialog" ? session.dialog : session.chooser;
          if (actor.kind === "human" && (!command.requestId || !command.expectedPageId)) throw new Error("Human response requires the displayed request and page target");
          // Legacy agent commands mean the request pending at admission, never a
          // replacement that appears while this command waits in the queue.
          if (pending || command.requestId || command.expectedPageId || command.action === "dialog") {
            command = { ...command, requestId: command.requestId ?? pending?.id, expectedPageId: command.expectedPageId ?? pending?.pageId };
            this.assertPending(session, command, pending);
          }
          // With no pending chooser or supplied identity, a legacy agent upload
          // may wait for the preceding queued click to open its first chooser.
        }
      }
      // Control and login handoff must remain usable even during an unbounded page promise.
      if (["takeControl", "resumeAgent", "requestLogin", "completeLogin", "dialog", "close"].includes(command.action)) {
        this.authorize(session, command, actor);
        if (command.action === "takeControl" && actor.kind === "human") { session.human = actor.id; session.loginVerificationEpoch++; }
        if (command.action === "takeControl" || command.action === "resumeAgent" || command.action === "close") session.cancelViewerDrag?.();
        return this.withActivity(session, () => this.run(session, command, actor)).finally(() => this.broadcastState(session));
      }
      if (session.restoring) throw new Error("Browser profile is still restoring; retry when ready");
    } catch (error) { return Promise.reject(error); }
    return session.queue.run("interactive", async () => {
      this.live(id);
      this.authorize(session, command, actor); // Recheck after queued work, not at enqueue time.
      if (command.action === "upload") {
        if (command.selector) command = { ...command, expectedPageId: command.expectedPageId ?? session.activePageId ?? undefined };
        else if (!command.requestId && !command.expectedPageId) command = { ...command, requestId: session.chooser?.id, expectedPageId: session.chooser?.pageId };
      }
      if (command.expectedPageId && !(command.action === "upload" && !command.selector) && session.activePageId !== command.expectedPageId) throw new Error("Browser tab changed; input from an old page was discarded");
      try {
        const operation = this.withActivity(session, () => this.run(session, command, actor));
        // Upload preparation cannot cause a blocking dialog. Keep its actual
        // result while immediate dialog responses and End remain available.
        if (command.action === "upload") return await operation;
        const dialog = new Promise<unknown>(resolve => { session.dialogSignal = () => resolve({ dialogPending: true }); });
        return await Promise.race([operation, dialog]);
      } finally { session.dialogSignal = undefined; this.broadcastState(session); }
    });
  }

  private async endRecovery(id: string, actor: BrowserActor): Promise<BrowserSessionView> {
    const row = this.store.get(id);
    const recovery = this.recoveries.get(id);
    if (row.state !== "interrupted" || !row.restoreOnRestart || !row.profileId || (profileLeases.has(profileDirectory(row.profileId)) && !recovery)) throw new Error("Browser session is not an inactive recovery");
    if (actor.kind === "human") {
      if (!actor.id) throw new Error("Authenticated human required to end browser recovery");
    } else if (this.store.recovery(id).human) throw new Error("Browser is under human control; agent input paused");
    this.cancelledRecoveries.add(id);
    // Hold the SQLite lease while a native launch or close is still in flight.
    if (recovery) this.store.resume(id);
    this.store.setRestoreIntent(id, false);
    await recovery;
    this.store.finish(id, "closed");
    return this.view(id);
  }

  private authorize(session: LiveSession, command: BrowserCommand, actor: BrowserActor): void {
    const pending = this.store.loginRequest(session.id);
    if (pending && actor.kind === "agent" && command.action !== "requestLogin") {
      throw new Error("Browser login required; automation paused");
    }
    // Grants gate the conversation's automation, not the human administrator: a
    // local human keeps full manual control of a paused browser and can close it.
    // Resuming the agent — or completing a login handoff, which also returns
    // automation ownership — is refused while the grant is gone, so control never
    // "returns" to an agent whose every command would then fail.
    if (session.profileId && !this.store.profileUsable(session.profileId, this.store.sessionAccess(this.store.get(session.id)))
      && (command.action === "resumeAgent" || command.action === "completeLogin" || (actor.kind === "agent" && command.action !== "close"))) {
      throw new Error("Browser profile grant was revoked for this conversation");
    }
    if (command.action === "viewerDrag" && (actor.kind !== "human" || session.human !== actor.id)) {
      throw new Error("Only the controlling human can drag in the browser viewer");
    }
    if (command.action === "readLoginStep" || command.action === "submitLoginStep") {
      if (actor.kind !== "human" || session.human !== actor.id) throw new Error("Only the controlling human can use the sign-in card");
      if (!pending || pending.id !== command.requestId || session.activePageId !== command.expectedPageId) throw new Error("Browser login request or page changed");
      if (session.profileId && !this.store.profileUsable(session.profileId, this.store.sessionAccess(this.store.get(session.id)))) throw new Error("Browser profile grant was revoked for this conversation");
      return;
    }
    if (command.action === "requestLogin") {
      if (actor.kind === "agent" && session.human) throw new Error("Browser is under human control; agent input paused");
      if (actor.kind === "human" && session.human !== actor.id) throw new Error("Take control before browser input");
      return;
    }
    if (command.action === "completeLogin") {
      if (actor.kind !== "human" || session.human !== actor.id) throw new Error("Only the controlling human can complete browser login");
      return;
    }
    if (command.action === "takeControl" || command.action === "resumeAgent") {
      if (actor.kind !== "human" || !actor.id) throw new Error("Only a human can change browser control");
      if (session.human && session.human !== actor.id && !(command.action === "takeControl" && command.force)) throw new Error("Browser control owned by another human; explicitly take over to recover control");
      if (command.action === "takeControl" && command.loginRequestId && pending?.id !== command.loginRequestId) throw new Error("Browser login request changed; reopen the current login prompt");
      if (command.action === "resumeAgent" && pending) throw new Error("Browser login required; automation paused");
      if (command.action === "resumeAgent" && !session.human) throw new Error("Take control before resuming the agent");
      return;
    }
    if (readOnly.has(command.action)) return;
    if (actor.kind === "agent" && session.human) throw new Error("Browser is under human control; agent input paused");
    if (actor.kind === "human" && session.human !== actor.id) throw new Error(session.human ? "Browser control owned by another human" : "Take control before browser input");
  }

  private live(id: string): LiveSession {
    const session = this.sessions.get(id);
    if (!session || session.stopped) throw new Error("Browser session is not running. Explicitly restart it.");
    return session;
  }

  private page(session: LiveSession): Page {
    const page = session.activePageId ? session.pages.get(session.activePageId) : undefined;
    if (!page) throw new Error("No active browser tab. Open a new tab.");
    return page;
  }

  private async navigatePage(page: Page, url: string): Promise<void> {
    if (url !== "about:blank") this.requestedOrigins.set(page, new URL(url).origin);
    await page.goto(url, { waitUntil: "domcontentloaded" });
  }

  private locator(page: Page, selector: string): Locator {
    if (selector.startsWith("label=")) return page.getByLabel(selector.slice(6), { exact: true });
    // Playwright also accepts CSS, text=, role=button[name=Submit], and chained selectors.
    return page.locator(selector);
  }

  private assertPending(session: LiveSession, command: Extract<BrowserCommand, { action: "dialog" | "upload" }>, pending: { id: string; pageId: string; page: Page } | null): void {
    this.live(session.id);
    if (!pending || pending.id !== command.requestId || pending.pageId !== command.expectedPageId || session.pages.get(pending.pageId) !== pending.page) throw new Error("Browser request changed; response to an old dialog or file chooser was discarded");
  }

  private async run(session: LiveSession, command: BrowserCommand, actor: BrowserActor): Promise<unknown> {
    switch (command.action) {
      case "takeControl": // Actor id is assigned by execute, never trusted from the wire command.
        return this.get(session.id);
      case "requestLogin": {
        const current = this.store.loginRequest(session.id);
        const requested = { expectedOrigin: command.expectedOrigin, readySelector: command.readySelector, loginSelector: command.loginSelector, label: command.label };
        if (current) {
          const { id: _id, ...existing } = current;
          if (JSON.stringify(existing) !== JSON.stringify(requested)) throw new Error("A different browser login request is already pending");
        } else this.askForLogin(session, { id: randomUUID(), ...requested });
        return this.get(session.id);
      }
      case "completeLogin": return this.completeLogin(session, command, actor);
      case "resumeAgent": session.loginVerificationEpoch++; session.human = null; await this.restoreViewports(session); return this.get(session.id);
      case "close": await this.stop(session, "closed"); return this.get(session.id);
      case "saveProfile": return this.store.renameProfile(session.profileId, command.label);
      case "newTab": { const page = await session.context.newPage(); if (command.url) await this.navigatePage(page, command.url); return this.get(session.id); }
      case "selectTab": {
        if (!session.pages.has(command.pageId)) throw new Error("Browser tab not found");
        session.activePageId = command.pageId; session.loginVerificationEpoch++; this.restartStream(session); return this.get(session.id);
      }
      case "closeTab": {
        const page = session.pages.get(command.pageId); if (!page) throw new Error("Browser tab not found");
        if (session.pages.size === 1) await this.stop(session, "closed");
        else await page.close();
        return this.get(session.id);
      }
      case "dialog": {
        const pending = session.dialog;
        this.assertPending(session, command, pending);
        // Consume before awaiting so a duplicate approval cannot race this one.
        session.dialog = null;
        if (command.accept) await pending!.dialog.accept(command.promptText); else await pending!.dialog.dismiss();
        return undefined;
      }
    }
    const page = this.page(session);
    switch (command.action) {
      case "navigate": await this.navigatePage(page, command.url); break;
      case "back": await page.goBack({ waitUntil: "domcontentloaded" }); break;
      case "forward": await page.goForward({ waitUntil: "domcontentloaded" }); break;
      case "reload": await page.reload({ waitUntil: "domcontentloaded" }); break;
      case "click": await page.mouse.click(command.x, command.y, { button: command.button, clickCount: command.clickCount }); break;
      case "viewerDrag": await this.dragFromViewer(session, page, command.points); break;
      case "key": await page.keyboard.press(command.key); break;
      case "text": await page.keyboard.insertText(command.text); break;
      case "scroll":
        if (command.pointerX !== undefined && command.pointerY !== undefined) await page.mouse.move(command.pointerX, command.pointerY);
        await page.mouse.wheel(command.x, command.y);
        break;
      case "setViewport":
        await page.setViewportSize({ width: command.width, height: command.height });
        session.viewportOverrides.add(page);
        // Capture dimensions belong to the stream; replace it when the page resizes.
        this.restartStream(session);
        break;
      case "clickElement": await this.locator(page, command.selector).click(); break;
      case "fill":
        if (command.expectedOrigin) {
          // Check in the same DOM turn that sets the value. Navigation during locator
          // resolution must not put a credential into a different origin's field.
          await this.locator(page, command.selector).evaluate((element, input) => {
            if (element.ownerDocument.location.origin !== input.origin) throw new Error("Browser origin changed; credential fill refused");
            if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || element.disabled || element.readOnly) throw new Error("Credential target must be an editable input or textarea");
            if (element.autocomplete.toLowerCase().split(/\s+/).includes("one-time-code")) throw new Error("One-time-code fields require human input");
            if (element.form && new URL(element.form.action, element.ownerDocument.URL).origin !== input.origin) throw new Error("Credential form action crosses origins");
            const setter = Object.getOwnPropertyDescriptor(element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")?.set;
            element.focus(); setter!.call(element, input.text);
            element.dispatchEvent(new Event("input", { bubbles: true }));
            element.dispatchEvent(new Event("change", { bubbles: true }));
          }, { origin: new URL(command.expectedOrigin).origin, text: command.text });
        } else await this.locator(page, command.selector).fill(command.text);
        break;
      case "select": await this.locator(page, command.selector).selectOption(command.values); break;
      case "check": await this.locator(page, command.selector).setChecked(command.checked); break;
      case "wait": await this.locator(page, command.selector).waitFor({ state: command.state }); break;
      case "evaluate": return page.evaluate(command.expression);
      case "loginForm": return { ...await readBrowserLoginForm(page), challenge: await detectBrowserLogin(page) === "challenge" };
      case "readLoginStep": return readLoginStep(page, command.requestId, this.options.chooseLoginStep);
      case "submitLoginStep": await submitLoginStep(page, command); return { submitted: true };
      case "snapshot": return { pageId: session.activePageId, url: page.url(), title: await page.title(), accessibility: (await page.locator("body").ariaSnapshot({ timeout: 5000 })).slice(0, 50000), errors: [...session.errors] };
      case "screenshot": {
        const data = (await page.screenshot({ timeout: 10000 })).toString("base64");
        // With attachment digest on, the agent gets the page in words and reads the PNG only when it must.
        const description = getSettings().digestAttachments ? await describeImage({ data, mimeType: "image/png" }) : undefined;
        return { pageId: session.activePageId, mimeType: "image/png", data, ...(description === undefined ? {} : { description }) };
      }
      case "upload": await this.upload(session, page, command, actor); break;
    }
    return this.get(session.id);
  }

  private async dragFromViewer(session: LiveSession, page: Page, points: Array<{ x: number; y: number }>): Promise<void> {
    const epoch = session.loginVerificationEpoch;
    const stillCurrent = () => !session.stopped && session.loginVerificationEpoch === epoch;
    const [start, ...moves] = points;
    await page.mouse.move(start.x, start.y);
    if (!stillCurrent()) return;
    await page.mouse.down();
    try {
      for (const { x, y } of moves) {
        if (!stillCurrent()) break;
        await page.mouse.move(x, y);
      }
    } finally { if (!page.isClosed()) await page.mouse.up(); }
  }

  private async completeLogin(session: LiveSession, command: Extract<BrowserCommand, { action: "completeLogin" }>, actor: BrowserActor): Promise<BrowserSessionView> {
    const request = this.store.loginRequest(session.id);
    if (!request || request.id !== command.requestId) throw new Error("Browser login request changed");
    if (request.automatic) {
      const fail = (next = "") => { throw new Error(`Login could not be verified; browser remains paused.${next ? ` ${next}` : ""}`); };
      const pageId = command.expectedPageId;
      if (!pageId || session.activePageId !== pageId) return fail();
      const page = this.page(session);
      const human = actor.kind === "human" ? actor.id : "";
      const epoch = session.loginVerificationEpoch;
      const url = page.url();
      const valid = () => this.sessions.get(session.id) === session && !session.stopped && session.loginVerificationEpoch === epoch && session.activePageId === pageId && session.pages.get(pageId) === page && page.url() === url && this.store.loginRequest(session.id)?.id === request.id && session.human === human;
      const location = new URL(url);
      // Salesforce Developer sign-in lands on the org's own Lightning hostname.
      const salesforceLanding = request.expectedOrigin === "https://developer.salesforce.com"
        && location.protocol === "https:" && !location.port && location.hostname.endsWith(".lightning.force.com");
      if (location.origin !== request.expectedOrigin && location.origin !== request.returnOrigin && !salesforceLanding) {
        return fail("Return to the sign-in website or the page it sent you back to, then choose Done.");
      }
      let observation: Awaited<ReturnType<typeof detectBrowserLogin>>;
      let ready: boolean;
      let documentReady: boolean;
      try {
        ready = await page.locator(request.readySelector).filter({ visible: true }).first().isVisible();
        if (!valid()) return fail();
        observation = await detectBrowserLogin(page);
        if (!valid()) return fail();
        documentReady = await page.evaluate(`document.readyState !== 'loading' && Boolean(document.body && document.body.innerText.trim())`);
      } catch { return fail(); }
      if (!valid()) return fail();
      if (observation === "challenge") return fail("Finish the website’s verification challenge, then choose Done.");
      if (observation === "credentials") return fail("Finish signing in to the website, then choose Done.");
      if (!ready || !documentReady) return fail("Wait for the website to finish loading and show the signed-in page, then choose Done.");
      this.store.recordHumanLogin(session.profileId);
    } else {
      // Returning control lets the agent inspect this page without reopening the same handoff.
      const page = session.activePageId && session.pages.get(session.activePageId);
      if (page) this.returnedLoginPages.add(page);
    }
    this.store.setLoginRequest(session.id, null);
    session.cancelViewerDrag?.();
    session.loginVerificationEpoch++;
    session.human = null;
    await this.restoreViewports(session);
    return this.get(session.id);
  }

  // The handoff is over: any page shrunk for a phone goes back to the desktop
  // size the agent's automation expects. A page closed mid-flow just drops out.
  private async restoreViewports(session: LiveSession): Promise<void> {
    const pages = [...session.viewportOverrides];
    session.viewportOverrides.clear();
    await Promise.all(pages.filter(page => !page.isClosed()).map(page => page.setViewportSize(defaultViewport).catch(() => {})));
    if (pages.length) this.restartStream(session);
  }

  private async stagingRoot(session: LiveSession): Promise<string> {
    return session.runtime.name ? accountBrowserDirectory(session.runtime, "staging", session.id) : path.join(this.root, session.id, "staging");
  }

  private async upload(session: LiveSession, page: Page, command: Extract<BrowserCommand, { action: "upload" }>, actor: BrowserActor): Promise<void> {
    const files = validateBrowserUploads(command.files);
    const chooser = command.selector ? null : session.chooser;
    if (!command.selector) this.assertPending(session, command, chooser);
    const target = command.selector ? await this.locator(page, command.selector).elementHandle() : chooser!.chooser.element();
    if (!target) throw new Error("No upload input found");
    const directory = await target.evaluate(element => (element as Element).hasAttribute("webkitdirectory"));
    // The browser reads the files it uploads, so in a person's account they wait in their home.
    const staging = path.join(await this.stagingRoot(session), randomUUID());
    const [folderMode, fileMode] = session.runtime.name ? [0o770, 0o660] : [0o700, 0o600];
    try {
      this.live(session.id);
      await mkdir(staging, { recursive: true, mode: folderMode });
      const paths: string[] = [];
      for (const file of files) {
        this.live(session.id);
        const destination = path.join(staging, file.name);
        await mkdir(path.dirname(destination), { recursive: true, mode: folderMode });
        this.live(session.id);
        await writeFile(destination, file.buffer, { mode: fileMode, flag: "wx" });
        paths.push(destination);
      }
      const roots = new Set(files.map(file => file.name.split("/")[0]));
      if (directory && (roots.size !== 1 || files.some(file => !file.name.includes("/")))) throw new Error("Directory uploads require one common relative root directory");
      const upload = directory ? path.join(staging, [...roots][0]) : paths;
      // File inspection and staging yield. Revalidate immediately before giving
      // Chrome the bytes, and never resolve a new chooser or selector here.
      this.live(session.id);
      this.authorize(session, command, actor);
      if (command.selector) {
        if (session.pages.get(command.expectedPageId!) !== page || session.activePageId !== command.expectedPageId) throw new Error("Browser tab changed; upload was discarded");
        await target.setInputFiles(upload);
      } else {
        this.assertPending(session, command, session.chooser);
        session.chooser = null;
        await chooser!.chooser.setFiles(upload);
      }
      // Chrome reads successful uploads lazily, until context close.
    } catch (error) {
      // End does not wait on page work. A write already in flight can finish
      // after its cleanup, so failed preparation must clean its own directory.
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  private addPage(session: LiveSession, page: Page): void {
    const id = randomUUID();
    session.cancelViewerDrag?.();
    session.pages.set(id, page); session.activePageId = id; session.loginVerificationEpoch++;
    this.detectGmailLogin(session, page);
    const report = (error: string) => {
      // Sites can echo credentials in console/errors during a human sign-in. Never
      // retain those diagnostics for a later agent snapshot after the handoff.
      if (this.store.loginRequest(session.id)) return;
      session.errors.push(error.slice(0, 2000)); if (session.errors.length > 50) session.errors.shift();
    };
    page.on("console", entry => { if (entry.type() === "error" || entry.type() === "warning") report(`${entry.type()}: ${entry.text()}`); });
    page.on("pageerror", error => report(`JavaScript: ${error.message}`));
    page.on("requestfailed", request => report(`Request: ${request.url()} ${request.failure()?.errorText}`));
    page.on("response", response => { if (response.status() >= 400) report(`HTTP ${response.status()}: ${response.url()}`); });
    page.on("filechooser", chooser => { session.chooser = { id: randomUUID(), pageId: id, page, chooser }; this.broadcastState(session); });
    page.on("dialog", dialog => { session.dialog = { id: randomUUID(), pageId: id, page, dialog }; session.dialogSignal?.(); this.broadcastState(session); });
    page.on("framenavigated", frame => {
      if (frame !== page.mainFrame()) return;
      this.returnedLoginPages.delete(page);
      const url = new URL(page.url());
      if (url.protocol === "http:" || url.protocol === "https:") this.store.recordSites(session.profileId, [url.origin]);
      if (session.activePageId === id) session.cancelViewerDrag?.();
      session.loginVerificationEpoch++;
      if (session.chooser?.page === page) session.chooser = null;
      this.detectGmailLogin(session, page);
      this.broadcastState(session);
    });
    page.on("domcontentloaded", () => { this.scheduleLoginDetection(session); this.broadcastState(session); });
    page.on("download", download => {
      const item = { id: randomUUID(), name: path.basename(download.suggestedFilename()).replace(/[\x00-\x1f]/g, "_") || "download", ready: false, error: undefined as string | undefined };
      session.downloads.push(item); this.store.saveDownload(session.id, item); this.broadcastState(session);
      const transfer = (async () => {
        const dir = path.join(this.root, session.id, "downloads"); await mkdir(dir, { recursive: true, mode: 0o700 });
        await download.saveAs(path.join(dir, item.id));
        const failure = await download.failure(); if (failure) throw new Error(failure);
        item.ready = true;
      })().catch(error => { item.error = message(error); }).finally(() => {
        this.store.saveDownload(session.id, item);
        session.transfers.delete(transfer);
        this.broadcastState(session);
      });
      session.transfers.add(transfer);
    });
    page.on("close", () => {
      session.loginVerificationEpoch++;
      session.pages.delete(id);
      if (session.chooser?.page === page) session.chooser = null;
      if (session.dialog?.page === page) session.dialog = null;
      if (session.activePageId === id) { session.activePageId = session.pages.keys().next().value ?? null; this.restartStream(session); }
      // A crashed context closes its pages before emitting context.close. Do
      // not replace the recovery snapshot with a shrinking shutdown tab list.
      this.publishState(session);
    });
    this.restartStream(session); this.broadcastState(session);
  }

  private scheduleLoginDetection(session: LiveSession): void {
    if (session.loginDetection || session.stopped || session.restoring || session.human || this.store.loginRequest(session.id) || !session.activePageId) return;
    const pageId = session.activePageId;
    const page = session.pages.get(pageId);
    if (!page || this.returnedLoginPages.has(page)) return;
    let current: URL;
    try { current = new URL(page.url()); } catch { return; }
    if (!["http:", "https:"].includes(current.protocol)) return;
    const epoch = session.loginVerificationEpoch;
    const credentialOrigins = session.credentialOrigins;
    const valid = () => this.sessions.get(session.id) === session && !session.stopped && !session.restoring && !session.human && !this.store.loginRequest(session.id) && session.activePageId === pageId && session.pages.get(pageId) === page && session.loginVerificationEpoch === epoch && session.credentialOrigins === credentialOrigins && page.url() === current.href;
    const observation = detectBrowserLoginStep(page).then(step => {
      if (!step || !valid()) return;
      // The person let agents complete sign-in codes; the agent asks for or reads the code itself.
      const signsInItself = agentSignInCodesAllowed();
      if (step === "mfa" && signsInItself) return;
      // An agent holding website credentials tries them first, and asks with requestLogin when none fits.
      if (step === "credentials" && signsInItself && credentialOrigins.length > 0) return;
      const result = step === "mfa" ? "challenge" : step;
      let returnOrigin = this.requestedOrigins.get(page);
      if (!returnOrigin) try { const requested = new URL(this.store.get(session.id).url ?? "about:blank"); if (["http:", "https:"].includes(requested.protocol)) returnOrigin = requested.origin; } catch {}
      // A stored credential means the agent can sign in itself. The form often lives on a
      // separate identity provider, so the credential for the site the browser was sent to
      // suppresses the handoff as well. A challenge (MFA, CAPTCHA) still needs the human.
      if (result === "credentials" && (session.skipLoginPause || credentialOrigins.includes(current.origin) || (returnOrigin !== undefined && credentialOrigins.includes(returnOrigin)))) return;
      this.askForLogin(session, { id: randomUUID(), expectedOrigin: current.origin, readySelector: "body", loginSelector: null, label: `Sign in to ${current.hostname}`.slice(0, 80), automatic: true, ...(returnOrigin ? { returnOrigin } : {}) });
      this.broadcastState(session);
    }).catch(error => {
      // A crashed tab stays open and fails every check until it is closed; the agent's own command already says so.
      if (!session.stopped && session.pages.get(pageId) === page && !/Execution context was destroyed|Target page, context or browser has been closed|Target crashed|Navigation/.test(message(error))) console.error("Browser login detection failed");
    }).finally(() => { if (session.loginDetection === observation) session.loginDetection = undefined; });
    session.loginDetection = observation;
  }

  /** The browser waits for a person to sign in; whoever listens (a team's Telegram group) is told where. */
  private askForLogin(session: LiveSession, request: BrowserLoginRequest): void {
    this.store.setLoginRequest(session.id, request);
    for (const listener of loginListeners) {
      try { listener({ projectId: session.projectId, conversationId: session.conversationId }, request); }
      catch (error) { console.error("A sign-in listener failed", message(error)); }
    }
  }

  private detectGmailLogin(session: LiveSession, page: Page): void {
    if (session.activePageId === null || session.pages.get(session.activePageId) !== page || this.store.loginRequest(session.id)) return;
    let current: URL;
    try { current = new URL(page.url()); } catch { return; }
    // A credential for Google's sign-in origin or for Gmail itself lets the agent sign in.
    if (session.skipLoginPause || current.origin !== "https://accounts.google.com" || session.credentialOrigins.some(origin => origin === current.origin || origin === "https://mail.google.com")) return;
    let gmail = false;
    try { gmail = new URL(this.store.get(session.id).url ?? "about:blank").origin === "https://mail.google.com"; } catch {}
    if (!gmail) try { gmail = new URL(current.searchParams.get("continue") ?? "about:blank").origin === "https://mail.google.com"; } catch {}
    if (gmail) this.askForLogin(session, { id: randomUUID(), expectedOrigin: "https://mail.google.com", readySelector: "[role=\"navigation\"]", loginSelector: "input[type=\"password\"], input[type=\"email\"]", label: "Sign in to Gmail" });
  }

  private async streamViewerDrag(session: LiveSession, ws: WebSocket, actor: BrowserActor, pageId: string, start: ViewerPoint, drag: ReturnType<typeof viewerDrag>): Promise<void> {
    const epoch = session.loginVerificationEpoch;
    const controlsPage = () => actor.kind === "human" && session.human === actor.id && session.viewers.has(ws)
      && !session.stopped && !session.restoring && session.activePageId === pageId && session.loginVerificationEpoch === epoch;
    if (!controlsPage()) throw new Error("Only the controlling human can drag on the displayed browser tab");
    await session.queue.run("interactive", async () => {
      if (drag.cancelled || !controlsPage()) return;
      const page = this.page(session);
      session.cancelViewerDrag = drag.cancel;
      try {
        await this.withActivity(session, async () => {
          await page.mouse.move(start.x, start.y);
          if (drag.cancelled || !controlsPage()) return;
          await page.mouse.down();
          try {
            while (controlsPage()) {
              const point = await drag.next();
              if (!point || !controlsPage()) break;
              await page.mouse.move(point.x, point.y);
            }
          } finally { if (!page.isClosed()) await page.mouse.up(); }
        });
      } finally { session.cancelViewerDrag = undefined; }
    });
  }

  async attachViewer(id: string, ws: WebSocket, actor: BrowserActor, remote = false, frameWidth?: number): Promise<void> {
    void this.ready();
    const session = this.live(id);
    this.used(session);
    session.viewers.add(ws);
    this.viewerActors.set(ws, actor);
    this.viewerRemote.set(ws, remote);
    const frames: ViewerFrames | undefined = frameWidth === undefined ? undefined : { width: frameWidth, waiting: false };
    if (frames) this.viewerFrames.set(ws, frames);
    let drag: ReturnType<typeof viewerDrag> | undefined;
    ws.on("message", raw => {
      void (async () => {
        const text = raw.toString();
        if (Buffer.byteLength(text) > 30_000_000) throw new Error("Browser command too large");
        const envelope = JSON.parse(text);
        if (frames && envelope.type === "browserFrameAck") {
          if (!frames.waiting || frames.sent !== envelope.frameId) return;
          frames.waiting = false;
          this.sendLatestFrame(session, ws, frames);
          return;
        }
        if (frames && envelope.type === "browserFrameWidth") {
          const width = envelope.width;
          if (!Number.isInteger(width) || width < 320 || width > 1600 || width === frames.width) return;
          const previous = this.captureWidth(session);
          frames.width = width;
          if (this.captureWidth(session) !== previous) this.restartStream(session);
          return;
        }
        if (envelope.type === "browserDrag") {
          const packet = browserDragSchema.parse(envelope);
          if (packet.phase === "start") {
            if (drag && !drag.ended) throw new Error("Finish the current browser drag first");
            const current = drag = viewerDrag();
            try { await this.streamViewerDrag(session, ws, actor, packet.expectedPageId, packet.point, current); }
            finally { current.cancel(); if (drag === current) drag = undefined; }
          } else if (packet.phase === "cancel") drag?.cancel();
          else drag?.put(packet.point, packet.phase === "end");
          return;
        }
        if (envelope.type !== "browserCommand") throw new Error("Expected browserCommand");
        // Relayed viewers carry their transport's remote flag into execute, whose
        // admission and queue recheck enforce the cross-node toggle; the
        // caller-supplied actor id is never trusted to decide locality.
        await this.execute(id, browserCommandSchema.parse(envelope.command), actor, this.viewerRemote.get(ws) === true);
      })().catch(error => this.send(ws, { type: "browserError", error: message(error) }));
    });
    const disconnect = () => {
      drag?.cancel();
      const previous = this.captureWidth(session);
      if (!session.viewers.delete(ws)) return;
      if (!session.stopped) this.used(session);
      if (!session.viewers.size || this.captureWidth(session) !== previous) this.restartStream(session);
    };
    ws.on("close", disconnect);
    ws.on("error", disconnect);
    this.send(ws, { type: "browserState", session: await this.get(id) });
    this.restartStream(session);
  }

  private send(ws: WebSocket, value: unknown): void {
    if (value && typeof value === "object" && "type" in value && value.type === "browserState" && "session" in value) {
      const view = value.session as BrowserSessionView;
      const actor = this.viewerActors.get(ws);
      value = { ...value, session: { ...view, canControl: actor !== undefined && this.controlledBy(view.id, actor) } };
    }
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1024 * 1024) ws.send(JSON.stringify(value), () => {});
  }

  private checkpoint(session: LiveSession): void {
    if (session.stopped) return;
    if (session.restoring) {
      const { credentialOrigins: _credentialOrigins, ...recovery } = this.store.recovery(session.id);
      this.store.checkpoint(session.id, { ...recovery, human: session.human, ...(session.credentialOrigins.length ? { credentialOrigins: session.credentialOrigins } : {}) });
      return;
    }
    if (!session.pages.size) return;
    const origins = [...session.pages.values()].slice(0, 100).map(page => {
      const url = new URL(page.url());
      return ["http:", "https:"].includes(url.protocol) ? url.origin : "about:blank";
    });
    if (session.profileId) this.store.recordSites(session.profileId, origins);
    this.store.checkpoint(session.id, { origins, activeIndex: Math.min(99, [...session.pages.keys()].indexOf(session.activePageId!)), human: session.human, ...(session.credentialOrigins.length ? { credentialOrigins: session.credentialOrigins } : {}) });
  }

  private broadcastState(session: LiveSession): void {
    this.checkpoint(session);
    this.publishState(session);
  }

  private publishState(session: LiveSession): void {
    if (!session.viewers.size) return;
    void this.view(session.id).then(view => { for (const ws of session.viewers) this.send(ws, { type: "browserState", session: view }); }).catch(() => {});
  }

  private captureWidth(session: LiveSession): number | undefined {
    const widths = [...session.viewers].map(ws => this.viewerFrames.get(ws)?.width);
    return widths.length && widths.every(width => width !== undefined) ? Math.max(...widths) : undefined;
  }

  private sendLatestFrame(session: LiveSession, ws: WebSocket, viewer: ViewerFrames): void {
    const frame = session.latestFrame;
    if (!frame || viewer.waiting || viewer.sent === frame.frameId || ws.readyState !== WebSocket.OPEN) return;
    viewer.sent = frame.frameId;
    viewer.waiting = true;
    ws.send(JSON.stringify(frame), () => {});
  }

  private restartStream(session: LiveSession): void {
    const generation = ++session.streamGeneration;
    session.latestFrame = undefined;
    const previous = session.cdp; session.cdp = undefined;
    void (async () => {
      await previous?.detach().catch(() => {});
      if (session.stopped || !session.viewers.size || !session.activePageId) return;
      const id = session.activePageId;
      const page = session.pages.get(id); if (!page) return;
      const cdp = await session.context.newCDPSession(page);
      if (generation !== session.streamGeneration) { await cdp.detach(); return; }
      session.cdp = cdp;
      await page.bringToFront();
      const viewport = page.viewportSize();
      if (viewport) {
        // Popup features set outer window bounds; capture the complete content area.
        const { windowId } = await cdp.send("Browser.getWindowForTarget");
        await cdp.send("Browser.setContentsSize", { windowId, ...viewport });
      }
      const maxWidth = this.captureWidth(session);
      cdp.on("Page.screencastFrame", frame => {
        const frameId = ++this.frameId;
        void (async () => {
          if (generation !== session.streamGeneration || ![...session.viewers].some(ws => this.viewerFrames.has(ws) || shouldSendFrame(ws.bufferedAmount))) return;
          let data = frame.data;
          const size = viewport || { width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight };
          const width = Math.min(size.width, maxWidth ?? size.width);
          const scale = width / size.width;
          // Chrome can report a cached or padded image during resize. Recover the
          // full CSS viewport, but keep the requested pixel scale for the wire.
          if (!jpegMatchesViewport(data, width, Math.round(size.height * scale), scale < 1 ? 1 : 0)) {
            data = scale === 1
              ? (await page.screenshot({ type: "jpeg", quality: 60, caret: "initial", timeout: 10000 })).toString("base64")
              : (await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 60, clip: { x: 0, y: 0, ...size, scale } })).data;
          }
          if (generation !== session.streamGeneration || (session.latestFrame && frameId < session.latestFrame.frameId)) return;
          session.latestFrame = { type: "browserFrame", pageId: id, frameId, data, ...size };
          for (const ws of session.viewers) {
            const viewer = this.viewerFrames.get(ws);
            if (viewer) this.sendLatestFrame(session, ws, viewer);
            else if (shouldSendFrame(ws.bufferedAmount)) this.send(ws, { type: "browserFrame", pageId: id, data, ...size });
          }
        })().catch(error => {
          if (generation === session.streamGeneration && !session.stopped) for (const ws of session.viewers) this.send(ws, { type: "browserError", error: message(error) });
        }).finally(() => { void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {}); });
      });
      // Every repaint includes the first frame even if the page then stops moving.
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1, ...(maxWidth === undefined ? {} : { maxWidth }) });
    })().catch(error => { if (!session.stopped && generation === session.streamGeneration) for (const ws of session.viewers) this.send(ws, { type: "browserError", error: message(error) }); });
  }

  private async withActivity<T>(session: LiveSession, operation: () => Promise<T>): Promise<T> {
    this.used(session);
    session.activeOperations++;
    try { return await operation(); }
    finally { session.activeOperations--; this.used(session); }
  }

  /** A person or an agent used the browser. The store learns of it at most once a minute, so a restart knows how long it has been idle. */
  private used(session: LiveSession): void {
    session.lastActivityAt = Date.now();
    if (session.lastActivityAt - session.activitySavedAt >= 60_000) this.saveUse(session);
  }

  private saveUse(session: LiveSession): void {
    session.activitySavedAt = session.lastActivityAt;
    try { this.store.markUsed(session.id, session.lastActivityAt); }
    catch (error) { console.warn("Could not record when a browser was last used", { sessionId: session.id, error: message(error) }); }
  }

  private expireIdleSessions(): void {
    const cutoff = Date.now() - this.idleTimeoutMs;
    for (const session of this.sessions.values()) {
      if (session.stopped || session.restoring || session.viewers.size || session.activeOperations || session.lastActivityAt > cutoff) continue;
      void this.stop(session, "interrupted", "Browser session was idle; reopen its saved profile explicitly.", false)
        .catch(error => console.error("Failed to close idle browser session", { sessionId: session.id, error: message(error) }));
    }
  }

  private async pruneUnusedSessions(): Promise<void> {
    try {
      const rows = this.store.unusedBefore(Date.now() - browserRetentionMs);
      await Promise.all(rows.map(async row => {
        // The two-hour idle sweep closes live contexts, including ones that just
        // crossed the retention cutoff. Never erase a context still in use or launching.
        if (this.sessions.has(row.id) || this.recoveries.has(row.id)) return;
        if (row.state === "running" || row.restoreOnRestart) {
          if (row.profileId && profileLeases.has(profileDirectory(row.profileId))) return;
          this.store.finish(row.id, "closed");
        }
        await this.removeSessionHistory(row.id);
      }));
    } catch (error) {
      console.error("Failed to remove unused browser sessions", message(error));
    }
  }

  private runProfileCleanup(): void {
    if (this.closed || this.profileCleanup) return;
    this.profileCleanup = this.pruneProfiles()
      .catch(error => console.error("Failed to clean up browser profiles", message(error)))
      .finally(() => { this.profileCleanup = undefined; });
  }

  private async pruneProfiles(): Promise<void> {
    const now = Date.now();
    if (!this.store.claimProfileCleanup(now, profileCleanupIntervalMs)) return;
    const cutoff = now - browserRetentionMs;
    const candidates = this.store.cleanupProfiles().map(profile => ({ profile, action: profileCleanupAction(profile, cutoff) }));
    // The local rule works independently of decision-model availability.
    for (const { profile, action } of candidates) {
      if (this.closed) return;
      if (action === "delete") await this.removeCleanupCandidate(profile);
    }
    const ambiguous = candidates.filter(({ action }) => action === "evaluate");
    if (!ambiguous.length || this.closed) return;
    const decide = await this.options.profileCleanupDecider?.();
    if (!decide) return;
    for (const { profile } of ambiguous) {
      if (this.closed) return;
      if (await decide(profile)) await this.removeCleanupCandidate(profile);
    }
  }

  private async removeCleanupCandidate(profile: ProfileCleanupRecord): Promise<void> {
    const job = this.creates.then(async () => {
      if (this.closed || profileLeases.has(profileDirectory(profile.id))) return;
      const [current] = this.store.cleanupProfiles(profile.id);
      // A browser may have opened, signed in, or been shared while the model was answering.
      if (!current || JSON.stringify(current) !== JSON.stringify(profile)) return;
      await this.removeProfile(profile.id, profile.projectId);
    });
    this.creates = job.catch(error => {
      console.error("Failed to remove a browser profile during cleanup", { profileId: profile.id, error: message(error) });
    });
    await this.creates;
  }

  private stop(session: LiveSession, state: "closed" | "interrupted", error?: string, restoreOnRestart = false): Promise<void> {
    if (session.stopping) return session.stopping;
    if (state === "closed") this.cancelledRecoveries.add(session.id);
    this.checkpoint(session);
    session.stopped = true;
    session.queue.close(new Error("Browser session is not running. Explicitly restart it."));
    session.stopSignal.abort();
    return session.stopping = (async () => {
      this.store.setRestoreIntent(session.id, restoreOnRestart);
      this.restartStream(session);
      await session.context.close().catch(() => {});
      try {
        await session.releaseDisplay?.();
        profileLeases.delete(profileDirectory(session.profileId));
        this.store.finish(session.id, state, error, restoreOnRestart);
        await Promise.all(session.transfers);
        await rm(await this.stagingRoot(session), { recursive: true, force: true });
      } finally { await this.releaseSession(session); }
    })();
  }

  private async releaseSession(session: LiveSession): Promise<void> {
    session.pages.clear(); session.activePageId = null; session.chooser = null; session.dialog = null;
    profileLeases.delete(profileDirectory(session.profileId));
    this.sessions.delete(session.id);
    try {
      const view = await this.view(session.id);
      for (const ws of session.viewers) this.send(ws, { type: "browserState", session: view });
    } finally {
      for (const ws of session.viewers) ws.close(1000, "Browser session ended");
      session.viewers.clear(); session.errors.length = 0; session.downloads.length = 0;
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    clearInterval(this.idleTimer);
    return this.closing = (async () => {
      for (const session of this.sessions.values()) if (!session.stopped) this.saveUse(session);
      const stopping = Promise.allSettled([...this.sessions.values()].map(session => this.stop(session, "interrupted", "Browser runtime stopped; profile will restore on restart.", true)));
      await this.initialization;
      await this.profileCleanup;
      await this.creates;
      const stopped = await stopping;
      for (const session of this.sessions.values()) for (const ws of session.viewers) ws.close(1001, "Browser runtime on this node stopped");
      this.store.close();
      const errors = stopped.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Browser shutdown failed");
    })();
  }
}
