/**
 * A team's memory storage settings: the place its long-term memory is kept, the backups the person set up, how much
 * short-term memory each member keeps, and the daily index check. Every committed change is copied to the place; a
 * copy that fails is kept as pending and retried, and never undoes the commit.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { listSecretAccounts } from '../secrets.js';
import { conversationDatabase } from './conversations.js';
import { latestTeamMemory, teamMemoryRoot, withTeamMemoryLock, type TeamMemoryEntry } from './memory.js';
import { openBackupStore, openTeamStore, teamRepositoryFolder, STORE_SECRET, teamStoreSchema, entryPath, type EntryKey, type TeamStore, type TeamStoreConfig } from './memory-stores.js';
import { announceTeamChange, teamDatabase, TeamError } from './store.js';

export const backupInputSchema = z.object({ kind: z.enum(['github', 's3', 'gdrive']), target: z.string().trim().min(1).max(500), secretAccountId: z.string().min(1).max(200), schedule: z.enum(['hourly', 'daily', 'weekly']) }).strict();
export const shortTermSchema = z.object({ maxItems: z.number().int().min(1).max(200), days: z.number().int().min(1).max(90) }).strict();
interface Backup extends z.infer<typeof backupInputSchema> { id: string; lastRunAt: string | null; lastOk: boolean | null; lastMessage: string | null }
interface CheckResult { where: string; rewritten: string[]; stray: string[]; indexes: number; error: string | null }
export interface TeamStorage {
  store: TeamStoreConfig;
  backups: Backup[];
  shortTerm: z.infer<typeof shortTermSchema>;
  check: { at: string; results: CheckResult[] } | null;
}
const DEFAULT_STORAGE: TeamStorage = { store: { kind: 'folder', path: null, git: null }, backups: [], shortTerm: { maxItems: 20, days: 7 }, check: null };
const SCHEDULE_MS = { hourly: 3_600_000, daily: 86_400_000, weekly: 604_800_000 };
const STORE_NAMES = { folder: 'Folder', s3: 'Amazon S3', gdrive: 'Google Drive', postgres: 'Postgres' };

async function database() {
  const db = await conversationDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS assistant_team_storage (team_id TEXT PRIMARY KEY, record TEXT NOT NULL, revision INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS assistant_team_storage_pending (team_id TEXT NOT NULL, owner TEXT NOT NULL, folder TEXT NOT NULL, topic TEXT NOT NULL, error TEXT NOT NULL, PRIMARY KEY(team_id, owner, folder, topic));`);
  return db;
}
/** The working copy: the folder a team's memory is kept in when nobody chose another. */
export const teamDirectory = (teamId: string) => path.dirname(teamMemoryRoot(teamId));

export async function readTeamStorage(teamId: string): Promise<TeamStorage> {
  const row = (await database()).prepare('SELECT record FROM assistant_team_storage WHERE team_id=?').get(teamId) as { record: string } | undefined;
  return { ...structuredClone(DEFAULT_STORAGE), ...(row ? JSON.parse(row.record) as TeamStorage : {}) };
}
async function saveTeamStorage(teamId: string, storage: TeamStorage): Promise<TeamStorage> {
  (await database()).prepare('INSERT INTO assistant_team_storage VALUES(?,?,1) ON CONFLICT(team_id) DO UPDATE SET record=excluded.record, revision=revision+1').run(teamId, JSON.stringify(storage));
  announceTeamChange(teamId);
  return storage;
}
async function updateTeamStorage(teamId: string, change: (storage: TeamStorage) => void): Promise<TeamStorage> {
  const storage = await readTeamStorage(teamId);
  change(storage);
  return saveTeamStorage(teamId, storage);
}
/** The default folder without git is the working copy itself: there is nothing to copy to. */
const isWorkingCopy = (store: TeamStoreConfig) => store.kind === 'folder' && store.path === null && !store.git;
async function activeStore(teamId: string): Promise<TeamStore | null> {
  const { store } = await readTeamStorage(teamId);
  return isWorkingCopy(store) ? null : openTeamStore(teamId, teamDirectory(teamId), store);
}

const sameTopic = (entry: EntryKey, key: EntryKey) => entry.role === key.role && entry.topic === key.topic;
/** Writes each topic as SQLite has it now: its text when it still lives in that folder, otherwise its removal. */
async function applyKeys(teamId: string, store: TeamStore, keys: EntryKey[]): Promise<void> {
  const all = await latestTeamMemory(teamId);
  const changes = keys.map(key => {
    const live = all.find(entry => sameTopic(entry, key) && entry.folder === key.folder);
    return { key, text: live?.text ?? null };
  });
  await store.apply(changes, all, `Update ${keys.map(key => key.topic).join(', ')}`);
}

