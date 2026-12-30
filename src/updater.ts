// Node self-update: reads the GitHub release feed, records update state in the
// node-local database, and hands the actual swap to the detached helper in
// scripts/self-update.mjs, which survives the service restart it triggers.
import { describeError } from "./error-description.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { supervisorRequest } from "../scripts/supervisor-client.mjs";
import { PUBLIC_RELEASE_API, PUBLIC_RELEASE_WEB, fetchReleaseResource, isGithubReleaseApi, releaseApiBase } from "../scripts/release-auth.mjs";
import { resolveDataDirectory } from "./data-directory.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openNodeDatabase } from "./node-database.js";
import { appVersion } from "./changelog.js";
import { getClusterNode } from "./cluster.js";
import { signClusterRequest } from "./cluster-protocol.js";
import { clusterV2Database } from "./cluster-v2-store.js";
import { isActiveUpdateTwin, listTwinUpdateTargets } from "./twin-updates.js";
import { automationBlocksUpdate, automationGate } from "./server/automation-gate.js";
import { harnessUpdateStatus } from "./harness-updater.js";
import { peerFetch } from "./relay/transport.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolveDataDirectory();
const CHECK_FRESH_MS = 5 * 60_000;
const AUTO_CHECK_INTERVAL_MS = 60 * 60_000;
const AUTO_FAILURE_BACKOFF_MS = 6 * 60 * 60_000;
/** How soon the scheduler looks again while a newer release waits for interrupted turns to end. */
// A restart aborts a running team turn, and team turns are never resumed (2026-12-04: an evening
// briefing lost its final answer). So automatic updates wait for team work, but at most this long.
const TEAM_WORK_MAX_WAIT_MS = 3 * 60 * 60_000;
const BUSY_RECHECK_MS = 3 * 60_000;
const UPDATE_WARNING_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const JOB_STALE_MS = 30 * 60_000;
const PEER_HEALTH_TIMEOUT_MS = 10 * 60_000;
const ARCHIVE_ASSET = "joint-bob.tar.gz";

export class ReleaseFeedError extends Error {}

/** A request an installed node will not act on: wrong environment, downgrade, or a job already running. */
export class UpdateRefusalError extends Error {}

/**
 * A turn this node stopped to install an update: its work resumes after the restart, so it is answered to the person, not a fault.
 * fix: client report "Joint Bob stopped Claude to install an update" (ilia-mac-2.local 2.366.40, 2026-12-09).
 */
export class StoppedForUpdateError extends Error {}

/** A validated GitHub release this node can install. */
export interface ReleaseInfo {
  version: string;
  tag: string;
  archiveUrl: string;
  checksumUrl: string;
  publishedAt: string | null;
  htmlUrl: string | null;
}

export type UpdateJobState = "downloading" | "installing" | "succeeded" | "failed";

export interface UpdateJob {
  id: string;
  targetVersion: string;
  state: UpdateJobState;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Compares two "major.minor.patch" strings; anything unparsable sorts lowest. */
export function compareVersions(candidate: string, baseline: string): number {
  const parse = (value: string): number[] => String(value).split(".").map((part) => Number(part) || 0);
  const left = parse(candidate);
  const right = parse(baseline);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return (left[index] ?? 0) > (right[index] ?? 0) ? 1 : -1;
  }
  return 0;
}

/** Accepts only a published, non-prerelease release tagged v<semantic version> carrying both release assets. */
export function validateReleasePayload(payload: unknown, apiBase?: string): ReleaseInfo {
  if (!payload || typeof payload !== "object") throw new ReleaseFeedError("Release feed returned no release");
  const release = payload as Record<string, unknown>;
  if (release.draft === true) throw new ReleaseFeedError("Latest release is a draft");
  if (release.prerelease === true) throw new ReleaseFeedError("Latest release is a prerelease");
  const tag = typeof release.tag_name === "string" ? release.tag_name : "";
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version) throw new ReleaseFeedError(`Release tag is not a semantic version: ${tag || "missing"}`);
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const urlFor = (name: string): string | undefined => {
    for (const asset of assets) {
      if (!asset || typeof asset !== "object" || (asset as { name?: unknown }).name !== name) continue;
      const github = apiBase && isGithubReleaseApi(apiBase);
      const url = github ? (asset as { url?: unknown }).url : (asset as { browser_download_url?: unknown }).browser_download_url;
      if (typeof url !== "string") continue;
      if (github ? isReleaseAssetUrl(url, apiBase) : /^https:\/\//.test(url)) return url;
    }
    return undefined;
  };
  const archiveUrl = urlFor(ARCHIVE_ASSET);
  const checksumUrl = urlFor(`${ARCHIVE_ASSET}.sha256`);
  if (!archiveUrl || !checksumUrl) throw new ReleaseFeedError(`Release ${tag} is missing its ${ARCHIVE_ASSET} assets`);
  return {
    version,
    tag,
    archiveUrl,
    checksumUrl,
    publishedAt: typeof release.published_at === "string" ? release.published_at : null,
    htmlUrl: typeof release.html_url === "string" ? release.html_url : null,
  };
}

