import { createHash } from "node:crypto";

/**
 * Slow database statements, reported as they happen. 2026-12-11 the same file-sync count came back as a slowdown a
 * month after it was fixed: its table had grown fourfold, and nothing said so until the user felt it. A statement
 * that takes SLOW_QUERY_MS or more is now one `slow_operation` line in performance.jsonl, named by `queryLabel`.
 */
export const SLOW_QUERY_MS = 500;

/**
 * A short, code-owned name for a statement: its verb, its first table and a hash of its text, such as
 * `select.diffs.3f2a91bc` (at most 32 characters of [A-Za-z0-9_.], so it passes the worker's metric fields).
 * Statement texts are the code's own; parameters, which hold paths and other data, are never part of it.
 */
export function queryLabel(sql: string): string {
  const verb = (/^\s*([A-Za-z]+)/.exec(sql)?.[1] ?? "sql").toLowerCase().slice(0, 7);
  const table = (/\b(?:from|into|update|join)\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(sql)?.[1] ?? "").slice(0, 14);
  const hash = createHash("sha256").update(sql).digest("hex").slice(0, 8);
  return [verb, table, hash].filter(Boolean).join(".");
}

/**
 * The function that issued a slow statement, from the stack at that moment (taken only then): the first frame outside
 * the database layer, such as `NeedEngine.refresh`, in at most 32 characters of [A-Za-z0-9_.].
 */
export function callerOf(skip: RegExp = /[\\/](?:slow-queries|db|node-database|sqlite-statements|performance-diagnostics)\.[jt]s:/): string {
  for (const line of (new Error().stack ?? "").split("\n").slice(1)) {
    if (skip.test(line)) continue;
    const name = /^\s*at (?:async )?([^\s(]+) \(/.exec(line)?.[1];
    // An anonymous function says nothing: the named one that called it does.
    if (name && !name.includes("<anonymous>")) return name.replace(/[^A-Za-z0-9_.]/g, "").slice(0, 32);
  }
  return "";
}
