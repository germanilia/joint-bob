/**
 * Where a team's long-term memory is kept besides its working copy: a folder (optionally a git repository), an S3
 * bucket, a Google Drive folder or a Postgres table. Every store holds the same layout as the working copy:
 * memory/[folder/]topic.md for the team and member-memory/<role>/[folder/]topic.md for one member, with an INDEX.md
 * per folder. SQLite stays the revision authority; a store only ever receives what was committed there.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { indexText, parseTopic, TOPIC_NAME } from '../control-center/memory-store.js';
import { secretAccountVariable } from '../secrets.js';
import { deleteS3Object, getS3Text, listS3Keys, putS3Bytes, S3Error, s3BucketVersioning, type S3Credentials, type S3Target } from '../s3-client.js';
import { accessToken, credentialsFrom } from '../social/calendar.js';
import { TEAM_ROLE_PATTERN, TeamError } from './store.js';

const secretId = z.string().min(1).max(200);
export const teamStoreSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('folder'), path: z.string().max(1000).refine(path.isAbsolute, 'Use a full folder path').nullable(), git: z.object({ repo: z.string().min(1).max(500), secretAccountId: secretId.nullable() }).strict().nullable() }).strict(),
  z.object({ kind: z.literal('s3'), bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,62}$/, 'Invalid bucket name'), prefix: z.string().max(200).regex(/^[A-Za-z0-9_.\/-]*$/, 'Invalid folder in the bucket'), region: z.string().regex(/^[a-z0-9-]{1,30}$/, 'Invalid region'), secretAccountId: secretId }).strict(),
  z.object({ kind: z.literal('gdrive'), folderId: z.string().regex(/^[A-Za-z0-9_-]{5,200}$/, 'Invalid Drive folder ID'), secretAccountId: secretId }).strict(),
  z.object({ kind: z.literal('postgres'), secretAccountId: secretId }).strict(),
]);
export type TeamStoreConfig = z.infer<typeof teamStoreSchema>;
/** The secret variable each kind of place needs. */
export const STORE_SECRET: Record<'git' | 's3' | 'gdrive' | 'postgres', string> = { git: 'GH_TOKEN', s3: 'AWS_ACCESS_KEY_ID', gdrive: 'GOOGLE_CREDENTIALS_JSON', postgres: 'DATABASE_URL' };

export interface EntryKey { role: string | null; folder: string | null; topic: string }
export interface Entry extends EntryKey { text: string; revision: number }
export interface StoreChange { key: EntryKey; text: string | null }
export interface TeamStore {
  /** Proves the place can be reached and written, or throws saying what to fix. */
  test(): Promise<string>;
  /** Writes (or, for text null, removes) these topics and rewrites the INDEX.md of their folders, or of every folder. */
  apply(changes: StoreChange[], all: Entry[], message: string, everyIndex?: boolean): Promise<void>;
  /** What the place holds now, and anything in it that is not a topic. */
  read(): Promise<{ entries: Array<EntryKey & { text: string }>; stray: string[] }>;
}

export function entryPath(key: EntryKey): string {
  return [key.role === null ? 'memory' : `member-memory/${key.role}`, ...(key.folder ? [key.folder] : []), `${key.topic}.md`].join('/');
}
function pathEntry(rel: string): EntryKey | null {
  const parts = rel.split('/');
  let role: string | null = null;
  if (parts[0] === 'memory') parts.shift();
  else if (parts[0] === 'member-memory' && TEAM_ROLE_PATTERN.test(parts[1] ?? '')) { role = parts[1]; parts.splice(0, 2); }
  else return null;
  const file = parts.pop() ?? '', topic = file.slice(0, -3), folder = parts[0] ?? null;
  if (parts.length > 1 || !file.endsWith('.md') || !TOPIC_NAME.test(topic) || (folder !== null && !TOPIC_NAME.test(folder))) return null;
  return { role, folder, topic };
}

/** A place that holds files by relative path. */
interface Files {
  list(): Promise<string[]>;
  read(rel: string): Promise<string | null>;
  apply(changes: Array<[string, string | null]>, message: string): Promise<void>;
  test(): Promise<string>;
}

