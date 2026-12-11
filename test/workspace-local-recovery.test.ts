import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retainWorkspaceRevision, restoreWorkspaceRevision, stageWorkspacePayload, resumeWorkspaceMaterialization } from '../src/workspace-local-recovery.js';

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tree = path.join(root, 'worktree'), store = path.join(root, 'recovery');
  await fs.mkdir(tree);
  await fs.mkdir(path.join(tree, '.joint-bob-baseline'));
  await fs.writeFile(path.join(tree, '.joint-bob-baseline', 'script'), 'before');
  await fs.writeFile(path.join(tree, 'script'), 'after', {mode: 0o755});
  await fs.symlink('script', path.join(tree, 'link'));
  await fs.writeFile(path.join(tree, 'untracked'), Buffer.from([0, 255]));
  return {root, tree, store};
}

test('recovery retains baseline, untracked bytes, executable and link independently of the working folder', async t => {
  const {root,tree,store} = await fixture(t);
  const a = await retainWorkspaceRevision(tree, store);
  assert.equal(await retainWorkspaceRevision(tree, store), a);
  await fs.writeFile(path.join(tree, 'untracked'), 'new bytes');
  assert.notEqual(await retainWorkspaceRevision(tree, store), a);
  await fs.rm(tree,{recursive:true});
  const target = path.join(root, 'restored');
  await restoreWorkspaceRevision(store,a,target);
  assert.deepEqual(await fs.readFile(path.join(target,'untracked')),Buffer.from([0,255]));
  assert.equal(await fs.readFile(path.join(target,'.joint-bob-baseline','script'),'utf8'),'before');
  assert.equal(await fs.readFile(path.join(target,'script'),'utf8'),'after');
  assert.ok((await fs.stat(path.join(target,'script'))).mode & 0o100);
  assert.equal(await fs.readlink(path.join(target,'link')),'script');
});

test('excluded data prevents recovery instead of silently dropping or archiving it',async t=>{
  const {tree,store}=await fixture(t);
  await fs.writeFile(path.join(tree,'.env'),'fixture only');
  await assert.rejects(retainWorkspaceRevision(tree,store),/excluded/);
  assert.equal(await fs.readFile(path.join(tree,'.env'),'utf8'),'fixture only');
});

test('payload staging preserves metadata and refuses disposal when a file changed after retention', async t => {
  const {root,tree,store} = await fixture(t);
  const meta = path.join(tree,'.joint-bob-worktree');
  await fs.mkdir(meta); await fs.writeFile(path.join(meta,'worktree.json'),'identity');
  const rev = await retainWorkspaceRevision(tree,store);
  await fs.writeFile(path.join(tree,'script'),'changed');
  const staged = path.join(root,'quarantine');
  await assert.rejects(stageWorkspacePayload(tree,store,rev,staged),/changed/);
  assert.equal(await fs.readFile(path.join(staged,'script'),'utf8'),'changed');
  assert.equal(await fs.readFile(path.join(meta,'worktree.json'),'utf8'),'identity');
});

test('interrupted restore resumes in place without overwriting a local edit', async t => {
  const {root,tree,store} = await fixture(t);
  const revision = await retainWorkspaceRevision(tree,store);
  const staging = path.join(root,'restore-stage'), destination = path.join(root,'same-id');
  await fs.mkdir(destination);
  await restoreWorkspaceRevision(store,revision,staging);
  await fs.rename(path.join(staging,'script'),path.join(destination,'script'));
  await fs.writeFile(path.join(destination,'script'),'local edit');
  await assert.rejects(resumeWorkspaceMaterialization(destination,store,revision,staging),/changed|mismatch/);
  assert.equal(await fs.readFile(path.join(destination,'script'),'utf8'),'local edit');
  await fs.writeFile(path.join(destination,'script'),'after');
  await resumeWorkspaceMaterialization(destination,store,revision,staging);
  assert.deepEqual(await fs.readFile(path.join(destination,'untracked')),Buffer.from([0,255]));
});

test('restore refuses a nonempty destination and never overwrites an existing file',async t=>{
  const {tree,store}=await fixture(t);
  const a=await retainWorkspaceRevision(tree,store);
  await assert.rejects(restoreWorkspaceRevision(store,a,tree),{code:'EEXIST'});
  assert.equal(await fs.readFile(path.join(tree,'script'),'utf8'),'after');
});
