import os from "node:os";
import { runtimeExec, runtimeHome } from "./account-runtime.js";
import { promisify } from "node:util";
import { listDiscoveredHarnesses } from "./harnesses/registry.js";
import { configuredRuntime } from "./harnesses/runtime-configuration.js";
import { execFile } from "./subprocess.js";

export type SubscriptionDetection = {
  harnessId: string;
  status: "detected" | "unavailable" | "unsupported";
  planName: string | null;
  authMethod: string | null;
  price: null;
  source: string;
  message: string;
  checkedAt: string;
};
type ExecResult = { stdout: string | Buffer; stderr?: string | Buffer };
export type SubscriptionDetectionExec = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number }) => Promise<ExecResult>;
const nativeExec = promisify(execFile) as unknown as SubscriptionDetectionExec;
const bounded = (value: unknown): string | null => typeof value === "string" && value.length <= 120 ? value : null;

export async function detectHarnessSubscription(harness: { id: string; label: string; configuration?: import("./harnesses/runtime-configuration.js").HarnessConfiguration }, execute: SubscriptionDetectionExec = nativeExec): Promise<SubscriptionDetection> {
  const checkedAt = new Date().toISOString();
  const base = { harnessId: harness.id, planName: null, authMethod: null, price: null, source: "harness auth status", checkedAt } as const;
  if (harness.id !== "claude" || !harness.configuration) return { ...base, status: "unsupported", message: "Harness does not expose subscription plan or billed price" };
  try {
    const runtime = configuredRuntime(harness.id, harness.configuration.defaults(runtimeHome()));
    const launch = runtimeExec(runtime.executable, ["auth", "status", "--json"], { ...process.env, CLAUDE_CONFIG_DIR: runtime.configPath });
    const result = await execute(launch.command, launch.args, {
      env: launch.env, timeout: 5_000, maxBuffer: 64 * 1024,
    });
    const parsed: unknown = JSON.parse(String(result.stdout));
    if (!parsed || typeof parsed !== "object") throw new Error("invalid");
    const value = parsed as Record<string, unknown>;
    const planName = bounded(value.subscriptionType);
    const authMethod = bounded(value.authMethod);
    if (value.loggedIn !== true || !planName) return { ...base, status: "unavailable", authMethod, message: "Claude is not signed in or did not report a subscription type; billed price unavailable" };
    return { ...base, status: "detected", planName, authMethod, message: "Reported by Claude authentication status; billed price unavailable" };
  } catch {
    return { ...base, status: "unavailable", message: "Harness authentication status unavailable; billed price unavailable" };
  }
}

/**
 * Asking Claude takes a CLI start (seconds on a busy machine, up to the 5 s limit), so only the first look waits for it.
 * After `ttlMs` a look gets the last answer at once while Claude is asked again: a sign-in or sign-out shows on the next
 * look. The Inbox's system line asks about once a minute and used to wait for the CLI nearly every time.
 */
export function createSubscriptionDetectionCollector(execute: SubscriptionDetectionExec = nativeExec, ttlMs = 60_000) {
  let cached: { at: number; detections: SubscriptionDetection[] } | undefined;
  let inFlight: Promise<SubscriptionDetection[]> | undefined;
  const refresh = (): Promise<SubscriptionDetection[]> => inFlight ??= Promise.all(listDiscoveredHarnesses().map((harness) => detectHarnessSubscription(harness, execute)))
    .then((detections) => { cached = { at: Date.now(), detections }; return detections; })
    .finally(() => { inFlight = undefined; });
  return async (): Promise<SubscriptionDetection[]> => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.detections;
    if (cached) { void refresh().catch(() => undefined); return cached.detections; }
    return refresh();
  };
}
export const collectSubscriptionDetections = createSubscriptionDetectionCollector();