function isReleaseAssetUrl(url: string, base: string): boolean {
  return url.startsWith(`${base}/releases/assets/`) && /^\d+$/.test(url.slice(`${base}/releases/assets/`.length));
}

/** True for an asset this node may install from the configured feed: an API asset, or the public repository's github.com download. */
function isFeedAssetUrl(url: string, base: string): boolean {
  return isReleaseAssetUrl(url, base) || (base === PUBLIC_RELEASE_API && url.startsWith(`${PUBLIC_RELEASE_WEB}/releases/download/v`));
}

/** Builds a release from github.com alone: the latest tag comes from the /releases/latest redirect, the assets from fixed download URLs. */
async function fetchPublicWebRelease(version: string | null): Promise<ReleaseInfo> {
  let tag = version ? `v${version}` : "";
  if (!version) {
    const redirect = await fetch(`${PUBLIC_RELEASE_WEB}/releases/latest`, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "joint-bob-updater" } });
    const location = redirect.headers.get("location") ?? "";
    tag = location.split("/releases/tag/")[1] ?? "";
    if (redirect.status < 300 || redirect.status >= 400 || !tag) throw new ReleaseFeedError(`Release feed fallback returned ${redirect.status} without a latest release`);
  }
  const downloadBase = `${PUBLIC_RELEASE_WEB}/releases/download/${tag}`;
  const checksum = await fetch(`${downloadBase}/${ARCHIVE_ASSET}.sha256`, { method: "HEAD", signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "joint-bob-updater" } });
  if (!checksum.ok) throw new ReleaseFeedError(`Release ${tag} checksum returned ${checksum.status}`);
  return validateReleasePayload({
    tag_name: tag,
    html_url: `${PUBLIC_RELEASE_WEB}/releases/tag/${tag}`,
    assets: [ARCHIVE_ASSET, `${ARCHIVE_ASSET}.sha256`].map((name) => ({ name, browser_download_url: `${downloadBase}/${name}` })),
  });
}

async function fetchRelease(feedPath: string): Promise<ReleaseInfo> {
  const base = releaseApiBase();
  const response = await fetchReleaseResource(`${base}/${feedPath}`, dataDir, "application/vnd.github+json", 15_000);
  if (base === PUBLIC_RELEASE_API && (response.status === 403 || response.status === 429)) {
    // Anonymous API calls are limited per IP address (shared offices hit it); github.com itself is not.
    return fetchPublicWebRelease(feedPath.startsWith("releases/tags/v") ? feedPath.slice("releases/tags/v".length) : null);
  }
  if (!response.ok) throw new ReleaseFeedError(`Release feed returned ${response.status}. Check network access and the configured release repository.`);
  return validateReleasePayload(await response.json(), base);
}

let database: DatabaseSync | undefined;