/** Called after each commit, inside the team's memory lock. */
export async function syncTeamMemoryChange(teamId: string, keys: EntryKey[]): Promise<void> {
  try {
    const store = await activeStore(teamId);
    if (store) await applyKeys(teamId, store, keys);
  } catch (error) {
    const db = await database(), message = error instanceof Error ? error.message : 'Copy failed';
    for (const key of keys) db.prepare('INSERT INTO assistant_team_storage_pending VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET error=excluded.error').run(teamId, key.role ?? '', key.folder ?? '', key.topic, message);
    announceTeamChange(teamId);
  }
}
async function pendingKeys(teamId: string): Promise<Array<EntryKey & { error: string }>> {
  const rows = (await database()).prepare('SELECT owner, folder, topic, error FROM assistant_team_storage_pending WHERE team_id=?').all(teamId) as Array<{ owner: string; folder: string; topic: string; error: string }>;
  return rows.map(row => ({ role: row.owner || null, folder: row.folder || null, topic: row.topic, error: row.error }));
}
/** Copies what could not be copied before. Pending changes stay pending until this succeeds. */
export function retryTeamMemoryPending(teamId: string): Promise<number> {
  return withTeamMemoryLock(teamId, async () => {
    const keys = await pendingKeys(teamId), store = await activeStore(teamId), db = await database();
    if (!keys.length) return 0;
    try { if (store) await applyKeys(teamId, store, keys); }
    catch (error) {
      db.prepare('UPDATE assistant_team_storage_pending SET error=? WHERE team_id=?').run(error instanceof Error ? error.message : 'Copy failed', teamId);
      return keys.length;
    }
    db.prepare('DELETE FROM assistant_team_storage_pending WHERE team_id=?').run(teamId);
    announceTeamChange(teamId);
    return 0;
  });
}

/** Only accounts the person can see may be used, and only for the place they are chosen for. */
async function assertSecretAccounts(ids: Array<string | null | undefined>): Promise<void> {
  const visible = new Set((await listSecretAccounts()).map(account => account.id));
  for (const id of ids) if (id && !visible.has(id)) throw new TeamError('Secret account not found', 404);
}
const storeSecrets = (store: TeamStoreConfig) => store.kind === 'folder' ? [store.git?.secretAccountId] : [store.secretAccountId];

/** Tests a place before it is saved. A new team has no folder yet: its default folder is tested as a fresh one. */
export async function testTeamStore(teamId: string | null, raw: unknown): Promise<string> {
  const store = teamStoreSchema.parse(raw);
  await assertSecretAccounts(storeSecrets(store));
  const scratch = teamId ? null : await mkdtemp(path.join(os.tmpdir(), 'team-store-test-'));
  try { return await openTeamStore(teamId ?? 'new', scratch ?? teamDirectory(teamId!), store).test(); }
  finally { if (scratch) await rm(scratch, { recursive: true, force: true }); }
}
/** Saving a place tests it, copies every current topic there, and only then switches to it. */
export function saveTeamStore(teamId: string, raw: unknown): Promise<TeamStorage> {
  return withTeamMemoryLock(teamId, async () => {
    const store = teamStoreSchema.parse(raw);
    await testTeamStore(teamId, store);
    const all = await latestTeamMemory(teamId);
    if (!isWorkingCopy(store)) await openTeamStore(teamId, teamDirectory(teamId), store).apply(all.map(entry => ({ key: entry, text: entry.text })), all, 'Copy team memory', true);
    (await database()).prepare('DELETE FROM assistant_team_storage_pending WHERE team_id=?').run(teamId);
    return updateTeamStorage(teamId, storage => { storage.store = store; });
  });
}

export async function saveShortTermLimits(teamId: string, raw: unknown): Promise<TeamStorage> {
  const limits = shortTermSchema.parse(raw);
  return updateTeamStorage(teamId, storage => { storage.shortTerm = limits; });
}
export async function addTeamBackup(teamId: string, raw: unknown): Promise<TeamStorage> {
  const input = backupInputSchema.parse(raw);
  await assertSecretAccounts([input.secretAccountId]);
  return updateTeamStorage(teamId, storage => { storage.backups.push({ ...input, id: randomUUID(), lastRunAt: null, lastOk: null, lastMessage: null }); });
}
export async function removeTeamBackup(teamId: string, backupId: string): Promise<TeamStorage> {
  const storage = await readTeamStorage(teamId);
  if (!storage.backups.some(backup => backup.id === backupId)) throw new TeamError('Backup not found', 404);
  await rm(path.join(teamDirectory(teamId), 'backups', backupId), { recursive: true, force: true });
  return updateTeamStorage(teamId, next => { next.backups = next.backups.filter(backup => backup.id !== backupId); });
}
/** Copies a dated snapshot of every topic to the backup and records how it went. */
export async function runTeamBackup(teamId: string, backupId: string, now = new Date()): Promise<Backup> {
  const backup = (await readTeamStorage(teamId)).backups.find(item => item.id === backupId);
  if (!backup) throw new TeamError('Backup not found', 404);
  const stamp = now.toISOString().slice(0, 16).replace(':', '-');
  let ok = true, message: string;
  try {
    const all = await latestTeamMemory(teamId);
    const store = openBackupStore(teamId, backup.kind, backup.target, backup.secretAccountId, path.join(teamDirectory(teamId), 'backups', backup.id), stamp);
    await store.apply(all.map(entry => ({ key: entry, text: entry.text })), all, `Backup ${stamp}`, true);
    message = `${all.length} topic${all.length === 1 ? '' : 's'} copied to ${backup.kind === 'github' ? `${teamRepositoryFolder(teamId)}/` : ''}${stamp}/`;
  } catch (error) { ok = false; message = error instanceof Error ? error.message : 'Backup failed'; }
  const saved = await updateTeamStorage(teamId, storage => {
    const item = storage.backups.find(entry => entry.id === backupId);
    if (item) Object.assign(item, { lastRunAt: now.toISOString(), lastOk: ok, lastMessage: message });
  });
  return saved.backups.find(item => item.id === backupId) ?? { ...backup, lastRunAt: now.toISOString(), lastOk: ok, lastMessage: message };
}

