import { spawn } from "node:child_process";
import { constants } from "node:os";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readSupervisorControl, supervisorRequest } from "../../scripts/supervisor-client.mjs";
import { readPersistedBackgroundTask } from "../background-tasks.js";
import { resolveDataDirectory } from "../data-directory.js";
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

export const commandTaskIdentity = (projectId: string, requestId: string) => JSON.stringify(["automation", projectId, requestId]);
const commandInput = (data: string, id: string) => path.join(data, "automation-inputs", z.string().uuid().parse(id));

export class AutomationCommandInterrupted extends Error {}

/** Attach only to the process already reserved for this execution. Never launch from recovery. */
export async function followAutomationCommand(projectId: string, requestId: string): Promise<AutomationCommandResult> {
  const data = resolveDataDirectory();
  for (;;) {
    const task = readPersistedBackgroundTask(data, requestId);
    if (!task || task.identity !== commandTaskIdentity(projectId, requestId) || task.status === "unknown") {
      throw new AutomationCommandInterrupted("Node restarted during the automation command; outcome uncertain. Check what ran before retrying.");
    }
    if (["running", "starting", "stopping"].includes(task.status)) { await delay(500); continue; }
    await rm(commandInput(data, requestId), { force: true });
    if (task.error === "Conversation wait timed out") throw new Error("Automation command timed out");
    const output = await supervisorRequest<{ chunk: string }>(data, { action: "output", id: requestId, offset: 0, limit: MAX_CAPTURE_BYTES });
    // Supervisor logs are masked before they reach disk. Apply the app mask too for the history summary.
    const text = maskLogText(Buffer.from(output.chunk, "base64").toString("utf8"));
    if (task.status !== "completed" || task.exitCode !== 0) {
      const reason = task.error ?? (task.signal ? `Command killed by ${task.signal}` : `Command exited with code ${task.exitCode ?? 1}`);
      const detail = formatFailureOutput("", text);
      throw new Error(detail ? `${reason}: ${detail}` : reason);
    }
    return { exitCode: 0, stdout: text, stderr: "", summary: text.trim().split(/\r?\n/, 1)[0]?.slice(0, 200) || "Command exited 0" };
  }
}

async function runSupervisedAutomationCommand(options: AutomationCommandOptions, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<AutomationCommandResult> {
  const data = resolveDataDirectory();
  const input = options.webhookCall?.body ? commandInput(data, options.requestId) : null;
  if (input) {
    await mkdir(path.dirname(input), { recursive: true, mode: 0o700 });
    await writeFile(input, options.webhookCall!.body, { mode: 0o600, flag: "wx" });
  }
  const args = input
    ? ["-c", 'exec 3<"$2" && rm -f -- "$2" && exec /bin/sh -c "$1" <&3 3<&-', "automation", options.command, input]
    : ["-c", options.command];
  try {
    await supervisorRequest(data, { action: "start", id: options.requestId, identity: commandTaskIdentity(options.projectId, options.requestId),
      name: options.automationName, executable: "/bin/sh", args, cwd: options.cwd, env, waitDeadline: Date.now() + timeoutMs });
  } catch (error) {
    // The supervisor might have reserved the id before the connection failed. Do not launch another process.
    if (!readPersistedBackgroundTask(data, options.requestId)) {
      throw new AutomationCommandInterrupted(`Could not confirm automation command launch; do not retry it without checking: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  options.onStarted?.();
  return followAutomationCommand(options.projectId, options.requestId);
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

  if (readSupervisorControl(resolveDataDirectory())) {
    try { return await runSupervisedAutomationCommand(options, env, timeoutMs); }
    finally { secretCli.revoke(); ntfyCli.revoke(); }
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