function updaterDatabase(): DatabaseSync {
  if (database) return database;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  database = openNodeDatabase(path.join(dataDir, "node.db"));
  database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS update_jobs (
      id TEXT PRIMARY KEY,
      target_version TEXT NOT NULL,
      state TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS automatic_update_prompt (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      id TEXT NOT NULL,
      installed_version TEXT NOT NULL,
      deadline INTEGER NOT NULL,
      postponed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS update_preferences (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      auto_update INTEGER NOT NULL DEFAULT 0,
      latest_version TEXT,
      latest_json TEXT,
      latest_checked_at TEXT,
      latest_error TEXT
    );
  `);
  database.exec("INSERT OR IGNORE INTO update_preferences (id) VALUES (1)");
  return database;
}

interface JobRow { id: string; target_version: string; state: UpdateJobState; error: string | null; created_at: string; updated_at: string }
interface PreferenceRow { auto_update: number; latest_version: string | null; latest_json: string | null; latest_checked_at: string | null; latest_error: string | null }

function toJob(row: JobRow): UpdateJob {
  return { id: row.id, targetVersion: row.target_version, state: row.state, error: row.error, createdAt: row.created_at, updatedAt: row.updated_at };
}

function preferencesRow(): PreferenceRow {
  return updaterDatabase().prepare("SELECT auto_update, latest_version, latest_json, latest_checked_at, latest_error FROM update_preferences WHERE id = 1").get() as unknown as PreferenceRow;
}

function savePreferences(fields: Partial<Pick<PreferenceRow, "auto_update" | "latest_version" | "latest_json" | "latest_checked_at" | "latest_error">>): void {
  const assignments = Object.entries(fields).map(([column]) => `${column} = ?`).join(", ");
  updaterDatabase().prepare(`UPDATE update_preferences SET ${assignments} WHERE id = 1`).run(...Object.values(fields));
}

function cachedLatestRelease(): ReleaseInfo | null {
  const row = preferencesRow();
  if (!row.latest_version || !row.latest_json) return null;
  // The stored JSON is the ReleaseInfo this node already validated, not the raw feed payload.
  const release = JSON.parse(row.latest_json) as ReleaseInfo;
  const base = releaseApiBase();
  if (isGithubReleaseApi(base) && (!isFeedAssetUrl(release.archiveUrl, base) || !isFeedAssetUrl(release.checksumUrl, base))) return null;
  return release;
}

export interface LatestCheck { release: ReleaseInfo | null; checkedAt: string | null; error: string | null }

/** Returns the cached release when it is fresh; otherwise asks the feed, keeping the last good version on failure. */
export async function checkForLatestRelease(force: boolean): Promise<LatestCheck> {
  const row = preferencesRow();
  const checkedAt = row.latest_checked_at;
  if (!force && checkedAt && cachedLatestRelease() && Date.now() - Date.parse(checkedAt) < CHECK_FRESH_MS) {
    return { release: cachedLatestRelease(), checkedAt, error: row.latest_error };
  }
  try {
    const release = await fetchRelease("releases/latest");
    savePreferences({ latest_version: release.version, latest_json: JSON.stringify(release), latest_checked_at: new Date().toISOString(), latest_error: null });
    return { release, checkedAt: new Date().toISOString(), error: null };
  } catch (error) {
    const message = error instanceof ReleaseFeedError ? error.message : `Release feed is unreachable: ${describeError(error)}`;
    savePreferences({ latest_error: message, latest_checked_at: new Date().toISOString() });
    return { release: cachedLatestRelease(), checkedAt: new Date().toISOString(), error: message };
  }
}

/** Resolves an explicit version without trusting a caller-supplied URL: known latest, or the feed by tag. */
export async function releaseForVersion(version: string): Promise<ReleaseInfo> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new ReleaseFeedError("Invalid release version");
  return fetchRelease(`releases/tags/v${version}`);
}

export function selfUpdateSupported(): boolean {
  return /^[0-9a-f]{40}$/i.test(process.env.JOINT_BOB_RELEASE ?? "");
}

export function getAutoUpdate(): boolean {
  return preferencesRow().auto_update === 1;
}

export function setAutoUpdate(enabled: boolean): void {
  savePreferences({ auto_update: enabled ? 1 : 0 });
}

function insertJob(targetVersion: string): UpdateJob {
  const now = new Date().toISOString();
  const job: JobRow = { id: randomUUID(), target_version: targetVersion, state: "downloading", error: null, created_at: now, updated_at: now };
  updaterDatabase().prepare("INSERT INTO update_jobs (id, target_version, state, error, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)").run(job.id, job.target_version, job.state, job.created_at, job.updated_at);
  return toJob(job);
}

function updateJobState(id: string, state: UpdateJobState, error: string | null): void {
  updaterDatabase().prepare("UPDATE update_jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?").run(state, error, new Date().toISOString(), id);
}

export function activeUpdateJob(): UpdateJob | null {
  const rows = updaterDatabase().prepare("SELECT * FROM update_jobs WHERE state IN ('downloading', 'installing') ORDER BY created_at DESC").all() as unknown as JobRow[];
  return rows.length ? toJob(rows[0]) : null;
}

export function recentUpdateJobs(limit = 5): UpdateJob[] {
  const rows = updaterDatabase().prepare("SELECT * FROM update_jobs ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as JobRow[];
  return rows.map(toJob);
}

function lastJob(): UpdateJob | null {
  const row = updaterDatabase().prepare("SELECT * FROM update_jobs ORDER BY created_at DESC LIMIT 1").get() as JobRow | undefined;
  return row ? toJob(row) : null;
}

/**
 * Settles jobs the restart interrupted: a node now running the target version
 * completed, and anything still active past the stale window failed.
 */
export function reconcileUpdateJobs(): void {
  const current = appVersion();
  const rows = updaterDatabase().prepare("SELECT * FROM update_jobs WHERE state IN ('downloading', 'installing')").all() as unknown as JobRow[];
  for (const row of rows) {
    if (row.state === "installing" && row.target_version === current) {
      updateJobState(row.id, "succeeded", null);
      continue;
    }
    if (Date.now() - Date.parse(row.updated_at) > JOB_STALE_MS) {
      updateJobState(row.id, "failed", "Update did not complete");
    }
  }
}

/** The helper can fail independently of this process. Wake waiting jobs if it never restarts us. */
function pauseAutomationsForInstall(): void {
  automationGate.setPaused(true);
  const check = setInterval(() => {
    try {
      reconcileUpdateJobs();
      if (activeUpdateJob()) return;
      clearInterval(check);
      automationGate.setPaused(false);
    } catch (error) {
      console.warn("Cannot check the installation while automations wait", error);
    }
  }, 5_000);
  check.unref();
}

/** Spawns the detached helper that downloads, verifies, and swaps the installation. */
export function installLocalRelease(release: ReleaseInfo, options: { fromFleetRun?: boolean } = {}): UpdateJob {
  if (!selfUpdateSupported()) throw new UpdateRefusalError("Self-update is only available on an installed node, not a development checkout");
  reconcileUpdateJobs();
  if (fleetInProgress() && !options.fromFleetRun) throw new UpdateRefusalError("A cluster-wide update is already running on this node");
  const current = appVersion();
  if (compareVersions(release.version, current) <= 0) throw new UpdateRefusalError(`Version ${release.version} is not newer than ${current}`);
  const base = releaseApiBase();
  if (isGithubReleaseApi(base) && (!isFeedAssetUrl(release.archiveUrl, base) || !isFeedAssetUrl(release.checksumUrl, base))) {
    throw new UpdateRefusalError("Release assets do not belong to the configured GitHub repository; check for updates again");
  }
  const active = activeUpdateJob();
  if (active) throw new UpdateRefusalError(`An update to ${active.targetVersion} is already ${active.state}`);
  if (automationBlocksUpdate()) throw new UpdateRefusalError("An automation is still working. Wait for it to finish before updating.");
  const job = insertJob(release.version);
  updaterDatabase().exec("DELETE FROM automatic_update_prompt");
  pauseAutomationsForInstall();
  const helperEnv = {
    ...process.env,
    JOINT_BOB_DATA_DIR: dataDir,
    JOINT_BOB_RELEASE_API: releaseApiBase(),
    JOINT_BOB_UPDATE_JOB_ID: job.id,
    JOINT_BOB_UPDATE_TARGET: release.version,
    JOINT_BOB_UPDATE_ARCHIVE_URL: release.archiveUrl,
    JOINT_BOB_UPDATE_CHECKSUM_URL: release.checksumUrl,
    JOINT_BOB_UPDATE_INSTALL_DIR: process.env.JOINT_BOB_INSTALL_ROOT ?? rootDir,
    JOINT_BOB_UPDATE_PORT: process.env.PORT ?? "8787",
  };
  if (process.env.JOINT_BOB_INSTALL_ROOT) {
    void supervisorRequest(dataDir, { action: "start", id: job.id, identity: "system:update", name: `Update ${release.version}`, executable: process.execPath,
      args: [path.join(rootDir, "scripts/self-update.mjs")], cwd: rootDir, env: helperEnv }).catch(error => updateJobState(job.id, "failed", `Updater helper failed to start: ${error.message}`));
    return job;
  }
  const logDir = path.join(dataDir, "logs");
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFd = openSync(path.join(logDir, `self-update-${job.id}.log`), "a");
  // A detached process group still belongs to joint-bob.service's cgroup.
  // A user scope survives systemd stopping that service during installation.
  const helper = [process.execPath, path.join(rootDir, "scripts", "self-update.mjs")];
  const executable = process.platform === "linux" ? "systemd-run" : helper[0];
  const args = process.platform === "linux" ? ["--user", "--scope", "--quiet", `--unit=joint-bob-update-${job.id}`, ...helper] : helper.slice(1);
  const child = spawn(executable, args, {
    cwd: rootDir,
    env: helperEnv,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.on("error", (error) => {
    updateJobState(job.id, "failed", `Updater helper failed to start: ${error.message}`);
  });
  child.on("exit", (code, signal) => {
    if (code !== 0 && activeUpdateJob()?.id === job.id) {
      updateJobState(job.id, "failed", `Updater helper exited with ${signal ?? code}`);
    }
  });
  child.unref();
  closeSync(logFd);
  return job;
}

export interface UpdateStatusView {
  currentVersion: string;
  release: string | null;
  supported: boolean;
  autoUpdate: boolean;
  latest: LatestCheck;
  updateAvailable: boolean;
  activeJob: UpdateJob | null;
  recentJobs: UpdateJob[];
  fleet: FleetRunView | null;
  harnessUpdates: ReturnType<typeof harnessUpdateStatus>;
}

export function updateStatusView(): UpdateStatusView {
  reconcileUpdateJobs();
  const row = preferencesRow();
  const latest = { release: row.latest_error ? null : cachedLatestRelease(), checkedAt: row.latest_checked_at, error: row.latest_error };
  return {
    currentVersion: appVersion(),
    release: selfUpdateSupported() ? process.env.JOINT_BOB_RELEASE! : null,
    supported: selfUpdateSupported(),
    autoUpdate: getAutoUpdate(),
    latest,
    updateAvailable: Boolean(latest.release && compareVersions(latest.release.version, appVersion()) > 0),
    activeJob: activeUpdateJob(),
    recentJobs: recentUpdateJobs(),
    fleet: fleetRunView(latestFleetRun()),
    harnessUpdates: harnessUpdateStatus(),
  };
}

// ---- Fleet rollout: one coordinator drives peers one at a time, itself last. ----

export interface FleetNodeState {
  nodeId: string;
  name: string;
  url: string;
  local: boolean;
  relationshipId: string | null;
  state: "pending" | "updating" | "succeeded" | "failed";
  error: string | null;
}

export interface FleetRun {
  id: string;
  target: string;
  state: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt: string | null;
  entries: FleetNodeState[];
}

export type FleetRunView = FleetRun;

let currentFleetRun: FleetRun | null = null;

export function updateInventoryView(): { supported: boolean; activeJob: UpdateJob | null; lastError: string | null } {
  reconcileUpdateJobs();
  return { supported: selfUpdateSupported(), activeJob: activeUpdateJob(), lastError: preferencesRow().latest_error };
}

export function latestFleetRun(): FleetRun | null {
  return currentFleetRun;
}

function fleetInProgress(): boolean {
  return currentFleetRun?.state === "running";
}

export function fleetRunView(run: FleetRun | null): FleetRunView | null {
  return run;
}

function fleetRequestTimeout(deadline: number, maximum: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Fleet update timed out");
  return Math.min(maximum, remaining);
}

async function peerVersion(url: string, deadline: number, nodeId: string): Promise<string> {
  const response = await peerFetch(`${url}/api/health`, { signal: AbortSignal.timeout(fleetRequestTimeout(deadline, 10_000)) }, nodeId);
  if (!response.ok) throw new Error(`Peer health check returned ${response.status}`);
  return ((await response.json()) as { version?: string }).version ?? "";
}

async function waitForPeerVersion(url: string, target: string, deadline: number, nodeId: string): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const response = await peerFetch(`${url}/api/health`, { signal: AbortSignal.timeout(fleetRequestTimeout(deadline, 5_000)) }, nodeId);
      if (response.ok && ((await response.json()) as { version?: string }).version === target) return;
    } catch (error) {
      if (error instanceof Error && error.message === "Fleet update timed out") break;
      // A peer restarting mid-update is unreachable by design; keep polling.
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, Math.max(1, deadline - Date.now()))));
  }
  throw new Error(`Peer did not report version ${target}`);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertActiveFleetTwin(db: DatabaseSync, localNodeId: string, entry: FleetNodeState): string {
  const relationshipId = entry.relationshipId;
  if (!relationshipId || !isActiveUpdateTwin(db, localNodeId, entry.nodeId, relationshipId)) {
    throw new Error(`${entry.name} is no longer an active twin`);
  }
  return relationshipId;
}

async function updateRemoteFleetEntry(
  db: DatabaseSync,
  localNodeId: string,
  entry: FleetNodeState,
  release: ReleaseInfo,
  deadline: number,
): Promise<void> {
  assertActiveFleetTwin(db, localNodeId, entry);
  if (!entry.url) throw new Error(`${entry.name} needs a configured endpoint`);
  const version = await peerVersion(entry.url, deadline, entry.nodeId);
  assertActiveFleetTwin(db, localNodeId, entry);
  if (compareVersions(version, release.version) > 0) throw new Error(`${entry.name} already runs ${version}, newer than ${release.version}`);
  if (version === release.version) return;

  const target = "/api/cluster/v2/update/install";
  const relationshipId = assertActiveFleetTwin(db, localNodeId, entry);
  const rawBody = Buffer.from(JSON.stringify({ relationshipId, version: release.version }));
  const authorization = signClusterRequest(db, localNodeId, entry.nodeId, "POST", target, rawBody);
  const response = await peerFetch(new URL(target, entry.url), {
    method: "POST",
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: rawBody,
    redirect: "error",
    signal: AbortSignal.timeout(fleetRequestTimeout(deadline, 15_000)),
  }, entry.nodeId);
  if (response.status !== 202) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `Peer returned ${response.status}`);
  }
  const acknowledgement = await response.json().catch(() => null) as { accepted?: unknown; jobId?: unknown; targetVersion?: unknown } | null;
  if (acknowledgement?.accepted !== true
    || typeof acknowledgement.jobId !== "string" || !UUID_PATTERN.test(acknowledgement.jobId)
    || acknowledgement.targetVersion !== release.version) {
    throw new Error("Peer returned an invalid update acknowledgement");
  }
  await waitForPeerVersion(entry.url, release.version, deadline, entry.nodeId);
}

async function executeFleetRun(run: FleetRun, release: ReleaseInfo, db: DatabaseSync, localNodeId: string): Promise<void> {
  const deadline = Date.now() + PEER_HEALTH_TIMEOUT_MS;
  for (const entry of run.entries) {
    entry.state = "updating";
    try {
      if (entry.local && appVersion() === release.version) {
        entry.state = "succeeded";
        continue;
      }
      if (entry.local) {
        // The coordinator's own update restarts this process, so it runs last, directly,
        // and nothing after it is observable: the versions table tells the rest.
        installLocalRelease(release, { fromFleetRun: true });
        return;
      }
      await updateRemoteFleetEntry(db, localNodeId, entry, release, deadline);
      entry.state = "succeeded";
    } catch (error) {
      entry.state = "failed";
      entry.error = error instanceof Error ? error.message : "Peer update failed";
      run.state = "failed";
      run.finishedAt = new Date().toISOString();
      return;
    }
  }
  run.state = "succeeded";
  run.finishedAt = new Date().toISOString();
}

/**
 * Rolls the newest release out to every peer, this node last. The run lives only in
 * this process: the coordinator's own update restarts it, and the versions table
 * plus each node's own job history tell the rest of the story.
 */
function assertFleetAvailable(): void {
  if (fleetInProgress()) throw new UpdateRefusalError("A cluster-wide update is already running on this node");
  const active = activeUpdateJob();
  if (active) throw new UpdateRefusalError(`An update to ${active.targetVersion} is already ${active.state} on this node`);
}

export async function startFleetUpdate(): Promise<FleetRun> {
  if (!selfUpdateSupported()) throw new UpdateRefusalError("Self-update is only available on an installed node, not a development checkout");
  reconcileUpdateJobs();
  assertFleetAvailable();
  const [{ release }, local, db] = await Promise.all([
    checkForLatestRelease(true),
    getClusterNode(),
    clusterV2Database(),
  ]);
  if (!release) throw new ReleaseFeedError("No release is available from the update feed");
  if (compareVersions(release.version, appVersion()) < 0) throw new UpdateRefusalError(`Version ${release.version} is older than ${appVersion()}`);
  const targets = listTwinUpdateTargets(db, local.id);
  assertFleetAvailable();
  const run: FleetRun = {
    id: randomUUID(),
    target: release.version,
    state: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    entries: [
      ...targets.map((target): FleetNodeState => ({ ...target, local: false, state: "pending", error: null })),
      { nodeId: local.id, name: local.name, url: `http://127.0.0.1:${process.env.PORT ?? "8787"}`, local: true, relationshipId: null, state: "pending", error: null },
    ],
  };
  currentFleetRun = run;
  void executeFleetRun(run, release, db, local.id);
  return run;
}

