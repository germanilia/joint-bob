import { maskLogText } from "../../scripts/log-masking.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { RequestHandler } from "express";
import { resolveDataDirectory } from "../data-directory.js";
import { callerOf, queryLabel, SLOW_QUERY_MS } from "../slow-queries.js";
import { watchSlowStatements } from "../sqlite-statements.js";

type Fields = Record<string, string | number | boolean>;
const requestContext = new AsyncLocalStorage<string>();
const APP_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/* Runs in its own thread. While the main thread's heartbeat stays still for a stall, it asks the
   main thread once, through the inspector, for its JavaScript stack. The main thread answers as
   soon as JavaScript runs again: inside a long loop at once, or just after a blocking call (a
   database wait, a child process) returns. A check that comes late means this thread was held
   too (the computer slept, the host is overloaded), so counting starts again. */
const STACK_WATCHDOG = `
const { parentPort, workerData } = require("node:worker_threads");
const { Session } = require("node:inspector");
const { performance } = require("node:perf_hooks");
const beats = new Int32Array(workerData.beats);
const session = new Session();
session.connectToMainThread();
const expression = "(() => { const limit = Error.stackTraceLimit; Error.stackTraceLimit = 40; try { return new Error().stack; } finally { Error.stackTraceLimit = limit; } })()";
let beat = Atomics.load(beats, 0), checked = performance.now(), movedAt = checked, asked = false;
setInterval(() => {
  const now = performance.now(), next = Atomics.load(beats, 0);
  if (next !== beat || now - checked > workerData.beatMs * 3) { movedAt = now; asked = false; }
  beat = next; checked = now;
  // The same gap the main thread's own stall line needs: a missed beat plus the stall.
  const heldMs = Math.round(now - movedAt);
  if (asked || heldMs < workerData.stallMs + workerData.beatMs) return;
  asked = true;
  session.post("Runtime.evaluate", { expression, returnByValue: true }, (error, answer) => {
    parentPort.postMessage({ heldMs, answeredAfterMs: Math.round(performance.now() - now), stack: error ? "" : String(answer.result.value) });
  });
}, workerData.beatMs);
`;

/** The frames below the question itself, with this installation's folder left out of their paths. */
function stackFrames(stack: string): string {
  const frames = stack.split("\n").slice(1).map(line => line.trim().replace(/^at /, ""));
  while (/^<anonymous>:1:\d+$/.test(frames[0] ?? "")) frames.shift();
  return frames.slice(0, 25).map(frame => frame.replaceAll(`file://${APP_ROOT}`, "").replaceAll(APP_ROOT, "")).join("\n");
}

/** Bounded, private diagnostics. Never accepts request bodies, queries, headers or error messages. */
export interface ProfileOptions {
  /** Share of the time the event loop must stay busy, over `samples` runtime samples in a row. */
  busy?: number; samples?: number;
  seconds?: number; cooldownMs?: number; warmupMs?: number;
}