function fileStore(files: Files, prefix = ''): TeamStore {
  return {
    test: () => files.test(),
    async apply(changes, all, message, everyIndex = false) {
      const dirs = new Set((everyIndex ? all : changes.map(change => change.key)).map(key => path.posix.dirname(entryPath(key))));
      if (everyIndex) dirs.add('memory');
      const out: Array<[string, string | null]> = changes.map(change => [prefix + entryPath(change.key), change.text]);
      for (const dir of dirs) {
        const topics = all.filter(entry => path.posix.dirname(entryPath(entry)) === dir).map(entry => ({ name: entry.topic, description: parseTopic(entry.topic, entry.text).description }));
        out.push([`${prefix}${dir}/INDEX.md`, indexText(topics)]);
      }
      await files.apply(out, message);
    },
    async read() {
      const entries: Array<EntryKey & { text: string }> = [], stray: string[] = [];
      for (const rel of await files.list()) {
        if (path.posix.basename(rel) === 'INDEX.md') continue;
        const key = pathEntry(rel);
        if (!key) { stray.push(rel); continue; }
        const text = await files.read(rel);
        if (text !== null) entries.push({ ...key, text });
      }
      return { entries, stray };
    },
  };
}

/** Runs a tool with its credentials in the environment, never on the command line. */
function run(command: string, args: string[], env: NodeJS.ProcessEnv, input = '', cwd = os.tmpdir()): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, timeout: 120_000 });
    let out = '', err = '';
    child.stdout.on('data', data => { out += data; });
    child.stderr.on('data', data => { err += data; });
    child.on('error', error => reject(new TeamError(`${command} could not run: ${error.message}`, 502)));
    child.on('close', code => code === 0 ? resolve(out) : reject(new TeamError(`${command} ${args.find(a => !a.startsWith('-')) ?? ''} failed: ${err.replace(/\/\/[^/\s]*@/g, '//').trim().slice(0, 300)}`, 502)));
    // A tool may exit without reading its input; its exit code reports the outcome.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
function secret(accountId: string, name: string): string {
  const value = secretAccountVariable([accountId], name);
  if (!value) throw new TeamError(`The chosen secret account has no ${name}`, 400);
  return value;
}

// ── Folder, optionally a git repository ─────────────────────────────────────────────────────────────