// The scheduler runs inside the coordinator too, and must not race a fleet rollout
// that is currently updating peers — only the fleet's own local step may proceed.

let schedulerStarted = false;
let schedulerTicking = false;

/**
 * What the scheduler does next. A machine that is finishing turns an earlier update interrupted
 * refuses to update, and that refusal says "later", not "broken". It used to count as a failure:
 * the job failed, and a failed job keeps the scheduler away for six hours. A release published
 * while one long turn ran therefore reached the machine half a day late (2026-11-10: the turn
 * ended after forty minutes and the machine would have waited until the morning). So such a
 * refusal starts no job and leaves no backoff, and the scheduler looks again in a few minutes.
 *
 * A failed job whose version this machine runs anyway is no failure either. On 2026-12-12 a push
 * deploy installed 2.368.39 on the homeserver while its own updater was installing the same
 * release; the updater lost the install lock ("Another installation is running", status 11), and
 * its failed job kept the machine on 2.368.39 for six hours while the fix for 2.368.39's broken
 * Settings page and nine more releases came out.
 */
export function scheduledUpdateStep(input: { last: Pick<UpdateJob, "state" | "error" | "updatedAt"> & { targetVersion?: string } | null; now: number; newer: boolean; turnsRecovering: number; automationBusy?: boolean; teamWorkRunning: number; teamWaitedMs: number; releasePublishedAt?: string | null; currentVersion?: string }): "backoff" | "nothing" | "settle" | "wait" | "install" {
  const { last } = input;
  const refusedBusy = last?.state === "failed" && /still finishing \d+ conversation turn/.test(last.error ?? "");
  const reachedAnyway = Boolean(last?.targetVersion && input.currentVersion && compareVersions(last.targetVersion, input.currentVersion) <= 0);
  if (last?.state === "failed" && !refusedBusy && !reachedAnyway && input.now - Date.parse(last.updatedAt) < AUTO_FAILURE_BACKOFF_MS) return "backoff";
  if (!input.newer) return "nothing";
  if (releaseSettlesIn(input.releasePublishedAt, input.now) > 0) return "settle";
  if (input.turnsRecovering > 0 || input.automationBusy) return "wait";
  return input.teamWorkRunning > 0 && input.teamWaitedMs < TEAM_WORK_MAX_WAIT_MS ? "wait" : "install";
}

