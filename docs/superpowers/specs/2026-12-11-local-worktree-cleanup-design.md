# Automatic cleanup of local worktree copies

A machine should be able to free its own disk without retiring a shared worktree. Today `src/server/workspace-cleanup.ts` defers a foreign-created worktree to its creator, and the creator uses `deleteProjectWorktree`. The file-sync scanner treats missing indexed files as deletes. Removing that guard or unlinking a synced directory is not local cleanup.

## What changes

For shared worktrees, replace the hourly cleaner’s global deletion path with a local release operation. Use the existing per-node cleanup setting and idle thresholds. Do not introduce a cluster-wide switch. Keep explicit retirement separate. A clean folder is not necessarily recoverable: untracked files, excluded files, and changes committed only to the worktree’s baseline all count.

- Track actual local use. Listing a worktree, receiving a sync notice, or viewing its transcript must not keep its files resident or re-download them. Opening it to edit, launching a terminal or agent, and integrating it acquire the local copy. A live operation prevents release. Check again under the same local lock before removing anything.
- Before release, prove that the exact revision can be restored, including unmerged files and the metadata needed to use or merge it. For a replica, accept a verified matching copy on a designated backing machine that cannot auto-release that revision while it is the only backing copy. Two machines simultaneously seeing each other’s copies is **not** sufficient. A creator may also release its working files if an independently verified, retained recovery record can reconstruct them. If no such proof exists, keep the files. Never put credentials or ignored personal files into Git to satisfy this check.
- Record the released state durably in the **local** sync database before removing bytes. Coordinate with scans, watches, queued writes, and incoming transfers. Missing payload under a released worktree must never produce deletion records; the node must not advertise it can serve missing bytes or immediately fetch them again. Preserve the shared worktree identity, baseline identity, conversation links, transcripts, pins, and stars. Do not change another node’s files, sharing policy, or ownership.
- Journal removal and restoration locally so restart at any step is safe. An explicit open restores the files on demand. If the source is offline or the disk is full, keep the entry visible and explain why it cannot open; never run an agent or merge from a partial folder. A real shared delete still follows normal shared-delete semantics.
- Report released bytes and specific keep reasons in Settings → Workspace cleanup. Preview must not download, change retention, or delete anything. Run automatically only after the isolated two-node tests pass; no manual production purge as a substitute.

## Acceptance tests

1. Release an idle copy on A. B’s file hashes and index entries remain unchanged after both watchers run, a full rescan, and restart. Neither node emits a delete for the released files. A still lists the same worktree and its conversations.
2. Edit on B while A has no copy. A does not download in the background. Opening on A restores the latest bytes before permitting writes. Test an unavailable source, insufficient disk, and an interrupted download.
3. With simultaneous cleanup, retain at least one durable, verified recovery source. Unique edits, unverifiable excluded files, stale proof, and running work must all prevent unsafe removal.
4. Race release against local use and incoming changes, and interrupt it before and after the directory move. Verify recovery without data loss, phantom deletes, or accidentally serving absent bytes.
5. Exercise the real scheduled cleanup on a shared worktree created locally and one created remotely. Verify preview is read-only, a second sweep is idempotent, and no remote cleanup action or conversation deletion is issued.
