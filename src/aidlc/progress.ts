// Where a conversation is in AI-DLC, for the progress bar. The stages and which of them a track runs come from AWS's own
// data; what happened to each comes from the agent (`joint-bob-aidlc`) and, when AWS's engine runs in the folder, from
// the state file that engine writes.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { settingsDatabase } from "../settings-store.js";
import { parseAidlcLaunch } from "./launch.js";
import { AIDLC_WORK_TYPES } from "./schema.js";
import { type Catalog, catalog, chosenStages, isSetupStage, scopeDescription, scopeOf, trackStages } from "./stages.js";

export const AIDLC_STAGE_STATUSES = ["pending", "active", "waiting", "done", "skipped"] as const;
export type AidlcStageStatus = (typeof AIDLC_STAGE_STATUSES)[number];

/** Why a report was refused, told to the agent that made it. */
export class AidlcProgressError extends Error {}

const HISTORY_KEPT = 100;
/** The marks AWS's state file puts in front of a stage. */
const AWS_MARKS: Record<string, AidlcStageStatus> = { " ": "pending", "-": "active", "?": "waiting", R: "active", x: "done", S: "skipped" };
const STATUS_WORDS: Record<AidlcStageStatus, string> = { pending: "not started", active: "started", waiting: "waiting for you", done: "done", skipped: "skipped" };

interface Stage { status: AidlcStageStatus; note?: string; inTrack?: boolean }
interface Progress {
  folder: string;
  /** Empty until somebody says: a conversation started with `/aidlc` has not chosen yet. */
  track: string;
  depth: string | null;
  roles: string[];
  stages: Record<string, Stage>;
  /** The stages the person chose themselves, instead of the track's own. */
  chosen: string[] | null;
  history: Array<{ at: string; text: string }>;
  startedAt: string;
  updatedAt: string;
  /** When AWS's state file was last written at the time it was read. */
  awsSeen: number;
}

export interface AidlcProgressStage { slug: string; number: string; name: string; phase: string; status: AidlcStageStatus; inTrack: boolean; note: string | null }
export interface AidlcProgressView {
  track: string | null;
  label: string | null;
  description: string | null;
  depth: string | null;
  roles: string[];
  /** The person chose the stages, so they differ from the track's. */
  custom: boolean;
  stages: AidlcProgressStage[];
  history: Progress["history"];
  updatedAt: string;
  /** Why the stages cannot be listed. */
  problem: string | null;
}

