import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { isInternalSession } from "./internal-sessions.js";
import { titleCase } from "./session-title.js";
import { projectConversationAuthors } from "./message-authors.js";
import { projectQueuedAuthors } from "./prompt-queue.js";
import { sessionClassificationOverrides, sessionColorOverrides, sessionDoneOverrides, sessionFeedbackOverrides, sessionTitleOverrides } from "./names.js";
import { privateConversationVisible } from "./conversation-privacy.js";
import { actingAccount } from "./account-context.js";
import { confinedToRuntime, currentRuntime } from "./account-runtime.js";
import { clusterV2Database } from "./cluster-v2-store.js";
import { conversationDraftPath, deletedConversationKeys, getConversationRecord, listConversationRecords, listConversationSegments, parseConversationDraftPath, type ConversationRecord } from "./conversation-records.js";
import { listDiscoveredHarnesses, resolveHarnessForSessionPath } from "./harnesses/registry.js";
import type { HarnessAdapter, HarnessProject } from "./harnesses/contract.js";
import type { HarnessModel, HarnessRuntime } from "./harnesses/runtime.js";
import type { HarnessId, SessionSummary } from "./types.js";
import { conversationUsage, usageTotals } from "./usage-ledger.js";
import { scheduleUsageIngest } from "./usage-ingest.js";
import { sessionListingChanged } from "./session-listing-revisions.js";
import { forgetListingFacts } from "./listing-facts.js";
import { autoRespondListing } from "./conversation-auto-respond.js";
import { measureOperation } from "./server/performance-diagnostics.js";
import { isRetiredModel } from "./retired-models.js";

export { defineHarness } from "./harnesses/contract.js";
export type { HarnessAdapter, HarnessProject } from "./harnesses/contract.js";

interface CatalogEntry {
  project: HarnessProject;
  harnessId: HarnessId;
  sessions: Promise<SessionSummary[]>;
}

/** Kept summaries of one agent's transcripts outside a project's scopes; see HarnessSessionCatalog.outside. */
interface OutsideEntry {
  projectId: string;
  readAt: number;
  /** The transcript each conversation id was summarized from, resolved. An id missing here is summarized again. */
  summarized: Map<string, string>;
  sessions: Promise<SessionSummary[]>;
}

/*
 * One listing asks for a project's key about three times per agent. Resolving and sorting a busy project's hundreds of
 * paths and thousands of record ids each time took 1.6 s of every 30 s on the Mac's main thread (2026-12-12). The part
 * that does not depend on the agent is kept per project description, and worked out again when one of its fields is
 * replaced. `scoped: false` leaves out the ids and files a scope includes (the catalog's outside summaries).
 */
const keptKeyParts = new WeakMap<object, { from: unknown[]; scoped?: string; unscoped?: string }>();
function projectKeyPart(project: HarnessProject, scoped: boolean): string {
  const paths = [project.path, project.macPath, ...(project.locations ?? []).map((location) => location.path), ...(project.additionalPaths ?? [])]
    .filter((value): value is string => Boolean(value))
    .map((value) => path.resolve(value));
  const included = scoped
    ? [project.includedSessionPaths, project.includedSessionIds, project.recordSessionIds].map((values) => JSON.stringify([...new Set(values ?? [])].sort()))
    : ["[]", "[]", "[]"];
  return `${project.historyDays ?? 0}:${project.includeUnstarted ? 1 : 0}:${JSON.stringify([...new Set(paths)].sort())}:${included.join(":")}`;
}
function projectCacheKey(project: HarnessProject, harnessId: HarnessId, scoped = true): string {
  const from = [project.historyDays, project.includeUnstarted, project.path, project.macPath, project.locations, project.additionalPaths, project.includedSessionPaths, project.includedSessionIds, project.recordSessionIds];
  let kept = keptKeyParts.get(project);
  if (!kept || kept.from.some((value, index) => value !== from[index])) keptKeyParts.set(project, kept = { from });
  const part = scoped ? kept.scoped ??= projectKeyPart(project, true) : kept.unscoped ??= projectKeyPart(project, false);
  return `${project.id}:${harnessId}:${part}`;
}

/**
 * A project is listed in several scopes at once: a viewer's list with their pins and recents,
 * internal runs with none, a peer asking for every transcript, a chat being opened. Each scope
 * keeps its own answer. With one answer per project those callers evicted each other, and every
 * switch read the project's transcripts from disk again.
 */
const SCOPES_PER_PROJECT = 6;
/** How long the answer of a walk over a transcript root serves the opens that follow it. */
export const RECOVERY_WALK_KEPT_MS = 5_000;
/**
 * How long kept summaries of transcripts outside a project's scopes are trusted without a report that one changed.
 * A writer that reports nothing (refreshHarnessSessions) is seen at most this late.
 */
export const OUTSIDE_SUMMARIES_KEPT_MS = 5 * 60_000;
const OUTSIDE_ENTRIES = 64;

export class HarnessSessionCatalog<TAdapters extends readonly HarnessAdapter[]> {
  private entries = new Map<string, CatalogEntry>();

  constructor(private readonly adapters: TAdapters) {
    const ids = adapters.map((adapter) => adapter.id);
    if (new Set(ids).size !== ids.length) throw new Error("Harness IDs must be unique");
  }

  async list(project: HarnessProject): Promise<SessionSummary[]> {
    const groups = await Promise.all(this.adapters.map((adapter) => this.listAdapter(adapter, project)));
    return groups.flat();
  }