interface GitRemote { repo: string; token: string | null }
function gitEnv(token: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (token) Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` });
  return env;
}
const git = (root: string, remote: GitRemote, args: string[], input = '', index?: string) => run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Joint Bob', '-c', 'user.email=team-memory@joint-bob.local', ...args], { ...gitEnv(remote.token), ...(index ? { GIT_INDEX_FILE: index } : {}) }, input, root);
const exists = (file: string) => stat(file).then(() => true, () => false);

/** The local repository and the branch the team pushes to: the remote's default branch, or main for an empty repository. */
async function gitPrepare(root: string, remote: GitRemote): Promise<string> {
  if (!await exists(path.join(root, '.git'))) await git(root, remote, ['init', '-q', '-b', 'main']);
  const remotes = await git(root, remote, ['remote']);
  await git(root, remote, ['remote', remotes.split('\n').includes('origin') ? 'set-url' : 'add', 'origin', remote.repo]);
  const saved = await git(root, remote, ['config', '--get', 'joint-bob.branch']).catch(() => '');
  const savedRepo = await git(root, remote, ['config', '--get', 'joint-bob.repo']).catch(() => '');
  if (saved.trim() && savedRepo.trim() === remote.repo) return saved.trim();
  const head = /ref: refs\/heads\/(\S+)\s+HEAD/.exec(await git(root, remote, ['ls-remote', '--symref', 'origin', 'HEAD']))?.[1];
  const branch = head ?? 'main';
  await git(root, remote, ['config', 'joint-bob.branch', branch]);
  await git(root, remote, ['config', 'joint-bob.repo', remote.repo]);
  return branch;
}
/**
 * The repository is shared: each team keeps its files under its own folder (`teams/<team id>/`), so several teams can use
 * one repository. Each commit is made on the remote's latest history and replaces only this team's paths; when another
 * team pushed in between, the push is refused and made again on the new history.
 */
async function gitCommit(root: string, remote: GitRemote, pathspecs: string[], message: string, folder: string): Promise<void> {
  const branch = await gitPrepare(root, remote);
  // A repository this team used before teams had folders keeps the team's memory at its top level: the first commit moves it.
  const legacy = !(await git(root, remote, ['config', '--get', 'joint-bob.folder']).catch(() => '')).trim() && (await git(root, remote, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false));
  const index = path.join(root, '.git', `joint-bob-index-${randomUUID()}`);
  try {
    const present = (await Promise.all(pathspecs.map(async spec => await exists(path.join(root, spec)) ? spec : ''))).filter(Boolean);
    if (present.length) await git(root, remote, ['add', '-A', '--', ...present], '', index);
    const own = (await git(root, remote, ['ls-tree', '-r', '-z', (await git(root, remote, ['write-tree'], '', index)).trim()])).split('\0').filter(Boolean)
      .map(line => { const [meta, file] = line.split('\t'); const [mode, , hash] = meta.split(' '); return `${mode} ${hash}\t${folder}/${file}\0`; }).join('');
    for (let attempt = 1; ; attempt++) {
      await rm(index, { force: true });
      const known = (await git(root, remote, ['ls-remote', 'origin', `refs/heads/${branch}`])).trim();
      if (known) { await git(root, remote, ['fetch', '-q', 'origin', branch]); await git(root, remote, ['read-tree', 'FETCH_HEAD'], '', index); }
      const base = known ? (await git(root, remote, ['rev-parse', 'FETCH_HEAD'])).trim() : null;
      const replaced = [...pathspecs.map(spec => `${folder}/${spec}`), ...(legacy ? pathspecs : [])];
      await git(root, remote, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...replaced], '', index);
      if (own) await git(root, remote, ['update-index', '-z', '--index-info'], own, index);
      const tree = (await git(root, remote, ['write-tree'], '', index)).trim();
      if (base && tree === (await git(root, remote, ['rev-parse', `${base}^{tree}`])).trim()) break;
      const commit = (await git(root, remote, ['commit-tree', tree, ...(base ? ['-p', base] : []), '-m', message])).trim();
      const pushed = await git(root, remote, ['push', '-q', 'origin', `${commit}:refs/heads/${branch}`]).then(() => true, error => { if (attempt >= 5) throw error; return false; });
      if (pushed) break;
    }
    await git(root, remote, ['config', 'joint-bob.folder', folder]);
  } finally { await rm(index, { force: true }); }
}

async function writeAtomically(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try { await writeFile(temporary, text, { mode: 0o600 }); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }); }
}
async function walk(root: string, rel: string): Promise<string[]> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) found.push(...await walk(root, child)); else found.push(child);
  }
  return found;
}
const OWN_NAMES = new Set(['memory', 'member-memory', '.git', 'backups']);
/** `folder` is where the team's files go inside the git repository. */
export function folderFiles(root: string, remote: (GitRemote & { folder: string }) | null, pathspecs = ['memory', 'member-memory']): Files {
  return {
    list: async () => [...await walk(root, 'memory'), ...await walk(root, 'member-memory')],
    read: rel => readFile(path.join(root, rel), 'utf8').catch(() => null),
    async apply(changes, message) {
      for (const [rel, text] of changes) {
        if (text === null) await rm(path.join(root, rel), { force: true });
        else await writeAtomically(path.join(root, rel), text);
      }
      if (remote) await gitCommit(root, remote, pathspecs, message, remote.folder);
    },
    async test() {
      // A folder that holds anything else is refused: git would take it over.
      const names = await readdir(root).catch(() => [] as string[]);
      if (names.some(name => !OWN_NAMES.has(name))) throw new TeamError('Pick an empty folder, or one that already holds team memory', 400);
      await mkdir(root, { recursive: true });
      const probe = path.join(root, `.write-test-${randomUUID()}`);
      await writeFile(probe, 'ok').catch(() => { throw new TeamError(`Joint Bob cannot write to ${root}`, 400); });
      await rm(probe, { force: true });
      if (!remote) return 'Folder writable';
      await git(os.tmpdir(), remote, ['ls-remote', remote.repo]);
      return 'Folder writable · repository reachable';
    },
  };
}

// ── Amazon S3, through its REST API signed with the account's keys ─────────────────────────────────

export function s3Files(bucket: string, prefix: string, region: string, accountId: string, checkVersioning = true): Files {
  const session = secretAccountVariable([accountId], 'AWS_SESSION_TOKEN');
  const credentials: S3Credentials = { accessKeyId: secret(accountId, 'AWS_ACCESS_KEY_ID'), secretAccessKey: secret(accountId, 'AWS_SECRET_ACCESS_KEY'), ...(session ? { sessionToken: session } : {}) };
  // Tests point this at a local stand-in; otherwise it is Amazon S3.
  const target: S3Target = { bucket, region, ...(process.env.JOINT_BOB_S3_ENDPOINT ? { endpoint: process.env.JOINT_BOB_S3_ENDPOINT } : {}) };
  const base = prefix.replace(/^\/+|\/+$/g, '') ? `${prefix.replace(/^\/+|\/+$/g, '')}/` : '';
  const refused = (error: unknown): never => { throw new TeamError(error instanceof S3Error ? error.message : `Amazon S3 could not be reached: ${error instanceof Error ? error.message : String(error)}`, 502); };
  return {
    list: () => listS3Keys(target, credentials, base).then(keys => keys.map(key => key.slice(base.length)), refused),
    read: rel => getS3Text(target, credentials, base + rel).catch(refused),
    async apply(changes) {
      for (const [rel, text] of changes) {
        await (text === null ? deleteS3Object(target, credentials, base + rel) : putS3Bytes(target, credentials, base + rel, Buffer.from(text), 'text/markdown')).catch(refused);
      }
    },
    async test() {
      if (!checkVersioning) return 'Bucket reachable';
      if (await s3BucketVersioning(target, credentials).catch(refused) !== 'Enabled') throw new TeamError(`Versioning is off for bucket ${bucket}. Turn it on in the S3 console (the bucket → Properties → Bucket Versioning → Enable), then test again.`, 400);
      return 'Bucket reachable · versioning on';
    },
  };
}

// ── Google Drive, through its REST API with the account's token ───────────────────────────────────────

const DRIVE = () => process.env.JOINT_BOB_GOOGLE_DRIVE_ENDPOINT || 'https://www.googleapis.com';
/** Files are kept flat in the Drive folder, named by their path. */
export function driveFiles(folderId: string, accountId: string): Files {
  let token: Promise<string> | undefined;
  const call = async (url: string, init: RequestInit = {}) => {
    token ??= accessToken(credentialsFrom({ GOOGLE_CREDENTIALS_JSON: secret(accountId, 'GOOGLE_CREDENTIALS_JSON') }), undefined, 'https://www.googleapis.com/auth/drive');
    const response = await fetch(`${DRIVE()}${url}`, { ...init, headers: { Authorization: `Bearer ${await token}`, ...init.headers }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new TeamError(`Google Drive refused the request (${response.status})`, 502);
    return response;
  };
  let listed: Promise<Map<string, string>> | undefined;
  const named = async () => {
    const ids = new Map<string, string>();
    let page = '';
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      const body = await (await call(`/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)).json() as { files: Array<{ id: string; name: string }>; nextPageToken?: string };
      for (const file of body.files) ids.set(file.name, file.id);
      page = body.nextPageToken ?? '';
    } while (page);
    return ids;
  };
  const upload = (name: string, text: string) => {
    const boundary = `joint-bob-${randomUUID()}`;
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: text/markdown\r\n\r\n${text}\r\n--${boundary}--`;
    return call('/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  };
  return {
    list: async () => [...(await (listed = named())).keys()],
    async read(rel) { const id = (await (listed ??= named())).get(rel); return id ? (await call(`/drive/v3/files/${id}?alt=media&supportsAllDrives=true`)).text() : null; },
    async apply(changes) {
      const ids = await named();
      listed = undefined;
      for (const [rel, text] of changes) {
        const id = ids.get(rel);
        if (text === null) { if (id) await call(`/drive/v3/files/${id}?supportsAllDrives=true`, { method: 'DELETE' }); }
        else if (id) await call(`/upload/drive/v3/files/${id}?uploadType=media&supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'text/markdown' }, body: text });
        else await upload(rel, text);
      }
    },
    async test() {
      const folder = await (await call(`/drive/v3/files/${folderId}?fields=id,mimeType,capabilities/canAddChildren&supportsAllDrives=true`)).json() as { mimeType?: string; capabilities?: { canAddChildren?: boolean } };
      if (folder.mimeType !== 'application/vnd.google-apps.folder') throw new TeamError('That Drive ID is not a folder', 400);
      if (!folder.capabilities?.canAddChildren) throw new TeamError('This account cannot add files to the folder. Share it with the account as an editor.', 400);
      return 'Drive folder reachable · can write';
    },
  };
}