/** Compares one place with SQLite: rewrites topics that are missing or differ, reports files that are not topics, and regenerates every INDEX.md. */
async function checkStore(where: string, store: TeamStore, all: TeamMemoryEntry[]): Promise<CheckResult> {
  try {
    const held = await store.read();
    const stale = all.filter(entry => held.entries.find(item => sameTopic(item, entry) && item.folder === entry.folder)?.text !== entry.text);
    const stray = [...held.stray, ...held.entries.filter(item => !all.some(entry => sameTopic(entry, item) && entry.folder === item.folder)).map(entryPath)];
    await store.apply(stale.map(entry => ({ key: entry, text: entry.text })), all, 'Index check', true);
    return { where, rewritten: stale.map(entryPath), stray, indexes: new Set(['memory', ...all.map(entry => path.posix.dirname(entryPath(entry)))]).size, error: null };
  } catch (error) { return { where, rewritten: [], stray: [], indexes: 0, error: error instanceof Error ? error.message : 'Check failed' }; }
}
/** The daily index check: deterministic, no AI. Checks the working copy and the chosen place. */
export async function runTeamIndexCheck(teamId: string, now = new Date()): Promise<TeamStorage> {
  await retryTeamMemoryPending(teamId);
  return withTeamMemoryLock(teamId, async () => {
    const { store } = await readTeamStorage(teamId), all = await latestTeamMemory(teamId), results: CheckResult[] = [];
    const sameFolder = store.kind === 'folder' && store.path === null;
    if (!sameFolder) results.push(await checkStore('This machine', openTeamStore(teamId, teamDirectory(teamId), DEFAULT_STORAGE.store), all));
    results.push(await checkStore(sameFolder ? 'This machine' : STORE_NAMES[store.kind], openTeamStore(teamId, teamDirectory(teamId), store), all));
    return updateTeamStorage(teamId, storage => { storage.check = { at: now.toISOString(), results }; });
  });
}

/** What the Storage tab shows: the settings, how many changes wait to be copied, and the secret accounts by label. */
export async function teamStorageView(teamId: string) {
  const accounts = await listSecretAccounts(), pending = await pendingKeys(teamId);
  return {
    storage: await readTeamStorage(teamId),
    pending: pending.length,
    pendingError: pending[0]?.error ?? null,
    workingCopy: teamDirectory(teamId),
    secretAccounts: accounts.map(account => ({ id: account.id, label: account.label, fits: Object.entries(STORE_SECRET).filter(([, name]) => account.variables.some(variable => variable.name === name)).map(([kind]) => kind) })).filter(account => account.fits.length),
  };
}

/** Runs what is due: pending copies, backups on their schedule, and the index check once a day. */
export async function runDueTeamStorageWork(now = new Date()): Promise<void> {
  const teams = (await teamDatabase()).prepare('SELECT id FROM assistant_teams').all() as Array<{ id: string }>;
  for (const { id } of teams) {
    await retryTeamMemoryPending(id);
    const storage = await readTeamStorage(id), due = (at: string | null, every: number) => !at || now.getTime() - Date.parse(at) >= every;
    for (const backup of storage.backups) if (due(backup.lastRunAt, SCHEDULE_MS[backup.schedule])) await runTeamBackup(id, backup.id, now);
    if (due(storage.check?.at ?? null, SCHEDULE_MS.daily)) await runTeamIndexCheck(id, now);
  }
}
let scheduler: NodeJS.Timeout | undefined, running = false;
export function startTeamStorageScheduler(): void {
  if (scheduler) return;
  scheduler = setInterval(() => {
    if (running) return;
    running = true;
    void runDueTeamStorageWork().catch(error => console.warn('Team memory storage work failed:', error instanceof Error ? error.message : error)).finally(() => { running = false; });
  }, 60_000);
  scheduler.unref();
}