  async find(requested: HarnessProject, harnessId: HarnessId, sessionPath: string, sessionId: string): Promise<SessionSummary | undefined> {
    const adapter = this.adapters.find((candidate) => candidate.id === harnessId);
    if (!adapter) throw new Error(`No harness registered for conversation engine: ${harnessId}`);
    // A transcript holding only the automatic start command is hidden from lists. It is still
    // the conversation being opened, or its socket could never reconnect before the first prompt.
    const project = { ...requested, includeUnstarted: true };
    // A node without the transcript lists the conversation as a draft and names it that way.
    if (parseConversationDraftPath(sessionPath)) return this.recoverById(adapter, project, sessionId);
    const prefix = `${harnessId}:`;
    let transcriptPath = path.resolve(sessionPath.startsWith(prefix) ? sessionPath.slice(prefix.length) : sessionPath);
    if (!adapter.paths.ownsTranscript(transcriptPath)) {
      if (!adapter.paths.localize) return undefined;
      try {
        const localized = adapter.paths.localize(sessionPath, os.homedir());
        transcriptPath = path.resolve(localized.startsWith(prefix) ? localized.slice(prefix.length) : localized);
      } catch {
        return undefined;
      }
      if (!adapter.paths.ownsTranscript(transcriptPath)) return this.recoverById(adapter, project, sessionId);
    }
    const sessions = await adapter.sessions.refresh(project, [], [transcriptPath]);
    return sessions.length ? sessions.find((session) => session.id === sessionId) : this.recoverById(adapter, project, sessionId);
  }

  /**
   * Every transcript under an adapter's root, by conversation id. A conversation opened by an
   * id the lists do not hold (its transcript is on another machine, or not written yet) was
   * looked for by walking the whole root, once per open: on the homeserver ten opens a minute
   * each walked it, 18 to 130 seconds apiece on a busy loop, and pages retried meanwhile
   * (2026-11-27). Opens arriving during a walk share it, and its answer is kept for
   * RECOVERY_WALK_KEPT_MS, so a transcript written during a walk is found by the next one.
   */
  private walks = new Map<string, { files: Promise<Map<string, string[]>>; finishedAt?: number }>();
  private transcriptsById(adapter: HarnessAdapter): Promise<Map<string, string[]>> {
    const root = adapter.sync.transcriptRoot();
    const key = `${adapter.id}\n${root}`;
    const kept = this.walks.get(key);
    if (kept && (kept.finishedAt === undefined || Date.now() - kept.finishedAt < RECOVERY_WALK_KEPT_MS)) return kept.files;
    const walk: { files: Promise<Map<string, string[]>>; finishedAt?: number } = { files: (async () => {
      const byId = new Map<string, string[]>();
      let entries;
      try { entries = await readdir(root, { recursive: true, withFileTypes: true }); }
      catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return byId;
        throw error;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const file = path.join(entry.parentPath, entry.name);
        if (!adapter.paths.ownsTranscript(file)) continue;
        const id = adapter.paths.sessionId(adapter.paths.ownsSession(file) ? file : `${adapter.id}:${file}`);
        if (id === undefined) continue;
        const files = byId.get(id);
        if (files) files.push(file); else byId.set(id, [file]);
      }
      return byId;
    })() };
    this.walks.set(key, walk);
    // A failed walk is not kept: the next open tries again.
    walk.files.then(() => { walk.finishedAt = Date.now(); }, () => { if (this.walks.get(key) === walk) this.walks.delete(key); });
    return walk.files;
  }

  private async recoverById(adapter: HarnessAdapter, project: HarnessProject, sessionId: string): Promise<SessionSummary | undefined> {
    const files = (await this.transcriptsById(adapter)).get(sessionId) ?? [];
    if (!files.length) return undefined;
    const sessions = await adapter.sessions.refresh(project, [], files);
    return sessions.find((session) => session.id === sessionId);
  }

  async refresh(projectId: string, changedFiles: string[]): Promise<void> {
    // A transcript the watcher reports may be the one an open is looking for.
    if (changedFiles.length) this.walks.clear();
    for (const known of this.offered.values()) for (const file of changedFiles) known.delete(file);
    const changed = new Set(changedFiles.map((file) => path.resolve(file)));
    for (const [key, entry] of this.outsideEntries) {
      if (entry.projectId !== projectId) continue;
      if (!changed.size) { this.outsideEntries.delete(key); continue; }
      for (const [id, file] of entry.summarized) if (changed.has(file)) entry.summarized.delete(id);
    }
    let entries = [...this.entries.entries()].filter(([, entry]) => entry.project.id === projectId);
    if (!changedFiles.length) {
      // A refresh that names no files rescans each scope it touches. Only the scope listed last
      // is rescanned now; the others are dropped and listed again when they are asked for.
      const latest = new Map(entries.map(([key, entry]) => [entry.harnessId, key]));
      for (const [key, entry] of entries) if (latest.get(entry.harnessId) !== key) this.entries.delete(key);
      entries = entries.filter(([key, entry]) => latest.get(entry.harnessId) === key);
    }
    await Promise.all(entries.map(async ([key, entry]) => {
      const adapter = this.adapters.find((candidate) => candidate.id === entry.harnessId);
      if (!adapter) return;
      const ownedFiles = changedFiles.filter(adapter.paths.ownsTranscript);
      if (changedFiles.length && !ownedFiles.length) return;
      try {
        entry.sessions = entry.sessions.then((sessions) => adapter.sessions.refresh(entry.project, sessions, ownedFiles));
        await entry.sessions;
      } catch (error) {
        if (this.entries.get(key) === entry) this.entries.delete(key);
        throw error;
      }
    }));
  }

  clear(projectId?: string): void {
    this.walks.clear();
    if (!projectId) { this.entries.clear(); this.offered.clear(); this.outsideEntries.clear(); return; }
    this.offered.delete(projectId);
    for (const [key, entry] of this.outsideEntries) if (entry.projectId === projectId) this.outsideEntries.delete(key);
    for (const [key, entry] of this.entries) if (entry.project.id === projectId) this.entries.delete(key);
  }

  /**
   * Transcripts a project's records name that its kept scopes did not list, by project. One still left out after
   * it was offered lies outside every scope (a twin's transcript keeps the folder it was written in), and offering
   * it again cannot add it. On 2026-12-10 the Contigos project's listings each offered about 1,000 such
   * transcripts, and checking them against every scope took a tenth of the Mac's CPU. A transcript is offered again
   * once it is reported changed or the project's catalog is cleared.
   */
  private offered = new Map<string, Set<string>>();
  async offer(projectId: string, files: string[]): Promise<void> {
    let known = this.offered.get(projectId);
    const fresh = known ? files.filter((file) => !known!.has(file)) : files;
    if (!fresh.length) return;
    await this.refresh(projectId, fresh);
    if (!known) this.offered.set(projectId, known = new Set());
    for (const file of fresh) known.add(file);
  }

  /**
   * Summaries of one agent's transcripts that a project's records name outside every scope it lists: a twin's
   * transcript keeps the folder it was written in, and Pi's flat folder holds every project's. Every listing summarized
   * all of them again. On 2026-12-11 the Mac's listings made about 180,000 file calls in 40 seconds, most of them
   * checking these, about a thousand per listing of a busy project. They are kept like the scopes' own: a transcript is
   * summarized again once it is reported changed (refresh), when a record names it for the first time or names
   * another file, once the project's catalog is cleared, or after OUTSIDE_SUMMARIES_KEPT_MS.
   * Answers only for the ids given, whatever the agent's refresh returns.
   */
  async outside(adapter: HarnessAdapter, project: HarnessProject, transcripts: Array<{ id: string; file: string }>): Promise<SessionSummary[]> {
    // Each transcript is summarized with its own id included, so the ids a scope includes do not change its summary.
    const key = projectCacheKey(project, adapter.id, false);
    const wanted = new Map(transcripts.map(({ id, file }) => [id, path.resolve(file)]));
    const files = new Map(transcripts.map(({ id, file }) => [id, file]));
    let entry = this.outsideEntries.get(key);
    if (entry && Date.now() - entry.readAt >= OUTSIDE_SUMMARIES_KEPT_MS) entry = undefined;
    if (!entry) entry = { projectId: project.id, readAt: Date.now(), summarized: new Map(), sessions: Promise.resolve([]) };
    // Map order is use order, so the entry used longest ago is the one evicted.
    this.outsideEntries.delete(key);
    this.outsideEntries.set(key, entry);
    for (const old of this.outsideEntries.keys()) if (this.outsideEntries.size > OUTSIDE_ENTRIES) this.outsideEntries.delete(old); else break;
    const summarized = entry.summarized;
    const fresh = [...wanted].filter(([id, file]) => summarized.get(id) !== file).map(([id]) => id);
    if (fresh.length || [...summarized.keys()].some((id) => !wanted.has(id))) {
      const current = entry;
      const freshIds = new Set(fresh);
      current.summarized = new Map(wanted);
      // Chained on the kept answer, so a refresh that failed fails the ones after it too instead of leaving its ids out.
      current.sessions = current.sessions.then((kept) => {
        const retained = kept.filter((session) => wanted.has(session.id) && !freshIds.has(session.id));
        return fresh.length ? adapter.sessions.refresh(project, retained, fresh.map((id) => files.get(id)!)) : retained;
      });
      current.sessions.catch(() => { if (this.outsideEntries.get(key) === current) this.outsideEntries.delete(key); });
    }
    return (await entry.sessions).filter((session) => wanted.has(session.id));
  }

  private outsideEntries = new Map<string, OutsideEntry>();

  private async listAdapter(adapter: HarnessAdapter, project: HarnessProject): Promise<SessionSummary[]> {
    const key = projectCacheKey(project, adapter.id);
    const cached = this.entries.get(key);
    if (cached) {
      // Map order is use order, so the scope listed longest ago is the one evicted.
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.sessions;
    }
    const scopes = [...this.entries].filter(([, entry]) => entry.project.id === project.id && entry.harnessId === adapter.id);
    for (const [cachedKey] of scopes.slice(0, Math.max(0, scopes.length - SCOPES_PER_PROJECT + 1))) this.entries.delete(cachedKey);
    const sessions = adapter.sessions.list(project);
    const entry = { project, harnessId: adapter.id, sessions };
    this.entries.set(key, entry);
    sessions.catch(() => { if (this.entries.get(key) === entry) this.entries.delete(key); });
    return sessions;
  }
}

