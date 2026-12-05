import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fixture } from './assistant-team-fixture.js';
import { saveSecretAccount } from '../src/secrets.js';
import { deleteTeamMemory, listTeamMemoryTopics, teamMemoryDigest, teamMemoryRoot, writeTeamMemory } from '../src/assistant-teams/memory.js';
import { addTeamBackup, readTeamStorage, retryTeamMemoryPending, runDueTeamStorageWork, runTeamIndexCheck, saveShortTermLimits, saveTeamStore, teamStorageView, testTeamStore } from '../src/assistant-teams/memory-storage.js';
import { postgresConnection } from '../src/assistant-teams/memory-stores.js';
import { addShortTermNote, dropShortTermNote, listShortTermNotes } from '../src/assistant-teams/short-term-memory.js';
import { conversationDatabase } from '../src/assistant-teams/conversations.js';

const scratch = mkdtempSync(path.join(os.tmpdir(), 'team-memory-storage-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));
const topic = (name: string, body: string, extra: object = {}) => ({ topic: name, expectedRevision: 0, description: `${name} notes`, body, sourceMessageIds: [], ...extra });
const gitShow = (repo: string, file: string) => execFileSync('git', ['--git-dir', repo, 'show', `main:${file}`], { encoding: 'utf8' });

test('folder with git: every commit is committed and pushed; a failed push stays pending and is retried', async () => {
  const f = await fixture(), repo = path.join(scratch, 'memory.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repo]);
  const token = await saveSecretAccount({ label: 'memory repo', provider: 'github', variables: [{ name: 'GH_TOKEN', kind: 'value', value: 'synthetic-gh-token' }] });
  await writeTeamMemory(f.member, topic('before-git', 'Written before git was chosen'));
  await saveTeamStore(f.team.id, { kind: 'folder', path: null, git: { repo, secretAccountId: token.id } });
  assert.match(gitShow(repo, 'memory/before-git.md'), /Written before git was chosen/, 'switching copies every current topic');
  await writeTeamMemory(f.member, topic('clients', 'Acme pays on the 5th', { folder: 'billing' }));
  assert.match(gitShow(repo, 'memory/billing/clients.md'), /Acme pays/);
  assert.match(gitShow(repo, 'memory/billing/INDEX.md'), /\[\[clients\]\] — clients notes/);
  const commits = execFileSync('git', ['--git-dir', repo, 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim();
  assert.equal(commits, '2', 'one commit for the copy, one for the change');

  renameSync(repo, `${repo}.away`);
  await writeTeamMemory(f.member, topic('offline', 'Written while the remote was away'));
  assert.equal((await teamStorageView(f.team.id)).pending, 1, 'the commit stands; the copy waits');
  assert.equal(await retryTeamMemoryPending(f.team.id), 1, 'still pending while the remote is away');
  renameSync(`${repo}.away`, repo);
  assert.equal(await retryTeamMemoryPending(f.team.id), 0);
  assert.match(gitShow(repo, 'memory/offline.md'), /while the remote was away/);
});

/** An `aws` stand-in on PATH that keeps objects in a folder, logs its arguments, and reports the bucket's versioning. */
function fakeAws() {
  const dir = mkdtempSync(path.join(scratch, 'aws-')), state = path.join(dir, 'state');
  mkdirSync(state);
  writeFileSync(path.join(dir, 'aws'), `#!${process.execPath}
const fs=require('fs'),path=require('path'),state=${JSON.stringify(state)},a=process.argv.slice(2);
fs.appendFileSync(path.join(state,'log'),JSON.stringify({argv:a,key:process.env.AWS_ACCESS_KEY_ID??null})+'\\n');
const arg=n=>a[a.indexOf(n)+1],file=u=>{const m=/^s3:\\/\\/([^/]+)\\/(.*)$/.exec(u);return path.join(state,'objects',m[1],m[2]);};
if(a[1]==='get-bucket-versioning'){try{process.stdout.write(fs.readFileSync(path.join(state,'versioning'),'utf8'));}catch{}}
else if(a[1]==='list-objects-v2'){const root=path.join(state,'objects',arg('--bucket')),keys=[];
 const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else keys.push(path.relative(root,p));}};
 if(fs.existsSync(root))walk(root);const found=keys.filter(k=>k.startsWith(arg('--prefix')));if(found.length)process.stdout.write(JSON.stringify({Contents:found.map(Key=>({Key}))}));}
else if(a[0]==='s3'&&a[1]==='cp'&&a[2]==='-'){const t=file(a[3]);fs.mkdirSync(path.dirname(t),{recursive:true});fs.writeFileSync(t,fs.readFileSync(0));}
else if(a[0]==='s3'&&a[1]==='cp'){try{process.stdout.write(fs.readFileSync(file(a[2])));}catch{process.stderr.write('NoSuchKey');process.exit(1);}}
else if(a[0]==='s3'&&a[1]==='rm')fs.rmSync(file(a[2]),{force:true});
else{process.stderr.write('unknown '+a.join(' '));process.exit(2);}
`);
  chmodSync(path.join(dir, 'aws'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  return {
    state, object: (key: string) => readFileSync(path.join(state, 'objects', key), 'utf8'), has: (key: string) => existsSync(path.join(state, 'objects', key)),
    versioning: (status: string | null) => writeFileSync(path.join(state, 'versioning'), status ? JSON.stringify({ Status: status }) : ''),
    log: () => readFileSync(path.join(state, 'log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    restore: () => { process.env.PATH = saved; },
  };
}
const awsAccount = () => saveSecretAccount({ label: 'memory bucket', provider: 'aws', variables: [{ name: 'AWS_ACCESS_KEY_ID', kind: 'value', value: 'AKIASYNTHETICKEY' }, { name: 'AWS_SECRET_ACCESS_KEY', kind: 'value', value: 'synthetic-aws-secret-value' }] });

test('S3 needs versioning on: absent or suspended is refused, enabled is used, and keys never reach the command line', async () => {
  const f = await fixture(), aws = fakeAws(), account = await awsAccount();
  try {
    const store = { kind: 's3', bucket: 'team-memory', prefix: 'ops', region: 'eu-west-1', secretAccountId: account.id };
    aws.versioning(null);
    await assert.rejects(testTeamStore(f.team.id, store), /Versioning is off for bucket team-memory/);
    aws.versioning('Suspended');
    await assert.rejects(saveTeamStore(f.team.id, store), /Versioning is off/, 'saving runs the test');
    assert.equal((await readTeamStorage(f.team.id)).store.kind, 'folder', 'a refused place is not saved');
    await writeTeamMemory(f.member, topic('runbook', 'Restart the worker first'));
    aws.versioning('Enabled');
    assert.equal(await testTeamStore(f.team.id, store), 'Bucket reachable · versioning on');
    await saveTeamStore(f.team.id, store);
    assert.match(aws.object('team-memory/ops/memory/runbook.md'), /Restart the worker first/);
    await writeTeamMemory(f.member, topic('playbook', 'Ask QA before deploys', { scope: 'member' }), 'qa');
    assert.match(aws.object('team-memory/ops/member-memory/qa/playbook.md'), /Ask QA before deploys/);
    const log = aws.log();
    assert.ok(log.every(call => call.key === 'AKIASYNTHETICKEY'), 'the key is passed in the environment');
    assert.doesNotMatch(JSON.stringify(log.map(call => call.argv)), /AKIASYNTHETICKEY|synthetic-aws-secret-value/);
  } finally { aws.restore(); }
});

async function body(request: IncomingMessage): Promise<string> { let text = ''; for await (const part of request) text += part; return text; }
/** A Google token endpoint and a Drive API that keep files in memory. */
async function fakeDrive(folderId: string) {
  const files = new Map<string, { name: string; text: string }>(), seen: string[] = [];
  let next = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://x'), text = await body(request);
    seen.push(`${request.method} ${url.pathname}`);
    const json = (value: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (url.pathname === '/token') return json({ access_token: 'drive-token' });
    if (request.headers.authorization !== 'Bearer drive-token') return response.writeHead(401).end();
    const id = url.pathname.split('/').at(-1)!;
    if (request.method === 'GET' && url.pathname === `/drive/v3/files/${folderId}`) return json({ id: folderId, mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: true } });
    if (request.method === 'GET' && url.pathname === '/drive/v3/files') return json({ files: [...files].map(([fileId, file]) => ({ id: fileId, name: file.name })) });
    if (request.method === 'GET') return response.end(files.get(id)?.text ?? '');
    if (request.method === 'POST') {
      const [, meta, content] = text.split(/\r\n\r\n/);
      const name = JSON.parse(meta.split('\r\n')[0]).name as string;
      files.set(`f${++next}`, { name, text: content.slice(0, content.lastIndexOf('\r\n--')) });
      return json({});
    }
    if (request.method === 'PATCH') { files.get(id)!.text = text; return json({}); }
    if (request.method === 'DELETE') { files.delete(id); return response.writeHead(204).end(); }
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.JOINT_BOB_GOOGLE_TOKEN_ENDPOINT = `${base}/token`;
  process.env.JOINT_BOB_GOOGLE_DRIVE_ENDPOINT = base;
  return {
    seen, byName: (name: string) => [...files.values()].find(file => file.name === name),
    remove: (name: string) => { for (const [key, file] of files) if (file.name === name) files.delete(key); },
    close: () => { delete process.env.JOINT_BOB_GOOGLE_TOKEN_ENDPOINT; delete process.env.JOINT_BOB_GOOGLE_DRIVE_ENDPOINT; return new Promise(resolve => server.close(resolve)); },
  };
}

test('Google Drive: a service account writes every topic into the chosen folder, and updates replace the file', async () => {
  const f = await fixture(), drive = await fakeDrive('drive-folder-1');
  try {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const credentials = JSON.stringify({ type: 'service_account', client_email: 'memory@example.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
    const account = await saveSecretAccount({ label: 'drive account', provider: 'google', variables: [{ name: 'GOOGLE_CREDENTIALS_JSON', kind: 'value', value: credentials }] });
    await writeTeamMemory(f.member, topic('vendors', 'Use the March price list'));
    await saveTeamStore(f.team.id, { kind: 'gdrive', folderId: 'drive-folder-1', secretAccountId: account.id });
    assert.match(drive.byName('memory/vendors.md')!.text, /March price list/);
    assert.match(drive.byName('memory/INDEX.md')!.text, /\[\[vendors\]\]/);
    await writeTeamMemory(f.member, { ...topic('vendors', 'Use the April price list'), expectedRevision: 1 });
    assert.match(drive.byName('memory/vendors.md')!.text, /April price list/);
    assert.ok(drive.seen.includes('PATCH /upload/drive/v3/files/f1'), drive.seen.join(' | '));
    drive.remove('memory/vendors.md');
    const { check } = await runTeamIndexCheck(f.team.id);
    assert.deepEqual(check!.results.find(result => result.where === 'Google Drive')?.rewritten, ['memory/vendors.md']);
    assert.match(drive.byName('memory/vendors.md')!.text, /April price list/);
  } finally { await drive.close(); }
});

/** A Postgres client stand-in that keeps the one table in a map, at the module's connection boundary. */
function fakePostgres() {
  const rows = new Map<string, Record<string, unknown>>(), statements: string[] = [], original = postgresConnection.create;
  let urls: string[] = [];
  postgresConnection.create = url => { urls.push(url); return {
    connect: async () => undefined, end: async () => undefined,
    async query(text: string, values: unknown[] = []) {
      statements.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
      if (text.startsWith('INSERT')) { const [team_id, role, folder, topic, body, revision] = values; rows.set(`${team_id}|${role}|${topic}`, { team_id, role, folder, topic, text: body, revision }); }
      if (text.startsWith('DELETE')) { const key = `${values[0]}|${values[1]}|${values[2]}`; if (rows.has(key) && (!/folder=\$4/.test(text) || rows.get(key)!.folder === values[3])) rows.delete(key); }
      if (text.startsWith('SELECT')) return { rows: [...rows.values()].filter(row => row.team_id === values[0]) };
      return { rows: [] };
    },
  }; };
  return { rows, statements, urls: () => urls, restore: () => { postgresConnection.create = original; urls = []; } };
}

test('Postgres: the table is created on test, topics are upserted with their folder and revision, and deletes remove the row', async () => {
  const f = await fixture(), db = fakePostgres();
  try {
    const account = await saveSecretAccount({ label: 'memory database', provider: 'postgres', variables: [{ name: 'DATABASE_URL', kind: 'value', value: 'postgres://memory:synthetic@127.0.0.1:5432/memory' }] });
    await writeTeamMemory(f.member, topic('suppliers', 'Prefer local suppliers'));
    await saveTeamStore(f.team.id, { kind: 'postgres', secretAccountId: account.id });
    assert.equal(db.statements[0], 'CREATE TABLE IF', 'the test creates the table');
    assert.deepEqual(db.urls()[0], 'postgres://memory:synthetic@127.0.0.1:5432/memory');
    const key = `${f.team.id}||suppliers`;
    assert.equal(db.rows.get(key)?.revision, 1);
    await writeTeamMemory(f.member, { ...topic('suppliers', 'Prefer local suppliers, then EU'), expectedRevision: 1, folder: 'buying' });
    assert.deepEqual([db.rows.get(key)?.folder, db.rows.get(key)?.revision], ['buying', 2], 'moving a topic keeps its row: the old folder is removed, not the new one');
    await deleteTeamMemory(f.member, 'suppliers', 2);
    assert.equal(db.rows.has(key), false);
  } finally { db.restore(); }
});

test('short-term notes reach only their own member, and are pruned by count and by age', async () => {
  const f = await fixture();
  await addShortTermNote(f.team.id, 'qa', 'QA_NOTE test account is qa-3');
  await addShortTermNote(f.team.id, 'designer', 'DESIGNER_NOTE waiting for the logo');
  const qa = await teamMemoryDigest(f.team.id, 'qa'), designer = await teamMemoryDigest(f.team.id, 'designer');
  assert.match(qa, /Your short-term memory[\s\S]*QA_NOTE/);
  assert.doesNotMatch(qa, /DESIGNER_NOTE/, 'a member never carries another member\'s notes');
  assert.match(designer, /DESIGNER_NOTE/);
  assert.doesNotMatch(designer, /QA_NOTE/);
  assert.doesNotMatch(await teamMemoryDigest(f.team.id, 'support'), /short-term/, 'a member without notes is given none');

  await saveShortTermLimits(f.team.id, { maxItems: 3, days: 7 });
  for (const n of [1, 2, 3, 4]) await addShortTermNote(f.team.id, 'qa', `count note ${n}`);
  assert.deepEqual((await listShortTermNotes(f.team.id, 'qa')).map(note => note.text), ['count note 4', 'count note 3', 'count note 2']);

  const [old] = await listShortTermNotes(f.team.id, 'qa');
  (await conversationDatabase()).prepare('UPDATE assistant_team_short_term SET created_at=? WHERE id=?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), old.id);
  assert.deepEqual((await listShortTermNotes(f.team.id, 'qa')).map(note => note.text), ['count note 3', 'count note 2'], 'a note older than the days kept is gone');
  const [kept] = await listShortTermNotes(f.team.id, 'qa');
  await dropShortTermNote(f.team.id, 'qa', kept.id);
  await assert.rejects(dropShortTermNote(f.team.id, 'designer', (await listShortTermNotes(f.team.id, 'qa'))[0].id), { status: 404 }, 'a member drops only its own notes');
});

test('index check repairs a deleted and an edited file, reports stray files, and writes INDEX.md per folder', async () => {
  const f = await fixture(), root = teamMemoryRoot(f.team.id);
  await writeTeamMemory(f.member, topic('deploys', 'Deploy on Tuesdays', { folder: 'ops' }));
  await writeTeamMemory(f.member, topic('glossary', 'ARR means annual recurring revenue'));
  rmSync(path.join(root, 'ops', 'deploys.md'));
  rmSync(path.join(root, 'ops', 'INDEX.md'));
  writeFileSync(path.join(root, 'glossary.md'), 'hand edited');
  writeFileSync(path.join(root, 'notes.txt'), 'not a topic');
  const { check } = await runTeamIndexCheck(f.team.id);
  const result = check!.results[0];
  assert.deepEqual([result.where, result.rewritten.sort(), result.stray, result.error], ['This machine', ['memory/glossary.md', 'memory/ops/deploys.md'], ['memory/notes.txt'], null]);
  assert.match(readFileSync(path.join(root, 'ops', 'deploys.md'), 'utf8'), /Deploy on Tuesdays/);
  assert.match(readFileSync(path.join(root, 'glossary.md'), 'utf8'), /annual recurring revenue/);
  assert.match(readFileSync(path.join(root, 'ops', 'INDEX.md'), 'utf8'), /\[\[deploys\]\] — deploys notes/);
  assert.doesNotMatch(readFileSync(path.join(root, 'INDEX.md'), 'utf8'), /deploys/, 'each folder has its own index');
  assert.ok(existsSync(path.join(root, 'notes.txt')), 'stray files are reported, never deleted');
});

test('search matches topic, folder, description and body regardless of case; folders come back with each topic', async () => {
  const f = await fixture();
  await writeTeamMemory(f.member, topic('pricing', 'Quarterly review of the price list', { folder: 'sales' }));
  await writeTeamMemory(f.member, { ...topic('holidays', 'Office closed in August'), description: 'Calendar of CLOSURES' });
  const names = async (q: string) => (await listTeamMemoryTopics(f.member, 0, 50, null, q)).map(item => item.name);
  assert.deepEqual(await names('QUARTERLY'), ['pricing'], 'body');
  assert.deepEqual(await names('closures'), ['holidays'], 'description');
  assert.deepEqual(await names('HOLI'), ['holidays'], 'topic name');
  assert.deepEqual(await names('Sales'), ['pricing'], 'folder');
  assert.deepEqual(await names('nothing like this'), []);
  assert.deepEqual((await listTeamMemoryTopics(f.member)).map(item => [item.name, item.folder]), [['holidays', null], ['pricing', 'sales']]);
});

test('backups run when due: a dated snapshot of every topic, not again before the schedule says', async () => {
  const f = await fixture(), aws = fakeAws(), repo = path.join(scratch, 'backup.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repo]);
  try {
    const account = await awsAccount(), token = await saveSecretAccount({ label: 'backup repo', provider: 'github', variables: [{ name: 'GH_TOKEN', kind: 'value', value: 'synthetic-backup-token' }] });
    await writeTeamMemory(f.member, topic('contracts', 'Renewals are in June', { folder: 'legal' }));
    await addTeamBackup(f.team.id, { kind: 's3', target: 's3://backups/team', secretAccountId: account.id, schedule: 'hourly' });
    await addTeamBackup(f.team.id, { kind: 'github', target: repo, secretAccountId: token.id, schedule: 'daily' });
    const now = new Date('2026-12-05T03:00:00Z');
    await runDueTeamStorageWork(now);
    let storage = await readTeamStorage(f.team.id);
    assert.deepEqual(storage.backups.map(b => [b.kind, b.lastRunAt, b.lastOk]), [['s3', now.toISOString(), true], ['github', now.toISOString(), true]], storage.backups.map(b => b.lastMessage).join(' | '));
    assert.match(aws.object('backups/team/2026-12-05T03-00/memory/legal/contracts.md'), /Renewals are in June/);
    assert.match(gitShow(repo, '2026-12-05T03-00/memory/legal/contracts.md'), /Renewals are in June/);
    assert.equal(storage.check?.at, now.toISOString(), 'the daily index check ran too');

    await runDueTeamStorageWork(new Date(now.getTime() + 30 * 60_000));
    assert.equal(aws.has('backups/team/2026-12-05T03-30'), false, 'not due within the hour');
    await runDueTeamStorageWork(new Date(now.getTime() + 61 * 60_000));
    storage = await readTeamStorage(f.team.id);
    assert.ok(aws.has('backups/team/2026-12-05T04-01/memory/legal/contracts.md'), 'the hourly backup ran again');
    assert.equal(storage.backups[1].lastRunAt, now.toISOString(), 'the daily one waits for its day');
  } finally { aws.restore(); }
});

test('only secret accounts the person can see are accepted, and a custom folder must be empty or team memory', async () => {
  const f = await fixture();
  await assert.rejects(testTeamStore(f.team.id, { kind: 'postgres', secretAccountId: 'no-such-account' }), { status: 404 });
  const busy = mkdtempSync(path.join(scratch, 'busy-'));
  writeFileSync(path.join(busy, 'unrelated.txt'), 'keep');
  await assert.rejects(testTeamStore(f.team.id, { kind: 'folder', path: busy, git: null }), /empty folder/);
  const empty = path.join(scratch, 'custom-memory');
  await writeTeamMemory(f.member, topic('custom', 'Kept in a chosen folder'));
  await saveTeamStore(f.team.id, { kind: 'folder', path: empty, git: null });
  assert.match(readFileSync(path.join(empty, 'memory', 'custom.md'), 'utf8'), /chosen folder/);
});