function database() {
  const db = settingsDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS aidlc_progress (
    project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, record TEXT NOT NULL,
    PRIMARY KEY(project_id, conversation_id)
  )`);
  return db;
}

function load(projectId: string, conversationId: string): Progress | null {
  const row = database().prepare("SELECT record FROM aidlc_progress WHERE project_id=? AND conversation_id=?").get(projectId, conversationId) as { record: string } | undefined;
  return row ? JSON.parse(row.record) as Progress : null;
}

function store(projectId: string, conversationId: string, progress: Progress): void {
  progress.history = progress.history.slice(-HISTORY_KEPT);
  database().prepare("INSERT INTO aidlc_progress VALUES (?, ?, ?) ON CONFLICT(project_id, conversation_id) DO UPDATE SET record=excluded.record")
    .run(projectId, conversationId, JSON.stringify(progress));
}

export function forgetAidlcProgress(projectId: string, conversationId?: string): void {
  if (conversationId) database().prepare("DELETE FROM aidlc_progress WHERE project_id=? AND conversation_id=?").run(projectId, conversationId);
  else database().prepare("DELETE FROM aidlc_progress WHERE project_id=?").run(projectId);
}

/** The state file AWS's engine wrote last in this folder. */
function newestAwsState(folder: string): { file: string; written: number } | null {
  const spaces = path.join(folder, "aidlc", "spaces");
  if (!existsSync(spaces)) return null;
  const files = readdirSync(spaces).flatMap((space) => {
    const intents = path.join(spaces, space, "intents");
    return existsSync(intents) ? readdirSync(intents).map((intent) => path.join(intents, intent, "aidlc-state.md")) : [];
  }).filter(existsSync).map((file) => ({ file, written: statSync(file).mtimeMs }));
  return files.sort((a, b) => b.written - a.written)[0] ?? null;
}

function change(progress: Progress, at: string, text: string): void {
  progress.history.push({ at, text });
  progress.updatedAt = at;
}

const stageName = (data: Catalog | null, slug: string) => data?.stages.find((stage) => stage.slug === slug)?.name ?? slug;

/** Folds in what AWS's engine wrote since it was last read. True when that changed anything. */
function followAwsState(progress: Progress): boolean {
  const state = newestAwsState(progress.folder);
  if (!state || state.written <= Math.max(progress.awsSeen, Date.parse(progress.startedAt))) return false;
  progress.awsSeen = state.written;
  const text = readFileSync(state.file, "utf8");
  const at = new Date(state.written).toISOString();
  const data = catalog(progress.folder);
  const scope = /^- \*\*Scope\*\*: (\S+)/m.exec(text)?.[1];
  if (scope && scope !== scopeOf(progress.track)) {
    change(progress, at, progress.track ? `Track changed from ${progress.track} to ${scope}` : `Track: ${scope}`);
    progress.track = scope;
  }
  progress.depth = /^- \*\*Depth\*\*: (\S+)/m.exec(text)?.[1]?.toLowerCase() ?? progress.depth;
  for (const [, mark, slug, plan] of text.matchAll(/^- \[(.)\] ([a-z0-9-]+) — (EXECUTE|SKIP)/gm)) {
    const status = AWS_MARKS[mark!] ?? "pending";
    const before = progress.stages[slug!];
    if ((before?.status ?? "pending") !== status) change(progress, at, `${stageName(data, slug!)}: ${STATUS_WORDS[status]}`);
    // A note belongs to the status it was given with.
    progress.stages[slug!] = { ...(before?.status === status ? before : {}), status, inTrack: plan === "EXECUTE" };
  }
  return true;
}

function view(progress: Progress): AidlcProgressView {
  const data = catalog(progress.folder);
  const scope = scopeOf(progress.track);
  const grid = data?.grid[scope]?.stages;
  // AWS's first phase is its own setup, done by the time any real stage is reported.
  const underway = Object.keys(progress.stages).some((slug) => data?.stages.find((stage) => stage.slug === slug)?.phase !== "initialization");
  const stages = (data?.stages ?? []).map(({ slug, number, name, phase }): AidlcProgressStage => {
    const reported = progress.stages[slug];
    const runs = progress.chosen ? progress.chosen.includes(slug) : grid?.[slug] === "EXECUTE";
    const inTrack = reported?.inTrack ?? (runs || Boolean(reported && reported.status !== "skipped"));
    const status = reported?.status ?? (inTrack && phase === "initialization" && underway ? "done" : "pending");
    return { slug, number, name, phase, status, inTrack, note: reported?.note ?? null };
  });
  return {
    track: progress.track || null,
    label: progress.track ? AIDLC_WORK_TYPES.find((type) => type.id === progress.track)?.label ?? progress.track : null,
    description: data && progress.track ? scopeDescription(data, scope) : null,
    depth: progress.depth,
    roles: progress.roles,
    custom: Boolean(progress.chosen),
    stages,
    history: progress.history,
    updatedAt: progress.updatedAt,
    problem: data ? null : "AWS's AI-DLC is not installed on this machine, so its stages cannot be listed.",
  };
}

function begin(folder: string, at: string): Progress {
  return { folder, track: "", depth: null, roles: [], stages: {}, chosen: null, history: [], startedAt: at, updatedAt: at, awsSeen: 0 };
}

/** Starts a record when a message opens AI-DLC: Joint Bob's launch message, or AWS's `/aidlc` command. */
export function startAidlcProgress(projectId: string, conversationId: string, folder: string, text: string, at = new Date().toISOString()): void {
  const launch = parseAidlcLaunch(text);
  if (!launch && !/^\s*\/aidlc\b/.test(text)) return;
  if (load(projectId, conversationId)) return;
  const progress = begin(folder, at);
  if (launch) {
    Object.assign(progress, { track: launch.workType, depth: launch.depth, roles: launch.roles, chosen: launch.stages });
    change(progress, at, launch.stages ? `Started with stages you chose, from the ${launch.workType} track` : `Started with the ${launch.workType} track`);
  }
  store(projectId, conversationId, progress);
}

/** The conversation's progress, or null when AI-DLC was never started in it. */
export function readAidlcProgress(projectId: string, conversationId: string): AidlcProgressView | null {
  const progress = load(projectId, conversationId);
  if (!progress) return null;
  if (followAwsState(progress)) store(projectId, conversationId, progress);
  return view(progress);
}

/** The record an agent's report changes, started here when the agent reports before anything else did. */
function reported(projectId: string, conversationId: string, folder: string): { progress: Progress; data: Catalog } {
  const data = catalog(folder);
  if (!data) throw new AidlcProgressError("AWS's AI-DLC is not installed on this machine, so progress cannot be recorded");
  const progress = load(projectId, conversationId) ?? begin(folder, new Date().toISOString());
  progress.folder = folder;
  followAwsState(progress);
  return { progress, data };
}

export function reportAidlcStage(projectId: string, conversationId: string, folder: string, slug: string, status: AidlcStageStatus, note?: string): void {
  const { progress, data } = reported(projectId, conversationId, folder);
  const stage = data.stages.find((candidate) => candidate.slug === slug);
  if (!stage) throw new AidlcProgressError(`Unknown stage ${slug}. Stages: ${data.stages.map((candidate) => candidate.slug).join(", ")}`);
  const before = progress.stages[slug];
  // A stage somebody starts belongs to the run, whatever the track said.
  const inTrack = status === "skipped" ? before?.inTrack : true;
  progress.stages[slug] = { status, ...(note ? { note } : {}), ...(inTrack === undefined ? {} : { inTrack }) };
  change(progress, new Date().toISOString(), `${stage.name}: ${STATUS_WORDS[status]}${note ? ` (${note})` : ""}`);
  store(projectId, conversationId, progress);
}

export function setAidlcTrack(projectId: string, conversationId: string, folder: string, track: string, depth?: string): void {
  const { progress, data } = reported(projectId, conversationId, folder);
  if (!data.grid[scopeOf(track)]) throw new AidlcProgressError(`Unknown track ${track}. Tracks: ${Object.keys(data.grid).join(", ")}, hotfix, security_patch`);
  const at = new Date().toISOString();
  if (track !== progress.track) {
    change(progress, at, progress.track ? `Track changed from ${progress.track} to ${track}` : `Track: ${track}`);
    // The person's own stages belonged to the track they chose them for.
    progress.chosen = null;
  }
  progress.track = track;
  if (depth) progress.depth = depth;
  // Which stages run is the new track's say; what already happened to them stays.
  for (const stage of Object.values(progress.stages)) if (stage.status === "pending") delete stage.inTrack;
  progress.updatedAt = at;
  store(projectId, conversationId, progress);
}

/** The person ticked other stages while the work runs. Returns what that added and removed, or null for no change. */
export function chooseAidlcStages(projectId: string, conversationId: string, ticked: string[]): { added: string[]; removed: string[] } | null {
  const progress = load(projectId, conversationId);
  if (!progress?.track) throw new AidlcProgressError("AI-DLC has no track in this conversation yet, so there are no stages to change");
  followAwsState(progress);
  const data = catalog(progress.folder);
  if (!data) throw new AidlcProgressError("AWS's AI-DLC is not installed on this machine, so its stages cannot be changed");
  const stages = view(progress).stages;
  const before = stages.filter((stage) => stage.inTrack && stage.status !== "skipped").map((stage) => stage.slug);
  // What is running or finished happened, so it stays.
  const started = stages.filter((stage) => stage.status === "active" || stage.status === "waiting" || stage.status === "done").map((stage) => stage.slug);
  const chosen = chosenStages(data, progress.track, [...ticked, ...started]);
  const run = chosen ?? trackStages(data, progress.track);
  const setup = new Set(data.stages.filter(isSetupStage).map((stage) => stage.slug));
  const added = run.filter((slug) => !before.includes(slug) && !setup.has(slug));
  const removed = before.filter((slug) => !run.includes(slug));
  if (!added.length && !removed.length) return null;
  progress.chosen = chosen;
  // Stages nobody started follow the new choice.
  for (const [slug, stage] of Object.entries(progress.stages)) {
    if (stage.status === "pending" || (stage.status === "skipped" && run.includes(slug))) delete progress.stages[slug];
  }
  const changes = [added.length ? `added ${added.map((slug) => stageName(data, slug)).join(", ")}` : "", removed.length ? `left out ${removed.map((slug) => stageName(data, slug)).join(", ")}` : ""].filter(Boolean).join("; ");
  change(progress, new Date().toISOString(), `You changed the stages: ${changes}`);
  store(projectId, conversationId, progress);
  return { added, removed };
}
