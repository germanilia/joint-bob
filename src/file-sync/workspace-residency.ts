import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { WORKTREE_META_DIR } from '../worktree-filters.js';
import { retainWorkspaceRevision, restoreWorkspaceRevision, resumeWorkspaceMaterialization, stageWorkspacePayload } from '../workspace-local-recovery.js';
import type { FileSyncDb } from './db.js';

// Offline transition primitives. Callers must hold exclusive use of this local tree and pause
// scanning/apply through the transition. These are not shared delete or transfer operations.
async function workspaceRoot(db: FileSyncDb, key: string, id: string) {
  z.string().uuid().parse(id);
  const share = db.share(key);
  if (share?.kind !== 'worktrees') throw new Error('Not a local worktree share');
  const root = path.join(await fs.realpath(share.root),id);
  if (await fs.realpath(root) !== root || !(await fs.lstat(path.join(root,WORKTREE_META_DIR))).isDirectory()) {
    throw new Error('Workspace identity missing or replaced');
  }
  return root;
}

export async function releaseQuiescentWorkspace(db: FileSyncDb, key: string, id: string, store: string): Promise<void> {
  const root = await workspaceRoot(db,key,id);
  if (db.releasedWorkspaces(key).has(id)) throw new Error('A release is already recorded');
  const revision = await retainWorkspaceRevision(root,store);
  // Stage on the same filesystem. A cross-device rename refuses without deleting the source.
  const stage = path.join(store,`releasing-${id}`);
  db.writeTx(() => db.recordWorkspaceRelease(key,id,revision));
  await fs.writeFile(path.join(store,`retained-${id}`),revision,{flag:'wx',mode:0o600,flush:true});
  await stageWorkspacePayload(root,store,revision,stage);
  await fs.rm(stage,{recursive:true});
}

export async function restoreQuiescentWorkspace(db: FileSyncDb, key: string, id: string, store: string): Promise<void> {
  const root = await workspaceRoot(db,key,id);
  const revision = db.releasedWorkspaces(key).get(id);
  if (!revision) throw new Error('No release recorded for this workspace');
  const staging = path.join(store,`restoring-${id}`);
  // An interrupted release may contain bytes newer than the recovery revision. Never overwrite them.
  const interrupted = path.join(store,`releasing-${id}`);
  if ((await fs.readdir(store)).includes(path.basename(interrupted))) {
    await resumeWorkspaceMaterialization(root,store,revision,interrupted);
    await fs.rmdir(interrupted);
    db.writeTx(() => db.restoreWorkspaceIndex(key,id,revision));
    await fs.rm(path.join(store,`retained-${id}`),{force:true});
    return;
  }
  if (!(await fs.readdir(store)).includes(path.basename(staging))) {
    if ((await fs.readdir(root)).some(name => name !== WORKTREE_META_DIR)) throw new Error('Workspace has local files; refusing to overwrite them');
    await restoreWorkspaceRevision(store,revision,staging);
  }
  await resumeWorkspaceMaterialization(root,store,revision,staging);
  db.writeTx(() => db.restoreWorkspaceIndex(key,id,revision));
  await fs.rmdir(staging);
  await fs.rm(path.join(store,`retained-${id}`),{force:true});
}
