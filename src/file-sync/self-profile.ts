import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import path from "node:path";

/*
 * The file-sync worker's own CPU profile, on request. The server's cpu-profile.request profiles the
 * main thread only, and the worker runs on its own thread: after a restart it was busy for minutes
 * (2026-12-10: 100% of a core for six minutes, 80% of it JavaScript a native sample cannot name) and
 * nothing could say in what. A file named file-sync-cpu-profile.request beside the log (it may hold
 * the number of seconds, at most 120) is taken up within a few seconds; one present before a restart
 * profiles the worker's start. The profile replaces the previous one. It holds function names, files
 * and line numbers of this code, and no data.
 */
export const WORKER_PROFILE_REQUEST = "file-sync-cpu-profile.request";
export const WORKER_PROFILE_FILE = "file-sync-cpu-profile.cpuprofile";
const CHECK_MS = 5_000;
const DEFAULT_SECONDS = 60;
const MAX_SECONDS = 120;

/** Takes the requested profile when the request file is there; resolves whether one was taken. Never throws. */
export async function profileIfRequested(directory: string): Promise<boolean> {
  const request = path.join(directory, WORKER_PROFILE_REQUEST);
  const asked = await readFile(request, "utf8").catch(() => undefined);
  if (asked === undefined) return false;
  await rm(request, { force: true }).catch(() => undefined);
  const wanted = Number(asked.trim());
  const seconds = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, MAX_SECONDS) : DEFAULT_SECONDS;
  const session = new Session();
  try {
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 1000 });
    await session.post("Profiler.start");
    await new Promise<void>((resolve) => { setTimeout(resolve, seconds * 1000).unref(); });
    const { profile } = await session.post("Profiler.stop");
    const file = path.join(directory, WORKER_PROFILE_FILE);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(profile), { mode: 0o600 });
    await chmod(file, 0o600);
    return true;
  } catch {
    return false; // Diagnostics never disturb file sync.
  } finally {
    try { session.disconnect(); } catch { /* never connected */ }
  }
}

/** Looks for a request every few seconds, from now on, without keeping the thread alive. */
export function watchProfileRequests(directory: string): void {
  const check = (): void => {
    void profileIfRequested(directory).finally(() => { setTimeout(check, CHECK_MS).unref(); });
  };
  check();
}
