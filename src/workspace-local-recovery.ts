import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { copyAllowed } from './task-workspaces.js';
import { WORKTREE_META_DIR } from './worktree-filters.js';

// This private, node-local store never shares files or writes to the project's Git repository.
// The caller must quiesce writers and verify the revision again before discarding a working copy.
type Entry = [name: string, kind: 'dir' | 'file' | 'link', mode: number, content: string];
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const maxFile = 60 * 1024 * 1024;

function verifiedBlob(db: DatabaseSync, hash: string): Buffer {
  const row = db.prepare('SELECT data FROM blobs WHERE hash=?').get(hash);
  if (!(row?.data instanceof Uint8Array)) throw new Error('Missing workspace recovery blob');
  const bytes = gunzipSync(row.data, {maxOutputLength: maxFile});
  if (digest(bytes) !== hash) throw new Error('Workspace recovery blob failed verification');
  return bytes;
}

async function capture(db: DatabaseSync, root: string, write: boolean): Promise<Entry[]> {
  const manifest: Entry[] = [];
  const put = db.prepare('INSERT INTO blobs(hash,data) VALUES(?,?)');
  const has = db.prepare('SELECT 1 FROM blobs WHERE hash=?');
  async function visit(dir: string) {
    for (const name of (await fs.readdir(path.join(root, dir))).sort()) {
      if (!dir && name === WORKTREE_META_DIR) continue; // shared identity and conversations stay resident
      const rel = path.join(dir, name), full = path.join(root, rel);
      const st = await fs.lstat(full), mode = st.mode & 0o777;
      const appMarker = (rel === '.joint-bob' && st.isDirectory()) || (rel === '.joint-bob/worktree-local-files.json' && st.isFile());
      if (!appMarker && !copyAllowed(root, full)) throw new Error('Cannot release workspace with excluded local data');
      if (st.isDirectory()) { manifest.push([rel,'dir',mode,'']); await visit(rel); continue; }
      if (st.isSymbolicLink()) { manifest.push([rel,'link',mode,await fs.readlink(full)]); continue; }
      if (!st.isFile() || st.size > maxFile || st.nlink !== 1) throw new Error('Unsupported workspace recovery file');
      const handle = await fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await handle.stat();
        if (before.dev !== st.dev || before.ino !== st.ino || before.ctimeMs !== st.ctimeMs) throw new Error('Workspace changed during recovery');
        const bytes = await handle.readFile();
        if (bytes.length !== st.size || (await handle.stat()).ctimeMs !== st.ctimeMs) throw new Error('Workspace changed during recovery');
        const hash = digest(bytes);
        if (!has.get(hash)) {
          if (!write) throw new Error('Workspace changed after retention; staged files kept');
          put.run(hash, gzipSync(bytes));
        }
        verifiedBlob(db, hash);
        manifest.push([rel,'file',mode,hash]);
      } finally { await handle.close(); }
    }
  }
  await visit('');
  return manifest;
}

/** Returns a content-addressed recovery revision only after the entire transaction commits. */
export async function retainWorkspaceRevision(root: string, store: string): Promise<string> {
  await fs.mkdir(store,{recursive:true,mode:0o700});
  const db = new DatabaseSync(path.join(store,'revisions.sqlite'));
  try {
    db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY,data BLOB NOT NULL); CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,manifest TEXT NOT NULL); BEGIN IMMEDIATE');
    const manifest = JSON.stringify(await capture(db,root,true));
    const id = digest(manifest);
    db.prepare('INSERT OR IGNORE INTO revisions VALUES(?,?)').run(id,manifest);
    if (db.prepare('SELECT manifest FROM revisions WHERE id=?').get(id)?.manifest !== manifest) throw new Error('Workspace recovery manifest failed verification');
    db.exec('COMMIT');
    return id;
  } finally { db.close(); }
}

/** Only after the release fence is durable. Any failure leaves staged bytes intact. */
export async function stageWorkspacePayload(root: string, store: string, revision: string, staging: string): Promise<void> {
  const db = new DatabaseSync(path.join(store,'revisions.sqlite'), {readOnly:true});
  try {
    const manifest = db.prepare('SELECT manifest FROM revisions WHERE id=?').get(revision)?.manifest;
    if (typeof manifest !== 'string' || digest(manifest) !== revision) throw new Error('Invalid workspace recovery revision');
    const source = await fs.realpath(root), parent = await fs.realpath(path.dirname(staging));
    if (parent === source || parent.startsWith(source + path.sep)) throw new Error('Staging must be outside the workspace');
    await fs.mkdir(staging,{mode:0o700});
    for (const name of await fs.readdir(root)) {
      if (name !== WORKTREE_META_DIR) await fs.rename(path.join(root,name),path.join(staging,name));
    }
    if (JSON.stringify(await capture(db,staging,false)) !== manifest) throw new Error('Workspace changed after retention; staged files kept');
  } finally { db.close(); }
}

/** With writers fenced, verify both halves before continuing interrupted top-level renames. */
export async function resumeWorkspaceMaterialization(root: string, store: string, revision: string, staging: string): Promise<void> {
  const db = new DatabaseSync(path.join(store,'revisions.sqlite'),{readOnly:true});
  try {
    const raw = db.prepare('SELECT manifest FROM revisions WHERE id=?').get(revision)?.manifest;
    if (typeof raw !== 'string' || digest(raw) !== revision) throw new Error('Invalid workspace recovery revision');
    const expected = new Map<string,string>((JSON.parse(raw) as Entry[]).map(e => [e[0],JSON.stringify(e)]));
    for (const directory of [root,staging]) {
      for (const entry of await capture(db,directory,false)) {
        if (expected.get(entry[0]) !== JSON.stringify(entry)) throw new Error('Workspace restore mismatch; files kept');
        expected.delete(entry[0]);
      }
    }
    if (expected.size) throw new Error('Workspace restore incomplete; files kept');
    for (const name of await fs.readdir(staging)) {
      if (name === WORKTREE_META_DIR) throw new Error('Unexpected staged metadata');
      await fs.rename(path.join(staging,name),path.join(root,name));
    }
  } finally { db.close(); }
}

/** Restore into a new private staging directory. Never merge an archive into an existing directory. */
export async function restoreWorkspaceRevision(store: string,id: string,target: string): Promise<void> {
  const db = new DatabaseSync(path.join(store,'revisions.sqlite'),{readOnly:true});
  try {
    const raw = db.prepare('SELECT manifest FROM revisions WHERE id=?').get(id)?.manifest;
    if (typeof raw !== 'string' || digest(raw) !== id) throw new Error('Invalid workspace recovery revision');
    const entries: Entry[] = JSON.parse(raw);
    await fs.mkdir(target,{mode:0o700});
    try {
      const directories: Entry[] = [];
      for (const entry of entries) {
        const [name,kind,mode,content] = entry;
        if (path.isAbsolute(name) || name.split(path.sep).some(part => !part || part==='..' || part==='.')) throw new Error('Invalid workspace recovery path');
        const full = path.join(target,name);
        if (kind==='dir') { await fs.mkdir(full,{mode:0o700}); directories.push(entry); }
        else if (kind==='link') await fs.symlink(content,full);
        else if (kind==='file') { await fs.writeFile(full,verifiedBlob(db,content),{flag:'wx',mode:0o600}); await fs.chmod(full,mode); }
        else throw new Error('Invalid workspace recovery entry');
      }
      for (const [name,,mode] of directories.reverse()) await fs.chmod(path.join(target,name),mode);
    } catch (error) { await fs.rm(target,{recursive:true,force:true}); throw error; }
  } finally { db.close(); }
}
