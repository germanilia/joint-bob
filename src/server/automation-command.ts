import { spawn } from "node:child_process";
import { constants } from "node:os";
import { maskLogText } from "../../scripts/log-masking.mjs";
import { ntfyCommandEnvironment } from "../ntfy-agent.js";
import { secretCommandEnvironment } from "../secret-agent.js";
import { agentEnvironment, validateProjectSecretAccounts } from "../secrets.js";

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 5_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const MAX_DETAIL_CHARS = 1_500;

export interface AutomationCommandOptions {
  automationId: string;
  automationName: string;
  trigger: "webhook" | "schedule";
  requestId: string;
  projectId: string;
  projectPath: string;
  cwd: string;
  command: string;
  secretAccountIds: string[];
  webhookCall?: {
    method: string;
    query: string;
    headers: Record<string, string>;
    body: string;
    sender?: string;
  };
  timeoutMs?: number;
  onStarted?: () => void;
}

export interface AutomationCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  summary: string;
}

function appendBounded(chunks: Buffer[], total: { bytes: number }, chunk: Buffer): void {
  const remaining = MAX_CAPTURE_BYTES - total.bytes;
  if (remaining <= 0) return;
  chunks.push(chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining));
  total.bytes += Math.min(chunk.byteLength, remaining);
}

function formatFailureOutput(stdout: string, stderr: string): string {
  const combined = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n").trim();
  if (!combined) return "";
  return combined.length > MAX_DETAIL_CHARS ? combined.slice(-MAX_DETAIL_CHARS) : combined;
}

function baseEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("JOINT_BOB_") && (key.endsWith("_TOKEN") || key.endsWith("_TOKENS"))) delete env[key];
  }
  return env;
}

/** Runs a shell command/script for an automation without invoking any LLM or creating a conversation. */
export async function runAutomationCommandProcess(options: AutomationCommandOptions): Promise<AutomationCommandResult> {
  if (options.secretAccountIds.length) validateProjectSecretAccounts(options.projectId, options.secretAccountIds);
  const secretEnv = agentEnvironment(options.projectId, { engine: "command", accountIds: options.secretAccountIds });
  const secretCli = secretCommandEnvironment(options.projectId, options.requestId, options.secretAccountIds);
  const ntfyCli = ntfyCommandEnvironment(options.projectId, options.requestId);
  const timeoutMs = options.timeoutMs ?? (Number(process.env.JOINT_BOB_AUTOMATION_COMMAND_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);

  const env: NodeJS.ProcessEnv = {
    ...baseEnvironment(),
    ...secretEnv,
    ...secretCli.env,
    ...ntfyCli.env,
    JOINT_BOB_AUTOMATION_ID: options.automationId,
    JOINT_BOB_AUTOMATION_NAME: options.automationName,
    JOINT_BOB_AUTOMATION_TRIGGER: options.trigger,
    JOINT_BOB_AUTOMATION_RUN_ID: options.requestId,
    JOINT_BOB_PROJECT_ID: options.projectId,
    JOINT_BOB_PROJECT_PATH: options.projectPath,
  };
  if (options.webhookCall) {
    env.JOINT_BOB_WEBHOOK_METHOD = options.webhookCall.method;
    env.JOINT_BOB_WEBHOOK_QUERY = options.webhookCall.query;
    env.JOINT_BOB_WEBHOOK_HEADERS = JSON.stringify(options.webhookCall.headers);
    if (options.webhookCall.sender) env.JOINT_BOB_WEBHOOK_SENDER = options.webhookCall.sender;
  }

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const stdoutBytes = { bytes: 0 };
  const stderrBytes = { bytes: 0 };
  let timedOut = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let killHandle: ReturnType<typeof setTimeout> | undefined;

  try {
    const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      const child = spawn("/bin/sh", ["-c", options.command], { cwd: options.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      child.on("error", reject);
      child.stdout.on("data", (chunk: Buffer) => appendBounded(stdoutChunks, stdoutBytes, chunk));
      child.stderr.on("data", (chunk: Buffer) => appendBounded(stderrChunks, stderrBytes, chunk));
      child.stdin.on("error", () => { /* child may exit before reading stdin */ });
      if (options.webhookCall?.body) child.stdin.write(options.webhookCall.body);
      child.stdin.end();
      options.onStarted?.();

      timeoutHandle = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        killHandle = setTimeout(() => { child.kill("SIGKILL"); }, KILL_GRACE_MS);
        killHandle.unref();
      }, timeoutMs);
      timeoutHandle.unref();

      child.on("close", (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
    });

    const stdout = maskLogText(Buffer.concat(stdoutChunks).toString("utf8"));
    const stderr = maskLogText(Buffer.concat(stderrChunks).toString("utf8"));
    if (timedOut) {
      const tail = formatFailureOutput(stdout, stderr);
      throw new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s${tail ? `: ${tail}` : ""}`);
    }
    const exitCode = code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1);
    if (exitCode !== 0) {
      const tail = formatFailureOutput(stdout, stderr);
      const reason = signal ? `Command killed by ${signal}` : `Command exited with code ${exitCode}`;
      throw new Error(tail ? `${reason}: ${tail}` : reason);
    }
    const firstLine = stdout.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
    const summary = firstLine ? firstLine.slice(0, 200) : "Command exited 0";
    return { exitCode: 0, stdout, stderr, summary };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (killHandle) clearTimeout(killHandle);
    secretCli.revoke();
    ntfyCli.revoke();
  }
}