const adapters = listDiscoveredHarnesses();
const sessionCatalog = new HarnessSessionCatalog(adapters);

export function listHarnesses(): HarnessAdapter[] {
  return [...adapters];
}

export function getHarness(id: HarnessId): HarnessAdapter {
  const adapter = adapters.find((candidate) => candidate.id === id);
  if (!adapter) throw new Error(`No harness registered for conversation engine: ${id}`);
  return adapter;
}

const runtimePromises = new Map<HarnessId, Promise<HarnessRuntime>>();

export async function getHarnessRuntime(id: HarnessId): Promise<HarnessRuntime> {
  const existing = runtimePromises.get(id);
  if (existing) return existing;
  const adapter = getHarness(id);
  if (!adapter.runtime) throw new Error(`${adapter.label} does not support execution`);
  // Every model run a session starts passes the spend budgets first.
  const pending = adapter.runtime().then(async (runtime) => (await import("./server/aidlc-versions.js")).followAidlc((await import("./budget-guard.js")).guardRuntime((await import("./harnesses/current-models.js")).keepModelsCurrent(runtime)), id));
  runtimePromises.set(id, pending);
  try {
    return await pending;
  } catch (error) {
    runtimePromises.delete(id);
    throw error;
  }
}

/** The models a harness lists on this node, read from its harness file. */
export async function listHarnessModels(id: HarnessId): Promise<HarnessModel[]> {
  const adapter = getHarness(id);
  const models = adapter.models;
  if (!models) throw new Error(`${adapter.label} does not list models`);
  return measureOperation(`harness.models.${id}`, async () =>
    (await models()).filter((model) => !isRetiredModel(model.provider, model.id)));
}