// ── Postgres ────────────────────────────────────────────────────────────────────────────────────────

export interface PostgresClient { connect(): Promise<unknown>; query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; end(): Promise<unknown> }
/** The one place a Postgres connection is made, so tests can stand in for it. */
export const postgresConnection = { create: (url: string): PostgresClient => new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 }) };
const TABLE = `CREATE TABLE IF NOT EXISTS joint_bob_team_memory (team_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL, text TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (team_id, role, topic))`;
async function withPostgres<T>(accountId: string, work: (client: PostgresClient) => Promise<T>): Promise<T> {
  const client = postgresConnection.create(secret(accountId, 'DATABASE_URL'));
  try { await client.connect(); return await work(client); }
  catch (error) { throw error instanceof TeamError ? error : new TeamError(`Postgres refused: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`, 502); }
  finally { await client.end().catch(() => undefined); }
}
function postgresStore(teamId: string, accountId: string): TeamStore {
  return {
    test: () => withPostgres(accountId, async client => { await client.query(TABLE); return 'Connected · table ready'; }),
    apply: (changes, all) => withPostgres(accountId, async client => {
      await client.query('BEGIN');
      for (const { key, text } of changes) {
        if (text === null) await client.query('DELETE FROM joint_bob_team_memory WHERE team_id=$1 AND role=$2 AND topic=$3 AND folder=$4', [teamId, key.role ?? '', key.topic, key.folder ?? '']);
        else await client.query(`INSERT INTO joint_bob_team_memory (team_id, role, folder, topic, text, revision, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
          ON CONFLICT (team_id, role, topic) DO UPDATE SET folder=excluded.folder, text=excluded.text, revision=excluded.revision, updated_at=now()`,
        [teamId, key.role ?? '', key.folder ?? '', key.topic, text, all.find(entry => entry.role === key.role && entry.topic === key.topic)?.revision ?? 0]);
      }
      await client.query('COMMIT');
    }),
    read: () => withPostgres(accountId, async client => {
      const { rows } = await client.query('SELECT role, folder, topic, text FROM joint_bob_team_memory WHERE team_id=$1', [teamId]);
      return { entries: rows.map(row => ({ role: (row.role as string) || null, folder: (row.folder as string) || null, topic: row.topic as string, text: row.text as string })), stray: [] };
    }),
  };
}

