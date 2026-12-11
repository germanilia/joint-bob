import type { Stats } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";

/**
 * File facts that conversation listings share for a few seconds. Kiro, Antigravity and Pi keep every project's
 * transcripts in one folder each, and every project's listing checked every file in them. After a restart about forty
 * projects are listed in several scopes each, and on 2026-12-12 the Mac made up to 1.5 million file calls a minute for
 * the first ten minutes after each update. A transcript's facts are dropped once it is reported changed
 * (refreshHarnessSessions), and are kept LISTING_FACTS_KEPT_MS at most, so a change nobody reported reaches a new
 * listing that much later. A failed read is not kept.
 */
export const LISTING_FACTS_KEPT_MS = 10_000;
const MAX_KEPT = 50_000;

type Kept<T> = { at: number; value: Promise<T> };
const stats = new Map<string, Kept<Stats>>();
const lstats = new Map<string, Kept<Stats>>();
const realPaths = new Map<string, Kept<string>>();

function kept<T>(map: Map<string, Kept<T>>, key: string, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const entry = map.get(key);
  if (entry && now - entry.at < LISTING_FACTS_KEPT_MS) return entry.value;
  if (map.size >= MAX_KEPT) for (const [old, value] of map) if (now - value.at >= LISTING_FACTS_KEPT_MS) map.delete(old);
  if (map.size >= MAX_KEPT) map.clear();
  const fresh = { at: now, value: read() };
  map.set(key, fresh);
  fresh.value.catch(() => { if (map.get(key) === fresh) map.delete(key); });
  return fresh.value;
}

export function listingStat(file: string): Promise<Stats> {
  const resolved = path.resolve(file);
  return kept(stats, resolved, () => stat(resolved));
}

export function listingLstat(file: string): Promise<Stats> {
  const resolved = path.resolve(file);
  return kept(lstats, resolved, () => lstat(resolved));
}

/** A folder's real path. Transcripts are checked against their agent's folder, which every listing resolves. */
export function listingRealpath(folder: string): Promise<string> {
  const resolved = path.resolve(folder);
  return kept(realPaths, resolved, () => realpath(resolved));
}

const ENGINE_PREFIX = /^(?:claude|pi|kiro|antigravity|codex):(?=[\\/])/;

/** Drops the facts of transcripts reported changed, or every fact when none is named. */
export function forgetListingFacts(files?: string[]): void {
  if (!files) { stats.clear(); lstats.clear(); realPaths.clear(); return; }
  for (const file of files) {
    for (const candidate of new Set([file, file.replace(ENGINE_PREFIX, "")])) {
      const resolved = path.resolve(candidate);
      stats.delete(resolved);
      lstats.delete(resolved);
    }
  }
}