export function harnessForProvider(provider: string): HarnessAdapter {
  const fixed = adapters.find((adapter) => adapter.configuration?.fixedProvider === provider);
  if (fixed) return fixed;
  const configurable = adapters.filter((adapter) => adapter.configuration && !adapter.configuration.fixedProvider);
  if (configurable.length === 1) return configurable[0];
  if (!configurable.length) throw new Error(`No harness registered for provider: ${provider}`);
  throw new Error(`Provider matches multiple configurable harnesses: ${provider}`);
}

export function harnessForSessionPath(sessionPath: string): HarnessAdapter {
  return resolveHarnessForSessionPath(adapters, sessionPath);
}

export function refreshHarnessSessions(projectId: string, changedFiles: string[]): Promise<void> {
  // A refresh naming no file reads its scopes again, so nothing kept may answer it.
  forgetListingFacts(changedFiles.length ? changedFiles : undefined);
  forgetTranscriptFiles(projectId, changedFiles);
  // Marked once the catalog holds the change, so a listing computed meanwhile is not kept as current.
  return sessionCatalog.refresh(projectId, changedFiles).finally(() => sessionListingChanged(projectId));
}

export function findHarnessSession(project: HarnessProject, harnessId: HarnessId, sessionPath: string, sessionId: string): Promise<SessionSummary | undefined> {
  return sessionCatalog.find(project, harnessId, sessionPath, sessionId);
}

export function clearHarnessSessionCache(projectId?: string): void {
  forgetListingFacts();
  sessionCatalog.clear(projectId);
  forgetTranscriptFiles(projectId);
  sessionListingChanged(projectId);
}

function transcriptName(sessionPath: string): string {
  return sessionPath.replace(/\\/g, "/").split("/").at(-1) ?? sessionPath;
}

export function orderSessionFamilies(sessions: SessionSummary[], rootLimit = Infinity): SessionSummary[] {
  const byPath = new Map(sessions.map((session) => [session.path, session]));
  const byName = new Map(sessions.map((session) => [transcriptName(session.path), session]));
  const parentOf = (session: SessionSummary): SessionSummary | undefined => {
    if (!session.parentSessionPath) return undefined;
    const parent = byPath.get(session.parentSessionPath) ?? byName.get(transcriptName(session.parentSessionPath));
    return parent?.path === session.path ? undefined : parent;
  };
  const children = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const parent = parentOf(session);
    if (parent) children.set(parent.path, [...(children.get(parent.path) ?? []), session]);
  }
  // Sets, not scans of the lists being built: a project lists thousands of transcripts, and every list and open
  // ordered them (2.9% of the homeserver's CPU on 2026-12-09).
  const roots: SessionSummary[] = [];
  const rootPaths = new Set<string>();
  for (const session of sessions) {
    let root = session;
    const ancestry = new Set([session.path]);
    let parent = parentOf(root);
    while (parent && !ancestry.has(parent.path)) {
      root = parent;
      ancestry.add(root.path);
      parent = parentOf(root);
    }
    if (!rootPaths.has(root.path)) { rootPaths.add(root.path); roots.push(root); }
  }
  const ordered: SessionSummary[] = [];
  const appended = new Set<SessionSummary>();
  const append = (session: SessionSummary): void => {
    if (appended.has(session)) return;
    appended.add(session);
    ordered.push(session);
    for (const child of children.get(session.path) ?? []) append(child);
  };
  // Scheduled and webhook runs stay hidden until the reader asks for them, so they draw on their
  // own allowance; an hourly task or a busy webhook would otherwise push every other conversation out.
  const kept = { ordinary: 0, scheduled: 0 };
  for (const root of roots) {
    if (kept[root.cronTaskId || (root.webhookHistory && !root.webhookHistory.assistant) ? "scheduled" : "ordinary"]++ < rootLimit) append(root);
  }
  return ordered;
}

function adapterFor(engine: HarnessId): HarnessAdapter {
  const adapter = adapters.find((candidate) => candidate.id === engine);
  if (!adapter) throw new Error(`No harness registered for conversation engine: ${engine}`);
  return adapter;
}

interface TranscriptFiles {
  projectId: string;
  harnessId: HarnessId;
  readAt: number;
  files: Promise<{ bySessionId: Map<string, string>; paths: Set<string> }>;
}

/**
 * Where a project's transcripts are, per harness, kept between listings. A listing reads it
 * whenever a recorded conversation has no transcript in the catalog, and some always have none
 * here: drafts, and conversations whose transcript stays on another machine. On 2026-11-21
 * Contigos had 400–600 such records and Joint Bob 20–50, so every listing walked the transcript
 * folders of every worktree again (Joint Bob has 124), which kept the Mac's server busy and made
 * opening a conversation wait 10 s and more. A kept answer is read again when a transcript it
 * does not hold is reported, when the project's cache is cleared, or after a minute.
 */
const TRANSCRIPT_FILES_KEPT_MS = 60_000;
const transcriptFileListings = new Map<string, TranscriptFiles>();

/** Sync keeps the sender's relative filename, even for a folder no longer registered on either machine. */
async function addReceivedTranscriptPaths(projectId: string, adapter: HarnessAdapter, bySessionId: Map<string, string>): Promise<void> {
  const db = await clusterV2Database();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='cluster_v2_transcript_receipts'").get()) return;
  const rows = db.prepare("SELECT DISTINCT session_id, path FROM cluster_v2_transcript_receipts WHERE project_id=? AND engine=? ORDER BY path")
    .all(projectId, adapter.id) as Array<{ session_id: string; path: string }>;
  const candidates = rows.filter((row) => !bySessionId.has(row.session_id) && adapter.paths.ownsTranscript(row.path)
    && (adapter.paths.sessionId(row.path) ?? adapter.paths.sessionId(`${adapter.id}:${row.path}`)) === row.session_id);
  if (!candidates.length) return;
  const root = await realpath(adapter.sync.transcriptRoot()).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!root || !confinedToRuntime(currentRuntime(), root)) return;
  for (const row of candidates) {
    if (bySessionId.has(row.session_id)) continue;
    try {
      const info = await lstat(row.path);
      if (!info.isFile()) continue;
      const relative = path.relative(root, await realpath(row.path));
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      bySessionId.set(row.session_id, row.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    }
  }
}

