import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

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

type Listener = (label: string, durationMs: number, caller: string) => void;

/**
 * The function that issued a slow statement, from the stack at that moment (taken only then): the first frame outside
 * the database layer, such as `NeedEngine.refresh`, in at most 32 characters of [A-Za-z0-9_.].
 */
export function callerOf(skip: RegExp = /[\\/](?:slow-queries|db|node-database)\.[jt]s:/): string {
  for (const line of (new Error().stack ?? "").split("\n").slice(1)) {
    if (skip.test(line)) continue;
    const name = /^\s*at (?:async )?([^\s(]+) \(/.exec(line)?.[1];
    if (name) return name.replace(/[^A-Za-z0-9_.]/g, "").slice(0, 32);
  }
  return "";
}

interface Statement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

/**
 * The same statement, its get, all and run timed (iterate is lazy: its steps are not). Everything else, getters
 * included, reaches the statement itself, so native statements keep working.
 */
export function timedStatement<T extends object>(statement: T, sql: string, report: Listener, slowMs = SLOW_QUERY_MS): T {
  let label: string | undefined;
  const timed = (method: "get" | "all" | "run") => (...params: unknown[]) => {
    const started = performance.now();
    try { return (statement as unknown as Statement)[method](...params); } finally {
      const durationMs = performance.now() - started;
      if (durationMs >= slowMs) report(label ??= queryLabel(sql), durationMs, callerOf());
    }
  };
  const methods = { get: timed("get"), all: timed("all"), run: timed("run") };
  return new Proxy(statement, {
    get(target, property) {
      if (property === "get" || property === "all" || property === "run") return methods[property];
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

let nodeDatabaseListener: Listener | undefined;

/** The server's performance log takes slow node database statements from here while it runs (performance-diagnostics.ts). */
export function onSlowNodeQuery(listener: Listener | undefined): void { nodeDatabaseListener = listener; }

const reportNodeQuery: Listener = (label, durationMs, caller) => nodeDatabaseListener?.(label, durationMs, caller);

/**
 * Wraps an opened node database so its statements are timed. A database opens before the server starts its
 * performance log (the store opens on first use), so the listener is looked up when a statement turns out slow.
 */
export function timedNodeDatabase<T extends object>(db: T): T {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      const bound = (value as (...args: unknown[]) => unknown).bind(target);
      if (property === "prepare") {
        return (sql: string, ...rest: unknown[]) => timedStatement(bound(sql, ...rest) as object, sql, reportNodeQuery);
      }
      if (property === "exec") {
        return (sql: string) => {
          const started = performance.now();
          try { return bound(sql); } finally {
            const durationMs = performance.now() - started;
            if (durationMs >= SLOW_QUERY_MS) nodeDatabaseListener?.(queryLabel(sql), durationMs, callerOf());
          }
        };
      }
      return bound;
    },
  });
}
