import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import { teamIdsOfCluster } from './shared-clusters.js';
const events = new EventEmitter();
export function onTeamChange(listener: (teamId: string, entityIds: string[]) => void): () => void { events.on('change', listener); return () => { events.off('change', listener); }; }
export function announceTeamChange(teamId: string, entityIds: string[] = []): void { events.emit('change', teamId, entityIds); }
const pendingChanges = new Map<string, Set<string>>();
export function scheduleTeamChange(teamId: string, entityIds: string[] = []): void {
 const pending = pendingChanges.get(teamId);
 if (pending) { for (const id of entityIds) pending.add(id); return; }
 pendingChanges.set(teamId, new Set(entityIds));
 queueMicrotask(() => { const ids = [...pendingChanges.get(teamId)!]; pendingChanges.delete(teamId); announceTeamChange(teamId, ids); });
}
/** Invalidation hints are delivered after synchronous transactions settle; readers reauthorize. */
export function invalidateTeamMembership(db: DatabaseSync, clusterId?: string): void {
 if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_teams'").get()) return;
 // A cluster's change reaches the teams shared with it as well as its own.
 const ids = clusterId ? teamIdsOfCluster(db, clusterId) : db.prepare('SELECT id FROM assistant_teams').all().map(row => String(row.id));
 for (const id of ids) scheduleTeamChange(id);
}