/** A project's transcripts of one harness by session id, from directory listings and sync receipts. */
async function transcriptFilesById(project: HarnessProject, engine: HarnessId): Promise<Map<string, string>> {
  const key = projectCacheKey(project, engine);
  const now = Date.now();
  const kept = transcriptFileListings.get(key);
  if (kept && now - kept.readAt < TRANSCRIPT_FILES_KEPT_MS) return (await kept.files).bySessionId;
  for (const [candidate, entry] of transcriptFileListings) if (now - entry.readAt >= TRANSCRIPT_FILES_KEPT_MS) transcriptFileListings.delete(candidate);
  const adapter = adapterFor(engine);
  const files = adapter.sessions.files(project).then(async (filePaths) => {
    const bySessionId = new Map<string, string>();
    for (const filePath of filePaths) {
      const sessionId = adapter.paths.sessionId(filePath) ?? adapter.paths.sessionId(`${adapter.id}:${filePath}`);
      if (sessionId) bySessionId.set(sessionId, filePath);
    }
    await addReceivedTranscriptPaths(project.id, adapter, bySessionId);
    return { bySessionId, paths: new Set([...filePaths, ...bySessionId.values()].map((filePath) => path.resolve(filePath))) };
  });
  const entry: TranscriptFiles = { projectId: project.id, harnessId: engine, readAt: now, files };
  transcriptFileListings.set(key, entry);
  files.catch(() => { if (transcriptFileListings.get(key) === entry) transcriptFileListings.delete(key); });
  return (await files).bySessionId;
}

/**
 * Drops kept transcript listings: all of a project's (or every project's) when no files are
 * named, otherwise those missing one of the named transcripts. A transcript that changed but
 * was already listed leaves its listing as it is, so a running conversation does not empty it.
 */
function forgetTranscriptFiles(projectId?: string, changedFiles: string[] = []): void {
  for (const [key, entry] of transcriptFileListings) {
    if (projectId && entry.projectId !== projectId) continue;
    if (!changedFiles.length) { transcriptFileListings.delete(key); continue; }
    const adapter = adapters.find((candidate) => candidate.id === entry.harnessId);
    const owned = adapter ? changedFiles.filter((file) => adapter.paths.ownsTranscript(file)).map((file) => path.resolve(file)) : [];
    if (!owned.length) continue;
    // Checked once the listing is read, so one still being read when the file appeared is dropped too.
    void entry.files.then(({ paths }) => {
      if (owned.some((file) => !paths.has(file)) && transcriptFileListings.get(key) === entry) transcriptFileListings.delete(key);
    }, () => undefined);
  }
}

/** Joint Bob's own fields for a transcript, kept on its conversation record. */
function applyConversationRecord(session: SessionSummary, record: ConversationRecord | undefined): void {
  if (record?.cronTaskId) session.cronTaskId = record.cronTaskId;
  if (record?.webhookHistory) session.webhookHistory = record.webhookHistory;
  if (record?.silentReviewFrom) session.silentReviewFrom = record.silentReviewFrom;
  if (record?.silentReviewUntil) session.silentReviewUntil = record.silentReviewUntil;
}

/** A recorded conversation with no transcript on this node lists as a draft. */
function recordedDraft(record: ConversationRecord, overrides: Record<string, string>): SessionSummary {
  const adapter = adapterFor(record.engine);
  return {
    id: record.sessionId,
    path: conversationDraftPath(record.engine, record.sessionId),
    harnessId: record.engine,
    agentId: record.engine,
    agentLabel: adapter.label,
    title: overrides[record.sessionId] ?? `New ${adapter.label} conversation`,
    createdAt: record.createdAt,
    updatedAt: record.createdAt,
    activityAt: record.createdAt,
    draft: true,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    ...(record.cronTaskId ? { cronTaskId: record.cronTaskId } : {}),
    ...(record.webhookHistory ? { webhookHistory: record.webhookHistory } : {}),
    ...(record.silentReviewFrom ? { silentReviewFrom: record.silentReviewFrom } : {}),
    ...(record.silentReviewUntil ? { silentReviewUntil: record.silentReviewUntil } : {}),
  };
}

interface ConversationLabels {
  overrides: Record<string, string>;
  colors: Awaited<ReturnType<typeof sessionColorOverrides>>;
  classifications: Record<string, string>;
  doneMarks: Record<string, string>;
  feedback: Awaited<ReturnType<typeof sessionFeedbackOverrides>>;
  autoResponders: Awaited<ReturnType<typeof autoRespondListing>>;
  authors: Map<string, string[]>;
}

function conversationLabels(projectId: string): Promise<ConversationLabels> {
  return Promise.all([sessionTitleOverrides(), sessionColorOverrides(), sessionClassificationOverrides(), sessionDoneOverrides(), autoRespondListing(projectId), sessionFeedbackOverrides()])
    .then(([overrides, colors, classifications, doneMarks, autoResponders, feedback]) => ({ overrides, colors, classifications, doneMarks, autoResponders, feedback, authors: conversationAuthorIds(projectId) }));
}

/** Everyone who wrote in each conversation: recorded messages and messages still waiting to start. */
function conversationAuthorIds(projectId: string): Map<string, string[]> {
  const authors = projectConversationAuthors(projectId);
  for (const [conversationId, queued] of projectQueuedAuthors(projectId)) authors.set(conversationId, [...new Set([...authors.get(conversationId) ?? [], ...queued])]);
  return authors;
}

/**
 * A harness switch continues one logical conversation: its segments group into one row,
 * faced by the newest segment. A single session groups as itself.
 */