/**
 * An automatic update installs a release only once it has been out this long. Releases often come
 * in runs as changes are merged one after another, and each install restarts the app, reloads open
 * windows and starts a catch-up: on 2026-12-11 the user's Mac restarted six times between 15:37
 * and 16:02, each restart's first check two minutes later finding the next release. Waiting lets a
 * run end in one restart. The user chose 15 minutes. "Update all nodes" and deploys are not delayed.
 */
const RELEASE_SETTLE_MS = 15 * 60_000;

/** How long until a release published at `publishedAt` has settled; 0 once it has, or when its time is unknown. */
export function releaseSettlesIn(publishedAt: string | null | undefined, now: number): number {
  const published = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  // A clock far behind the release feed never waits longer than one settle period.
  return Number.isFinite(published) ? Math.min(RELEASE_SETTLE_MS, Math.max(0, published + RELEASE_SETTLE_MS - now)) : 0;
}

let busyRecheck: NodeJS.Timeout | undefined;
let settledRecheck: NodeJS.Timeout | undefined;
let teamWaitStartedAt: number | null = null;

type AutomaticUpdatePromptRow = { id: string; deadline: number; postponed: number };

function readAutomaticUpdatePrompt(): AutomaticUpdatePromptRow | undefined {
  return updaterDatabase().prepare("SELECT id, deadline, postponed FROM automatic_update_prompt WHERE slot = 1 AND installed_version = ?")
    .get(appVersion()) as AutomaticUpdatePromptRow | undefined;
}