/** The team's own folder in a git repository that several teams may share. */
export const teamRepositoryFolder = (teamId: string) => `teams/${teamId}`;

/** The store a configuration names. teamDirectory is where the working copy lives, the default folder. */
export function openTeamStore(teamId: string, teamDirectory: string, config: TeamStoreConfig): TeamStore {
  if (config.kind === 'folder') return fileStore(folderFiles(config.path ?? teamDirectory, config.git ? { repo: config.git.repo, token: config.git.secretAccountId ? secret(config.git.secretAccountId, 'GH_TOKEN') : null, folder: teamRepositoryFolder(teamId) } : null));
  if (config.kind === 's3') return fileStore(s3Files(config.bucket, config.prefix, config.region, config.secretAccountId));
  if (config.kind === 'gdrive') return fileStore(driveFiles(config.folderId, config.secretAccountId));
  return postgresStore(teamId, config.secretAccountId);
}

/** A backup target holds dated snapshots: each run copies every topic under its own date folder. */
export function openBackupStore(teamId: string, kind: 'github' | 's3' | 'gdrive', target: string, accountId: string, workDirectory: string, stamp: string): TeamStore {
  const prefix = `${stamp}/`;
  if (kind === 'github') return fileStore(folderFiles(workDirectory, { repo: target, token: secret(accountId, 'GH_TOKEN'), folder: teamRepositoryFolder(teamId) }, [stamp]), prefix);
  if (kind === 's3') {
    const match = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,62})\/?(.*)$/.exec(target);
    if (!match) throw new TeamError('An S3 backup target looks like s3://bucket/folder', 400);
    const region = secretAccountVariable([accountId], 'AWS_REGION') ?? secretAccountVariable([accountId], 'AWS_DEFAULT_REGION') ?? 'us-east-1';
    return fileStore(s3Files(match[1], match[2], region, accountId, false), prefix);
  }
  return fileStore(driveFiles(/folders\/([A-Za-z0-9_-]+)/.exec(target)?.[1] ?? target, accountId), prefix);
}