function groupConversation(conversationId: string, segments: Array<{ session: SessionSummary; segmentIndex: number }>, labels: ConversationLabels): SessionSummary {
  const { overrides, colors, classifications, doneMarks, autoResponders } = labels;
  segments.sort((left, right) => left.segmentIndex - right.segmentIndex || (left.session.updatedAt ?? "").localeCompare(right.session.updatedAt ?? ""));
  const face = segments.at(-1)!.session;
  const webhookHistory = segments.map(({ session }) => session.webhookHistory).filter(item => item !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const firstLive = segments.map((segment) => segment.session).find((session) => !session.draft);
  const createdAt = segments.map((segment) => segment.session.createdAt).filter(Boolean).sort().at(0);
  const segmentViews = segments.length > 1
    ? segments.map((segment) => ({ engine: segment.session.harnessId, sessionId: segment.session.id, path: segment.session.path, ...(segment.session.draft ? { draft: true } : {}) }))
    : undefined;
  const generatedTitle = segments.length > 1 ? firstLive?.title ?? face.title : face.title;
  return {
    ...face,
    conversationId,
    ...(segments.some(({ session }) => session.cronTaskId) ? { cronTaskId: segments.find(({ session }) => session.cronTaskId)!.session.cronTaskId } : {}),
    ...(webhookHistory ? { webhookHistory } : {}),
    ...(segmentViews ? { segments: segmentViews } : {}),
    // A switched conversation keeps the title of its first real segment; a fresh
    // segment's own title may be derived from the handoff envelope.
    title: overrides[conversationId] ?? generatedTitle,
    // The list shows every title in title case; the stored title stays exactly as named.
    displayTitle: titleCase(overrides[conversationId] ?? generatedTitle),
    ...(colors[conversationId] ? { color: colors[conversationId] } : {}),
    ...(classifications[conversationId] ? { classification: classifications[conversationId] } : {}),
    ...(doneMarks[conversationId] ? { doneAt: doneMarks[conversationId] } : {}),
    ...(labels.feedback[conversationId] ? { feedback: labels.feedback[conversationId] } : {}),
    ...(labels.authors.has(conversationId) ? { authorIds: labels.authors.get(conversationId) } : {}),
    ...(autoResponders[conversationId] ? { autoRespond: autoResponders[conversationId] } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

/**
 * One switched conversation, found from its own records the way a listing would show it:
 * the opened segment is read from its path, every other segment from its transcript alone,
 * located by session id in the project's transcript folders. Opening one used to list the
 * whole project for this: 0.5 s on a quiet Mac, 22 s on a loaded one (2026-11-02). Returns
 * undefined when the opened segment has no transcript here, so the caller can still list.
 */
export async function findConversation(project: HarnessProject, opened: { engine: HarnessId; sessionPath: string; sessionId: string }, conversationId: string): Promise<SessionSummary | undefined> {
  const [labels, records, openedSession] = await Promise.all([
    conversationLabels(project.id),
    listConversationSegments(project.id, conversationId),
    getConversationRecord(project.id, opened.engine, opened.sessionId).then(record => sessionCatalog.find(
      record ? withRecordedSessions(project, [`${opened.engine}:${opened.sessionId}`]) : project, opened.engine, opened.sessionPath, opened.sessionId)),
  ]);
  if (!openedSession || !privateConversationVisible(conversationId)) return undefined;
  const isOpened = (record: ConversationRecord) => record.engine === opened.engine && record.sessionId === opened.sessionId;
  const others = records.filter((record) => !isOpened(record) && !isInternalSession(record.sessionId));
  const filesByEngine = new Map(await Promise.all([...new Set(others.map((record) => record.engine))]
    .map(async (engine) => [engine, await transcriptFilesById(project, engine)] as const)));
  const segments: Array<{ session: SessionSummary; segmentIndex: number }> = [];
  const seen = new Set<string>();
  for (const record of records) {
    let session: SessionSummary | undefined;
    if (isOpened(record)) session = openedSession;
    else if (isInternalSession(record.sessionId)) continue;
    else {
      const file = filesByEngine.get(record.engine)?.get(record.sessionId);
      // A transcript the harness leaves out (an unstarted one) stays out of the group, as in a listing.
      if (file) session = (await adapterFor(record.engine).sessions.refresh(withRecordedSessions(project, [`${record.engine}:${record.sessionId}`]), [], [file])).find((candidate) => candidate.id === record.sessionId);
      else session = recordedDraft(record, labels.overrides);
    }
    if (!session || !session.path || seen.has(session.path) || isInternalSession(session.id, session.firstMessage) && !isOpened(record)) continue;
    seen.add(session.path);
    applyConversationRecord(session, record);
    segments.push({ session, segmentIndex: record.segmentIndex ?? 0 });
  }
  return groupConversation(conversationId, segments, labels);
}

/** Lists every registered harness through the shared catalog, then applies Joint Bob metadata. */
/**
 * One conversation by its id, as an open needs it: its transcript, found through the project's kept index of transcript
 * files, or its record as a draft when this node has no transcript yet. Opens by id (Bob's prompts, conversation waits,
 * auto reply, a page reconnecting) listed the whole project first. On 2026-12-09 that was about 55 opens a minute on
 * the homeserver, 0.4 to 3 s each and 13% of its CPU, a sixth of them then walking every transcript on the machine; on
 * the Mac the pages reconnecting after a restart waited 16 to 33 s. Undefined leaves the open to that listing, as before.
 */
export async function findSessionById(project: HarnessProject, engine: HarnessId, sessionId: string): Promise<SessionSummary | undefined> {
  if (isInternalSession(sessionId)) return undefined;
  const [record, files] = await Promise.all([getConversationRecord(project.id, engine, sessionId), transcriptFilesById(project, engine)]);
  const conversationId = record?.conversationId ?? sessionId;
  const segments = record ? await listConversationSegments(project.id, conversationId) : [];
  const switched = segments.length > 1;
  const file = files.get(sessionId);
  if (file && switched) return findConversation(project, { engine, sessionPath: file, sessionId }, conversationId);
  if (file) {
    // As the catalog's find: a transcript holding only the automatic start command is still the conversation opened.
    const scope = record ? withRecordedSessions(project, [`${engine}:${sessionId}`]) : project;
    const session = (await adapterFor(engine).sessions.refresh({ ...scope, includeUnstarted: true }, [], [file])).find((candidate) => candidate.id === sessionId);
    if (session) applyConversationRecord(session, record);
    return session;
  }
  if (!record) return undefined;
  if (switched) return newestSegmentWithTranscript(project, segments, { engine, sessionId }, conversationId);
  return recordedDraft(record, (await conversationLabels(project.id)).overrides);
}

/**
 * A segment with no transcript in a switched conversation, one whose harness was switched before it ran a turn, opens
 * the conversation through its newest segment that has one, the way a listing faces it. On Contigos on 2026-12-13 a
 * conversation started in Codex and switched to Pi straight away; the page reopened it by the Codex segment's draft path
 * and every try was refused as "Conversation not found", though the Pi segment held the whole conversation.
 */
async function newestSegmentWithTranscript(project: HarnessProject, segments: ConversationRecord[], opened: { engine: HarnessId; sessionId: string }, conversationId: string): Promise<SessionSummary | undefined> {
  const others = segments.filter((segment) => !(segment.engine === opened.engine && segment.sessionId === opened.sessionId) && !isInternalSession(segment.sessionId))
    .sort((left, right) => (right.segmentIndex ?? 0) - (left.segmentIndex ?? 0));
  for (const segment of others) {
    const file = (await transcriptFilesById(project, segment.engine)).get(segment.sessionId);
    if (file) return findConversation(project, { engine: segment.engine, sessionPath: file, sessionId: segment.sessionId }, conversationId);
  }
  return undefined;
}

/**
 * Refreshes one agent's conversations inside a list that holds every agent's. An agent's refresh answers for its
 * own conversations only: Antigravity's returns its own listing and nothing of what it was given. Handed the whole
 * list, it replaced it, and on 2026-12-11 a project with one such Antigravity record listed no Claude, Pi or Kiro
 * conversation; the retention sweep then took switched conversations for empty and deleted them.
 */
async function refreshAgentSessions(adapter: HarnessAdapter, project: HarnessProject, sessions: SessionSummary[], files: string[]): Promise<SessionSummary[]> {
  const own = sessions.filter((session) => session.harnessId === adapter.id);
  const refreshed = await adapter.sessions.refresh(project, own, files);
  return [...sessions.filter((session) => session.harnessId !== adapter.id), ...refreshed.filter((session) => session.harnessId === adapter.id)];
}

function withRecordedSessions(project: HarnessProject, ids: string[]): HarnessProject {
  return {
    ...project,
    includedSessionIds: [...new Set([...(project.includedSessionIds ?? []), ...ids])],
    recordSessionIds: [...new Set([...(project.recordSessionIds ?? []), ...ids])],
  };
}

/**
 * A project's conversations, newest first. `rootLimit` caps the conversations a history list shows; code that looks
 * one up or hands every one to another machine passes Infinity, or a conversation past the 50 most recent is missed.
 * `usage: false` leaves out each conversation's usage, a query per conversation that only lists show.
 */
/**
 * `members`: a one-off listing narrowed to part of a project, such as one worktree's folder. It answers for these
 * conversations (`engine:sessionId`) and the transcripts in its own folders, and is not kept, imports no usage, and
 * looks for no other recorded conversation. Worktree cleanup listed each worktree as a whole listing, 826 an hour on
 * the Mac (2026-12-12): each one searched every agent's folders for all of the project's other conversations, replaced
 * the project's usage import, and took one of the project's catalog scopes, so its real lists were evicted and rebuilt.
 */
export async function listHarnessSessions(project: HarnessProject, pinnedSessionPaths: string[] = [], pinnedSessionIds: string[] = [], rootLimit = 50, options: { usage?: boolean; members?: ReadonlySet<string> } = {}): Promise<SessionSummary[]> {
  const narrowed = options.members;
  const [labels, initialSessions, records, deleted] = await Promise.all([
    conversationLabels(project.id),
    narrowed ? Promise.all(adapters.map((adapter) => adapter.sessions.list(project))).then((groups) => groups.flat()) : sessionCatalog.list(project),
    listConversationRecords(project.id),
    deletedConversationKeys(project.id),
  ]);
  const { overrides, classifications } = labels;
  let sessions = initialSessions;
  const pinnedFilesByAdapter = new Map<HarnessAdapter, string[]>();
  for (const sessionPath of pinnedSessionPaths) {
    const adapter = adapters.find((candidate) => candidate.paths.ownsTranscript(sessionPath))
      ?? adapters.find((candidate) => candidate.paths.ownsSession(sessionPath));
    if (!adapter || !adapter.paths.sessionId(sessionPath)) continue;
    const sessionFile = sessionPath.startsWith(`${adapter.id}:`) ? sessionPath.slice(adapter.id.length + 1) : sessionPath;
    const filePath = adapter.paths.ownsTranscript(sessionFile)
      ? sessionFile
      : adapter.paths.localize?.(sessionPath, os.homedir()) ?? sessionFile;
    if (!adapter.paths.ownsTranscript(filePath)) continue;
    pinnedFilesByAdapter.set(adapter, [...(pinnedFilesByAdapter.get(adapter) ?? []), filePath]);
  }
  for (const [adapter, paths] of pinnedFilesByAdapter) sessions = await refreshAgentSessions(adapter, project, sessions, paths);
  const pinnedPaths = new Set(pinnedSessionPaths);
  const pinnedIds = new Set(pinnedSessionIds);
  const recordsBySession = new Map(records.map((record) => [`${record.engine}:${record.sessionId}`, record]));
  const historyCutoff = project.historyDays ? Date.now() - project.historyDays * 24 * 60 * 60 * 1000 : 0;
  const answered = narrowed ? records.filter((record) => narrowed.has(`${record.engine}:${record.sessionId}`)) : records;
  const eligibleMissingRecords = (current: SessionSummary[]) => {
    const transcriptKeys = new Set(current.map((session) => `${session.harnessId}:${session.id}`));
    return answered.filter((record) => !isInternalSession(record.sessionId) && !transcriptKeys.has(`${record.engine}:${record.sessionId}`)
      && (!historyCutoff || Date.parse(record.updatedAt) >= historyCutoff || pinnedIds.has(`${record.engine}:${record.sessionId}`)));
  };
  const initialMissingRecords = eligibleMissingRecords(sessions);
  const missingEngines = new Set(initialMissingRecords.map((record) => record.engine));
  const filesByEngine = new Map(await Promise.all([...missingEngines].map(async (engine) => [engine, await transcriptFilesById(project, engine)] as const)));
  const discoveredRecords = initialMissingRecords.filter((record) => filesByEngine.get(record.engine)!.has(record.sessionId));
  const discovered = discoveredRecords.map((record) => filesByEngine.get(record.engine)!.get(record.sessionId)!);
  if (discovered.length) {
    if (!narrowed) await sessionCatalog.offer(project.id, discovered);
    const transcriptProject = withRecordedSessions(project, discoveredRecords.map((record) => `${record.engine}:${record.sessionId}`));
    // Summarize only the recorded transcripts into this listing. Listing the widened
    // scope through the catalog replaced this scope's cached scan, so every listing
    // rescanned every transcript twice.
    const discoveredByAdapter = new Map<HarnessAdapter, Array<{ id: string; file: string }>>();
    for (const record of discoveredRecords) {
      const adapter = adapters.find((candidate) => candidate.id === record.engine)!;
      discoveredByAdapter.set(adapter, [...(discoveredByAdapter.get(adapter) ?? []), { id: record.sessionId, file: filesByEngine.get(record.engine)!.get(record.sessionId)! }]);
    }
    // These ids are none of the listed conversations' (eligibleMissingRecords), so their summaries join the list.
    // Summarizing them again for every listing was most of the Mac's file calls on 2026-12-11; see the catalog's outside.
    const listed = new Set(sessions.map((session) => `${session.harnessId}:${session.id}`));
    for (const [adapter, transcripts] of discoveredByAdapter) {
      const found = narrowed
        ? (await adapter.sessions.refresh(transcriptProject, [], transcripts.map(({ file }) => file))).filter((session) => transcripts.some(({ id }) => id === session.id))
        : await sessionCatalog.outside(adapter, transcriptProject, transcripts);
      sessions = [...sessions, ...found.filter((session) => !listed.has(`${session.harnessId}:${session.id}`))];
    }
  }
  for (const session of sessions) applyConversationRecord(session, recordsBySession.get(`${session.harnessId}:${session.id}`));
  // A harness can intentionally omit an unstarted transcript. Its record must
  // not turn that existing transcript back into a visible draft.
  const missingRecords = eligibleMissingRecords(sessions).filter((record) => !filesByEngine.get(record.engine)?.has(record.sessionId));
  // Fixer runs carry the internal ID prefix, so their records are filtered above without
  // opening transcripts. Reading them here reparsed every unlisted transcript per listing.
  for (const record of missingRecords) sessions.push(recordedDraft(record, overrides));
  const seen = new Set<string>();
  const isPinned = (session: SessionSummary): boolean => pinnedPaths.has(session.path)
    || pinnedIds.has(`${session.harnessId}:${session.id}`)
    // A switched conversation is one pinning unit: its logical id, any legacy
    // segment pin, or any segment path keeps the group pinned.
    || pinnedIds.has(`${session.segments?.[0]?.engine ?? session.harnessId}:${session.conversationId ?? session.id}`)
    || Boolean(session.segments?.some((segment) => pinnedPaths.has(segment.path) || pinnedIds.has(`${segment.engine}:${segment.sessionId}`)));
  const viewer = actingAccount();
  const flat = sessions.filter((session) => {
    if (viewer && !privateConversationVisible(session.id, viewer)) return false;
    if (isInternalSession(session.id, session.firstMessage) || !session.path || seen.has(session.path)) return false;
    // A deleted conversation is gone from the list at once. Its file, or a sub-agent's, can still be
    // on disk: the delete removes files after the tombstone is written, and may be interrupted.
    if (deleted.has(`${session.harnessId}:${session.id.split("/")[0]}`)) return false;
    seen.add(session.path);
    return true;
  }).map((session) => {
    const record = recordsBySession.get(`${session.harnessId}:${session.id}`);
    const logicalId = record?.conversationId ?? session.id;
    return classifications[logicalId] ? { ...session, classification: classifications[logicalId] } : session;
  });
  if (!narrowed) scheduleUsageIngest(project, flat, records);
  const byConversation = new Map<string, Array<{ session: SessionSummary; segmentIndex: number }>>();
  for (const session of flat) {
    const record = recordsBySession.get(`${session.harnessId}:${session.id}`);
    const conversationId = record?.conversationId ?? session.id;
    byConversation.set(conversationId, [...(byConversation.get(conversationId) ?? []), { session, segmentIndex: record?.segmentIndex ?? 0 }]);
  }
  const ordered = [...byConversation.entries()].map(([conversationId, segments]) => groupConversation(conversationId, segments, labels)).sort((left, right) => (right.updatedAt ?? right.createdAt ?? "").localeCompare(left.updatedAt ?? left.createdAt ?? ""));

  // Closed-out conversations sink below live ones. Pins still outrank everything.
  // The Inbox requests an uncapped listing; ordinary project lists keep their root limit.
  // Usage is a ledger query per conversation, so only the rows that survive the cap get one.
  return orderSessionFamilies([
    ...ordered.filter(isPinned),
    ...ordered.filter((session) => !isPinned(session) && !session.doneAt),
    ...ordered.filter((session) => !isPinned(session) && session.doneAt),
  ], rootLimit).map((session) => options.usage === false ? session : ({
    ...session,
    usage: session.readOnly
      ? usageTotals({ projectIds: [project.id], projectId: project.id, sessionId: session.id })
      : conversationUsage(project.id, session.conversationId ?? session.id),
  }));
}
