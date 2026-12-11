# Local worktree cleanup implementation plan

> For agentic workers: use executing-plans or subagent-driven-development. Keep the scheduled destructive path disabled until the two-node acceptance tests pass.

**Goal:** Reclaim idle working files independently on each machine without deleting shared files, conversations, or the last recoverable copy.

**Architecture:** Keep a small metadata directory resident. Track payload residency and transitions in the local file-sync database, not in shared worktree metadata. A separate verified recovery source must outlive a released payload. Connect scheduled cleanup only after release, recovery, and explicit acquisition work in isolation.

**Tech stack:** TypeScript, Node worker threads, SQLite, the existing file-sync protocol, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-11-local-worktree-cleanup-design.md`

## Global constraints

- Use the existing machine setting and idle thresholds: one hour without conversations, more than 72 hours with conversations. Measure local human/agent activity separately from remote metadata changes.
- Never pass a local release through `deleteProjectWorktree` or `worktreeFolderRemoving`: those describe real shared deletions. Preserve explicit shared retirement and keep private/local-only projects on their existing path.
- Never treat a disconnected, disabled, failed, or still-indexing sync worker as proof that a copy is complete. No production cleanup during development.

## Review focus

- Concurrent release on two nodes must not discard both copies.
- An interrupted scan or stale outbound index page must not advertise absent content or emit a deletion.
- A remote edit or real shared retirement during release/restore must not be lost or resurrected.
- Listing history must not trigger restoration; explicit use must not succeed on partial data.
- Excluded files, untracked changes, symlinks, secrets and baseline data require proof of recoverability, not just a matching Git HEAD.

## 1. Verify and retain a recovery source

**Files:** `src/workspace-cleanup-git.ts`, `src/server/routes/workspace-cleanup.ts`, `src/server/workspace-cleanup.ts`, `test/workspace-cleanup.test.ts`.

- [ ] First test: matching baseline hashes but different untracked bytes must refuse release. A stashed diff alone is insufficient: `saveWorkspaceStash` stores changed paths on a synthetic baseline, and `restoreWorkspaceStash` creates a different worktree ID.
- [ ] Add a project-scoped recovery manifest covering payload, modes, link targets and baseline identity. Use an immutable retained revision, not an acknowledgement that another machine once had the files. Never archive private/excluded files into Git; if they cannot be safely reconstructed, keep the copy.
- [ ] For a replica, verify a retained revision on an authorized backing node; for the creator, allow a verified retained recovery record independent of its working directory. A backing node must refuse to drop its last retained revision. Test concurrent release, restart, mixed-version peers, and unavailable backing storage.
- [ ] Run `node --import ./test/setup.mjs --import tsx --test test/workspace-cleanup.test.ts`.

## 2. Make release a local sync-worker operation

**Files:** `src/file-sync/{db,protocol,core,scanner,need,service,apply,sync}.ts`, `src/file-sync/facade.ts`, `test/file-sync-builtin-nodes.test.ts`.

- [ ] First test: A releases its payload; force a full scan on A and then restart both nodes. Assert B's bytes, paths and version vectors are unchanged. Assert A serves no missing bytes. Keep synced metadata and conversation markers, not a phantom copy of the payload.
- [ ] Persist `{share, worktreeId, state, recoveryRevision}` and a local staging location. Validate the root and worktree ID; never follow symlinks outside the worktree. Fence new use, drain in-flight applies/scans, then persist `releasing` before moving payload to a same-filesystem private staging directory. Recheck the manifest there before unlinking. On mismatch restore or retain staging for recovery. Do not rely on a 30-second timer for an operation that may exceed it.
- [ ] Reconcile persisted `wanted` rows and the in-memory wanted-root cache. Apply the release fence to watcher batches, full scans, need computation, advertisements, and serving (including requests based on pre-release index pages). Local absence is not a shared tombstone. Keep inbound peer metadata current without fetching released bytes.
- [ ] Test interruption before/after moving bytes, real shared deletes, legacy peers, incoming writes, and idempotent recovery. Test with temp roots and isolated databases only.

## 3. Restore before allowing work

**Files:** `src/project-worktrees.ts`, `src/file-sync/facade.ts`, `src/server/chat-socket.ts`, terminal and integration entry points using `getProjectWorktree`; tests in `test/worktree-missing-here.test.ts` and `test/file-sync-builtin-nodes.test.ts`.

- [ ] First test: while A is released, edit a file on B. Listing or reading history on A must not download it. An explicit open must restore the newest verified revision under the same worktree ID before a command can run.
- [ ] Split metadata lookup from `useProjectWorktree`; do not let the current catch-and-warn in `getProjectWorktree` turn a failed restore into a writable directory. Under a local lock, enter `restoring`, recover baseline and payload, reconcile changes since release, verify completeness, and only then mark resident. Record local use here.
- [ ] Test disk-full, source offline, restart mid-restore and competing terminal/merge opens. Leave the worktree listed and report what is needed. Never fall back to the project directory.

## 4. Wire the scheduler and measure results

**Files:** `src/server/workspace-cleanup.ts`, `src/server/routes/workspace-cleanup.ts`, the existing Workspace cleanup Settings view and its tests.

- [ ] First test: run the scheduled sweep on a shared replica. Only this node releases payload. The creator does not receive a delete, cleanup reservation or conversation-removal event. Test the same for the creator with a retained revision.
- [ ] Use local use/activity and the release operation for shared copies, regardless of creator. Keep the local setting, idle threshold, active terminal/agent/task/integration checks and a final check under the lock. Preview has no side effects. Report estimated reclaimable bytes separately from bytes actually released; count neither retained recovery data nor external symlink targets as freed.
- [ ] Run the two-node suite plus `npm test` in the documented isolated harness; verify the destructive path is never exercised against production. Inspect the combined commit before landing. Do not run a manual purge on the user's machines.