export function automaticUpdatePrompt(): { id: string; remainingMs: number } | null {
  if (!selfUpdateSupported() || !getAutoUpdate() || fleetInProgress() || activeUpdateJob()) return null;
  const prompt = readAutomaticUpdatePrompt();
  const now = Date.now();
  if (!prompt || prompt.postponed || prompt.deadline <= now) return null;
  return { id: prompt.id, remainingMs: prompt.deadline - now };
}

export function answerAutomaticUpdatePrompt(id: string, postponeHours: 0 | 1 | 4 | 24): void {
  if (automaticUpdatePrompt()?.id !== id) throw new UpdateRefusalError("This automatic update notice is no longer pending");
  const deadline = Date.now() + postponeHours * HOUR_MS;
  updaterDatabase().prepare("UPDATE automatic_update_prompt SET deadline = ?, postponed = 1 WHERE slot = 1 AND id = ?").run(deadline, id);
  scheduleUpdateRecheck(postponeHours * HOUR_MS);
}

function scheduleUpdateRecheck(delay: number): void {
  if (settledRecheck) clearTimeout(settledRecheck);
  settledRecheck = setTimeout(() => {
    settledRecheck = undefined;
    if (schedulerTicking) {
      scheduleUpdateRecheck(1_000);
      return;
    }
    scheduledCheck?.();
  }, delay);
  settledRecheck.unref();
}