export function createPerformanceDiagnostics(directory: string, options: { slowMs?: number; intervalMs?: number; maxBytes?: number; waitingMs?: number; totalsMs?: number; stallMs?: number; profile?: ProfileOptions } = {}) {
  const slowMs = options.slowMs ?? 500;
  const waitingMs = options.waitingMs ?? 10_000;
  // Other writers give up on the database after 5 s, and every page waiting on this server has stalled as long.
  const stallMs = options.stallMs ?? 5_000;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const filename = path.join(directory, "performance.jsonl");
  let writes = Promise.resolve();
  let pending = 0;
  let dropped = 0;
  let bytes: number | undefined;
  let sequence = 0;
  let activeRequests = 0;
  let timer: NodeJS.Timeout | undefined;
  let stallTimer: NodeJS.Timeout | undefined;
  let stackWatchdog: Worker | undefined;
  const beatMs = Math.min(500, stallMs / 3);
  const beats = new Int32Array(new SharedArrayBuffer(4));
  const delay = monitorEventLoopDelay({ resolution: 20 });
  /* Slow events alone cannot say what a change saved: a route that became fast simply stops
     appearing. Every request and stage is therefore also counted, and the sums are written
     once a minute for whatever cost at least TOTAL_FLOOR_MS in that minute. */
  const totalsMs = options.totalsMs ?? 60_000;
  const TOTAL_FLOOR_MS = 50;
  const totals = new Map<string, { event: string; labels: Fields; count: number; totalMs: number; maxMs: number }>();
  let totalsSince = performance.now();

  function count(event: string, key: string, labels: Fields, durationMs: number): void {
    let entry = totals.get(key);
    if (!entry) totals.set(key, entry = { event, labels, count: 0, totalMs: 0, maxMs: 0 });
    entry.count++; entry.totalMs += durationMs; entry.maxMs = Math.max(entry.maxMs, durationMs);
  }

  /*
   * The log says which requests are slow, not which code is running. A CPU profile does, and
   * taking one used to need a signal sent to the process. One is now taken, for half a minute,
   * when the server has been busy for a whole minute (at most every six hours, and not while
   * it is still starting), or when a file named cpu-profile.request appears beside the log;
   * the file may hold the number of seconds. The profile replaces the previous one. It holds
   * function names, files and line numbers of this server's code, and no data.
   */
  const profileBusy = options.profile?.busy ?? 0.7, profileSamples = options.profile?.samples ?? 6;
  const profileSeconds = options.profile?.seconds ?? 30, profileCooldownMs = options.profile?.cooldownMs ?? 6 * 60 * 60_000, profileWarmupMs = options.profile?.warmupMs ?? 10 * 60_000;
  const profileRequest = path.join(directory, "cpu-profile.request"), profileFile = path.join(directory, "cpu-profile.cpuprofile");
  const recentlyBusy: number[] = [];
  const startedAt = performance.now();
  let profiling: Promise<void> | undefined;
  let profiledAt = -Infinity;

  function takeProfile(seconds: number, reason: string): Promise<void> {
    return profiling ??= (async () => {
      profiledAt = performance.now();
      const session = new Session();
      try {
        session.connect();
        await session.post("Profiler.enable");
        await session.post("Profiler.setSamplingInterval", { interval: 1000 });
        await session.post("Profiler.start");
        await new Promise<void>((resolve) => { setTimeout(resolve, seconds * 1000).unref(); });
        const { profile } = await session.post("Profiler.stop");
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(profileFile, JSON.stringify(profile), { mode: 0o600 });
        await chmod(profileFile, 0o600);
        log("cpu_profile", { reason, seconds, samples: profile.samples?.length ?? 0 });
      } catch { /* Diagnostics never disturb the server. */ }
      finally { try { session.disconnect(); } catch { /* never connected */ } profiling = undefined; }
    })();
  }

  async function considerProfile(now: number, busy: number): Promise<void> {
    recentlyBusy.push(busy);
    if (recentlyBusy.length > profileSamples) recentlyBusy.shift();
    if (profiling) return;
    const asked = await readFile(profileRequest, "utf8").catch(() => undefined);
    if (asked !== undefined) {
      await rm(profileRequest, { force: true });
      const seconds = Number(asked.trim());
      await takeProfile(Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 120) : profileSeconds, "requested");
      return;
    }
    const sustained = recentlyBusy.length >= profileSamples && recentlyBusy.every((share) => share >= profileBusy);
    if (sustained && now - startedAt >= profileWarmupMs && now - profiledAt >= profileCooldownMs) await takeProfile(profileSeconds, "busy");
  }

  function writeTotals(now: number): void {
    const intervalMs = Math.round(now - totalsSince);
    for (const entry of totals.values()) {
      if (entry.totalMs >= TOTAL_FLOOR_MS) log(entry.event, { ...entry.labels, count: entry.count, totalMs: Math.round(entry.totalMs), maxMs: Math.round(entry.maxMs), intervalMs });
    }
    totals.clear(); totalsSince = now;
  }

  /* Its own heartbeat, because the runtime line's delay histogram can lose a freeze that ends as it
     is read. console.error is what reaches the configured error destinations; they send a repeat of
     one summary once per window.
     idleMs is how long the event loop sat waiting for events during the gap; a freeze inside this
     process leaves it below one beat. macOS's clock keeps counting while the computer sleeps, so there
     a gap the loop spent waiting is sleep: it is logged, not reported.
     Each beat also moves the counter the stack watchdog reads. */
  function watchForStalls(): NodeJS.Timeout {
    let last = performance.now(), cpu = process.cpuUsage(), loop = performance.eventLoopUtilization();
    return setInterval(() => {
      Atomics.add(beats, 0, 1);
      const now = performance.now(), used = process.cpuUsage(cpu), frozenMs = Math.round(now - last - beatMs);
      if (frozenMs >= stallMs) {
        const cpuPercent = Math.round((used.user + used.system) / ((now - last) * 10));
        const idleMs = Math.round(performance.eventLoopUtilization(loop).idle);
        const asleep = process.platform === "darwin" && idleMs >= frozenMs;
        log(asleep ? "sleep" : "stall", { frozenMs, cpuPercent, idleMs });
        if (!asleep) console.error(`The app stopped responding for several seconds\nFrozen for ${frozenMs} ms (processor ${cpuPercent}%); low processor use means it was waiting, such as on the disk or the database. See ${filename} around this time.`);
      }
      last = now; cpu = process.cpuUsage(); loop = performance.eventLoopUtilization();
    }, beatMs).unref();
  }

  /* The stall line says how long the server was held, not by what; the watchdog's answer is logged
     beside it as stall_stack. Asking runs a few milliseconds of JavaScript and pauses nothing. */
  function watchStack(): Worker {
    const worker = new Worker(STACK_WATCHDOG, { eval: true, execArgv: [], workerData: { beats: beats.buffer, beatMs, stallMs } });
    worker.on("message", (answer: { heldMs: number; answeredAfterMs: number; stack: string }) => {
      log("stall_stack", { heldMs: answer.heldMs, answeredAfterMs: answer.answeredAfterMs, stack: stackFrames(answer.stack) });
    });
    worker.on("error", () => undefined); // Diagnostics never disturb the server.
    worker.unref();
    return worker;
  }

  function log(event: string, fields: Fields): void {
    if (pending >= 128) { dropped++; return; }
    const line = maskLogText(JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...fields, ...(dropped ? { dropped } : {}) })) + "\n";
    dropped = 0;
    pending++;
    writes = writes.then(async () => {
      if (bytes === undefined) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        bytes = await stat(filename).then(entry => entry.size, () => 0);
      }
      if (bytes + Buffer.byteLength(line) > maxBytes) {
        await rename(filename, `${filename}.1`).catch(error => { if (error.code !== "ENOENT") throw error; });
        bytes = 0;
      }
      await appendFile(filename, line, { mode: 0o600 });
      await chmod(filename, 0o600);
      bytes += Buffer.byteLength(line);
    }).catch(() => { bytes = undefined; dropped++; }).finally(() => { pending--; });
  }

  const middleware: RequestHandler = (request, response, next) => {
    const requestId = `${process.pid}-${++sequence}`;
    const started = performance.now();
    activeRequests++;
    let completed = false;
    const fields = (): Fields => ({ requestId, method: request.method, route: typeof request.route?.path === "string" ? request.route.path : "unmatched", status: response.statusCode, durationMs: Math.round(performance.now() - started), activeRequests });
    const waiting = setTimeout(() => log("request_waiting", fields()), waitingMs);
    waiting.unref();
    const finish = (): void => {
      if (completed) return;
      completed = true;
      clearTimeout(waiting);
      activeRequests--;
      const route = typeof request.route?.path === "string" ? request.route.path : "unmatched";
      count("route_total", `${request.method} ${route}`, { method: request.method, route }, performance.now() - started);
      if (performance.now() - started >= slowMs || !response.writableFinished) log("slow_request", { ...fields(), aborted: !response.writableFinished });
    };
    response.once("finish", finish);
    response.once("close", finish);
    requestContext.run(requestId, next);
  };

  /** Labels are code-owned stage names, never data from a user or peer. */
  async function measure<T>(operation: string, run: () => Promise<T> | T): Promise<T> {
    const started = performance.now();
    const requestId = requestContext.getStore() ?? "background";
    const waiting = setTimeout(() => log("operation_waiting", { operation, requestId, durationMs: Math.round(performance.now() - started) }), waitingMs);
    waiting.unref();
    try { return await run(); }
    finally {
      clearTimeout(waiting);
      const durationMs = Math.round(performance.now() - started);
      count("operation_total", operation, { operation }, performance.now() - started);
      if (durationMs >= slowMs) log("slow_operation", { operation, durationMs, requestId });
    }
  }

  /** Correlate non-HTTP work, including WebSocket attachment, without logging its URL. */
  function trace<T>(operation: string, run: () => Promise<T> | T): Promise<T> {
    return requestContext.run(`${process.pid}-operation-${++sequence}`, () => measure(operation, run));
  }

  /** A duration measured elsewhere, such as in the file sync worker, which must not write this log itself. Counted like `measure`; `fields` (code-owned counts) go on its slow line. */
  function record(operation: string, durationMs: number, fields: Fields = {}): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    count("operation_total", operation, { operation }, durationMs);
    if (durationMs >= slowMs) log("slow_operation", { ...fields, operation, durationMs: Math.round(durationMs), requestId: requestContext.getStore() ?? "background" });
  }

  /* Worker threads have their own event loop and heap; the runtime line reports them beside the
     main thread's. Reading them is asynchronous, so the line waits for the sampler, at most a second. */
  let workerSampler: (() => Promise<Fields | undefined>) | undefined;
  let sampling: Promise<void> | undefined;
  function sampleWorker(sampler: (() => Promise<Fields | undefined>) | undefined): void { workerSampler = sampler; }

  function start(): void {
    if (timer) return;
    delay.enable();
    // A database statement as slow as a slow request is a line of its own, named by statement (slow-queries.ts).
    watchSlowStatements((sql, durationMs) => record("nodeDb.query", durationMs, { query: queryLabel(sql), caller: callerOf() }), SLOW_QUERY_MS);
    let cpu = process.cpuUsage();
    let last = performance.now();
    let utilization = performance.eventLoopUtilization();
    log("started", { slowMs, intervalMs: options.intervalMs ?? 10_000 });
    timer = setInterval(() => {
      const now = performance.now();
      const nextCpu = process.cpuUsage();
      const nextUtilization = performance.eventLoopUtilization();
      const loop = performance.eventLoopUtilization(nextUtilization, utilization);
      const memory = process.memoryUsage();
      const runtime: Fields = {
        intervalMs: Math.round(now - last), cpuPercent: Math.round((nextCpu.user - cpu.user + nextCpu.system - cpu.system) / ((now - last) * 10)),
        eventLoopUtilization: Math.round(loop.utilization * 1000) / 1000,
        loopDelayMaxMs: Math.round(delay.max / 1e6), loopDelayP99Ms: Math.round(delay.percentile(99) / 1e6),
        rssMb: Math.round(memory.rss / 1048576), heapMb: Math.round(memory.heapUsed / 1048576), activeRequests,
      };
      const sampler = workerSampler;
      if (!sampler || sampling) log("runtime", runtime);
      else {
        // A line that arrives after stop() (or a restart) is dropped, so stop never waits on the worker.
        const owner = timer;
        const timeout = new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), 1000).unref(); });
        sampling = Promise.race([sampler().catch(() => undefined), timeout])
          .then((worker) => { if (timer === owner) log("runtime", { ...runtime, ...worker }); })
          .finally(() => { sampling = undefined; });
      }
      cpu = nextCpu; last = now; utilization = nextUtilization; delay.reset();
      if (now - totalsSince >= totalsMs) writeTotals(now);
      void considerProfile(now, loop.utilization).catch(() => undefined);
    }, options.intervalMs ?? 10_000);
    timer.unref();
    stallTimer = watchForStalls();
    stackWatchdog = watchStack();
  }

  async function stop(): Promise<void> {
    watchSlowStatements(undefined, SLOW_QUERY_MS);
    clearInterval(timer); timer = undefined; delay.disable();
    clearInterval(stallTimer);
    await stackWatchdog?.terminate(); stackWatchdog = undefined;
    await writes;
  }
  return { middleware, measure, trace, record, sampleWorker, start, stop, flush: () => writes };
}

export const performanceDiagnostics = createPerformanceDiagnostics(path.join(resolveDataDirectory(), "logs"));
export const measureOperation = performanceDiagnostics.measure;
export const traceOperation = performanceDiagnostics.trace;