export async function scheduledTick(): Promise<void> {
  reconcileUpdateJobs();
  if (fleetInProgress()) return;
  if (!getAutoUpdate() || !selfUpdateSupported() || activeUpdateJob()) return;
  const last = lastJob();
  if (scheduledUpdateStep({ last, now: Date.now(), newer: true, turnsRecovering: 0, teamWorkRunning: 0, teamWaitedMs: 0, currentVersion: appVersion() }) === "backoff") return;
  const { release, error } = await checkForLatestRelease(true);
  const newer = !error && Boolean(release) && compareVersions(release!.version, appVersion()) > 0;
  const { listPendingUpdateRecoveries } = await import("./update-recovery.js");
  const turnsRecovering = newer ? (await listPendingUpdateRecoveries()).length : 0;
  const { runningTeamWorkCount } = await import("./assistant-teams/assignments.js");
  const teamWorkRunning = newer && !turnsRecovering ? await runningTeamWorkCount() : 0;
  if (!getAutoUpdate() || fleetInProgress() || activeUpdateJob()) return;
  const now = Date.now();
  if (teamWorkRunning) teamWaitStartedAt ??= now; else teamWaitStartedAt = null;
  const step = scheduledUpdateStep({ last, now, newer, turnsRecovering, automationBusy: newer && automationBlocksUpdate(), teamWorkRunning, teamWaitedMs: teamWaitStartedAt === null ? 0 : now - teamWaitStartedAt, releasePublishedAt: release?.publishedAt, currentVersion: appVersion() });
  const prompt = readAutomaticUpdatePrompt();
  if (step !== "install" && prompt && !prompt.postponed) {
    updaterDatabase().prepare("DELETE FROM automatic_update_prompt WHERE slot = 1 AND id = ?").run(prompt.id);
  }
  if (step === "install") {
    const deadline = prompt ? prompt.deadline : now + UPDATE_WARNING_MS;
    if (!prompt) {
      updaterDatabase().prepare("INSERT OR REPLACE INTO automatic_update_prompt (slot, id, installed_version, deadline) VALUES (1, ?, ?, ?)")
        .run(randomUUID(), appVersion(), deadline);
    }
    if (deadline > now) {
      scheduleUpdateRecheck(deadline - now);
      return;
    }
    teamWaitStartedAt = null;
    installLocalRelease(release!);
  } else if (step === "settle") {
    // Looks again when this release has settled; a newer one seen then waits its own turn.
    scheduleUpdateRecheck(releaseSettlesIn(release!.publishedAt, now) + 5_000);
  }
  else if (step === "wait" && !busyRecheck) {
    busyRecheck = setTimeout(() => { busyRecheck = undefined; scheduledCheck?.(); }, BUSY_RECHECK_MS);
    busyRecheck.unref?.();
  }
}

let scheduledCheck: (() => void) | undefined;

export function startUpdateScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = (): void => {
    if (schedulerTicking) return;
    schedulerTicking = true;
    void scheduledTick().catch((error) => console.warn("Automatic update check failed", error)).finally(() => { schedulerTicking = false; });
  };
  scheduledCheck = tick;
  setTimeout(tick, 2 * 60_000).unref();
  setInterval(tick, AUTO_CHECK_INTERVAL_MS).unref();
}
