// An automation run in an AgentCore microVM, seen from the machine that owns the automation (docs/AGENTCORE-AUTOMATIONS-PLAN.md).
// The conversation, its queue, auto-respond, guardian, the model sign-in and the run record all stay here. Only the agent
// process runs in the microVM, and it reaches this machine's loopback services through the executor link's tunnel.
import { randomBytes } from "node:crypto";
import type { ReportGrant } from "../server/automation-team-reports.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeEnvironment, type RuntimeAccount } from "../account-runtime.js";
import { resolveDataDirectory } from "../data-directory.js";
import { claudeProjectDir } from "../harnesses/claude/paths.js";
import { CODEX_VERSION } from "../codex-install.js";
import { directProxyCredential, modelProxyPort } from "../provider-profiles/relay-proxy.js";
import { accountEnvironmentForAgent, accountsForAgent, awsAccountCredentials, type SecretConversation } from "../secrets.js";
import { getSettings } from "../settings.js";
import { ExecutorLink, RECONNECT_DELAYS_MS, type FileMapping } from "./executor-link.js";
import { ATTACH_GIT_SCRIPT, type AgentcoreGit } from "./git.js";
import { agentcoreTarget, directTarget } from "./target.js";

/** Written by scripts/agentcore-deploy.mjs. `url` names an executor reached directly, for development. */
export interface AgentcoreConfig { region?: string; runtimeArn?: string; awsAccountId?: string; url?: string; modelOrigin?: string }

export function agentcoreConfig(): AgentcoreConfig {
  const file = path.join(resolveDataDirectory(), "agentcore.json");
  if (!existsSync(file)) throw new Error("AgentCore is not set up on this machine. Run scripts/agentcore-deploy.mjs first");
  return JSON.parse(readFileSync(file, "utf8")) as AgentcoreConfig;
}

/** The executor's home. Its stable Claude config folder keeps a conversation's transcript between turns. */
const REMOTE_HOME = "/root";
const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SERVER_PORT = Number(process.env.PORT || 8790);
const SERVICE_ONLY = /^(CLAUDE_CODE_SHELL|KIRO_CHAT_SHELL|JOINT_BOB_TASK_[A-Z_]+|JOINT_BOB_REPORT_[A-Z_]+|JOINT_BOB_SECRET_TOKEN|JOINT_BOB_AGENTCORE_SECRETS_[A-Z_]+|PATH|TMPDIR|SHELL|NODE_[A-Z_]+)$/;
export const REMOTE_ACCOUNT: RuntimeAccount = { key: "agentcore", name: "agentcore", home: REMOTE_HOME };

const runs = new Map<string, RemoteRun>();
const keyOf = (projectId: string | undefined, sessionId: string | undefined) => `${projectId}:${sessionId}`;

/** The run a conversation's turns go to, if it was bound to one. */
export function remoteRunFor(projectId: string | undefined, sessionId: string | undefined): RemoteRun | undefined {
  return projectId && sessionId ? runs.get(keyOf(projectId, sessionId)) : undefined;
}

function transcriptRoot(): string {
  const settings = getSettings().claude;
  return settings.sessionPath || path.join(settings.configPath || path.join(os.homedir(), ".claude"), "projects");
}

/** Only a bound run can hand a report to the team selected by its owner. */
export function activeReportGrant(token: string): ReportGrant | undefined {
  for (const run of runs.values()) {
    const grant = run.reportFor(token);
    if (grant) return grant;
  }
}

export function activeSecretRun(token: string): RemoteRun | undefined {
  return [...runs.values()].find(run => run.hasSecretToken(token));
}

export class RemoteRun {
  private secretCapability?: { token: string; projectId: string; conversation: SecretConversation };

  allowSecrets(projectId: string, accountIds: string[]): void {
    this.secretCapability = { token: randomBytes(32).toString("hex"), projectId, conversation: { engine: "command", accountIds } };
  }

  hasSecretToken(token: string): boolean {
    return this.secretCapability?.token === token;
  }

  secretAccounts() {
    const { projectId, conversation } = this.secretCapability!;
    // A microVM has no browser, so a website sign-in is not offered to it.
    return accountsForAgent(projectId, conversation).filter(account => !account.websiteOrigin && conversation.accountIds!.includes(account.id));
  }

  async selectSecretAccount(accountId: string) {
    if (!this.secretAccounts().some(account => account.id === accountId)) throw new Error("Secret account is unavailable for this run");
    const { projectId, conversation } = this.secretCapability!;
    const selection = accountEnvironmentForAgent(projectId, conversation, accountId);
    // These settings refer to the owner's Git helpers. The microVM has its own HTTPS credential helper.
    for (const name of Object.keys(selection.values)) {
      if (/^GIT_(?:CONFIG_|SSH_COMMAND$|ASKPASS$)/.test(name)) {
        delete selection.values[name];
        selection.removeNames.push(name);
      }
    }
    await this.putFor([], selection.values);
    return selection;
  }

  private reportCapability?: { token: string; grant: ReportGrant };

  reportFor(token: string): ReportGrant | undefined {
    return this.reportCapability?.token === token ? this.reportCapability.grant : undefined;
  }

  allowReports(grant: ReportGrant): void {
    this.reportCapability = { token: randomBytes(32).toString("hex"), grant };
  }

  private readonly sent = new Set<string>();
  /** Folders brought back with the worktree and transcript, such as Pi's session files. */
  readonly pulls: FileMapping[] = [];
  private readonly transcript: FileMapping;

  constructor(readonly link: ExecutorLink, readonly cwd: string) {
    const local = claudeProjectDir(cwd, transcriptRoot());
    this.transcript = { local, remote: claudeProjectDir(cwd, path.join(REMOTE_HOME, ".claude/projects")) };
  }

  private identity: string | undefined;
  private taskEnvironment: Promise<Record<string, string>> | undefined;

  bind(projectId: string, sessionId: string): void {
    this.bindSegment(projectId, sessionId);
    this.identity = JSON.stringify([projectId, sessionId]);
  }

  /** A harness switch keeps the original task supervisor identity. */
  bindSegment(projectId: string, sessionId: string): void {
    runs.set(keyOf(projectId, sessionId), this);
  }

  /** The variables that make the agent's shell and task commands use the supervisor in the microVM. */
  taskVariables(): Promise<Record<string, string>> {
    if (!this.identity) throw new Error("The run is not bound to a conversation");
    return this.taskEnvironment ??= this.link.rpc("task-env", { identity: this.identity }) as Promise<Record<string, string>>;
  }

  unbind(projectId: string, sessionId: string): void {
    if (this.identity !== JSON.stringify([projectId, sessionId])) throw new Error("Wrong AgentCore conversation");
    this.reportCapability = undefined;
    this.secretCapability = undefined;
    for (const [key, run] of runs) if (run === this) runs.delete(key);
  }

  /** Brings the run's files and transcript back to this machine. */
  async syncBack(): Promise<void> {
    await this.link.pull([{ local: this.cwd, remote: this.cwd }, this.transcript, ...this.pulls]);
  }

  /** Sends what one process needs and has not been sent: referenced files, the transcript to resume. */
  async putFor(args: string[], env: NodeJS.ProcessEnv): Promise<void> {
    const mappings: FileMapping[] = [];
    const add = (mapping: FileMapping) => { if (!this.sent.has(mapping.local) && existsSync(mapping.local)) { this.sent.add(mapping.local); mappings.push(mapping); } };
    const outside = (file: string) => path.isAbsolute(file) && file !== this.cwd && !file.startsWith(this.cwd + path.sep);
    for (const arg of args) if (outside(arg)) add({ local: arg, remote: arg });
    const secrets = path.join(resolveDataDirectory(), "secret-files");
    for (const value of Object.values(env)) if (value?.startsWith(secrets + path.sep)) add({ local: value, remote: value });
    const resumed = args[args.indexOf("--resume") + 1];
    if (args.includes("--resume") && resumed) add({ local: path.join(this.transcript.local, `${resumed}.jsonl`), remote: path.join(this.transcript.remote, `${resumed}.jsonl`) });
    if (mappings.length) await this.link.put(mappings);
  }

  /** Sends staged sign-in files and folders once per run. */
  async putMapped(map: FileMapping[]): Promise<void> {
    const fresh = map.filter((mapping) => !this.sent.has(mapping.local) && existsSync(mapping.local));
    for (const mapping of fresh) this.sent.add(mapping.local);
    if (fresh.length) await this.link.put(fresh);
  }

  /** The turn's environment as the microVM should see it: no owner paths, no shell shim, no model sign-in. */
  async environment(source: NodeJS.ProcessEnv, harness: RemoteHarness = "claude"): Promise<Record<string, string>> {
    const env = runtimeEnvironment(REMOTE_ACCOUNT, source);
    for (const name of Object.keys(env)) if (SERVICE_ONLY.test(name) || env[name] === undefined) delete env[name];
    delete env.HOME;
    if (this.secretCapability && harness !== "setup") {
      env.JOINT_BOB_SECRET_CLI = path.join(APP_ROOT, "bin/joint-bob-secret.mjs");
      env.JOINT_BOB_AGENTCORE_SECRETS_URL = `http://127.0.0.1:${SERVER_PORT}/api/webhook-agent/secrets`;
      env.JOINT_BOB_AGENTCORE_SECRETS_TOKEN = this.secretCapability.token;
    }
    if (this.reportCapability && harness !== "setup") {
      env.JOINT_BOB_REPORT_CLI = path.join(APP_ROOT, "bin/joint-bob-report.mjs");
      env.JOINT_BOB_REPORT_URL = `http://127.0.0.1:${SERVER_PORT}/api/webhook-agent/report`;
      env.JOINT_BOB_REPORT_TOKEN = this.reportCapability.token;
    }
    // Only Claude's sign-in can be lent as a placeholder; the other harnesses' sign-ins travel as files or keys named in their stage.
    if (harness !== "claude") return env as Record<string, string>;
    // A relay pool member already holds a placeholder and the relay proxy's address. A sign-in held here is swapped for one.
    if (!env.ANTHROPIC_BASE_URL && env.CLAUDE_CODE_OAUTH_TOKEN) {
      const lease = await directProxyCredential(env.CLAUDE_CODE_OAUTH_TOKEN, "claude", agentcoreConfig().modelOrigin);
      env.CLAUDE_CODE_OAUTH_TOKEN = lease.placeholder;
      env.ANTHROPIC_BASE_URL = lease.baseUrl;
    }
    if (!env.ANTHROPIC_BASE_URL) throw new Error("AgentCore runs need a Claude subscription profile or pool. This machine's own Claude login stays on this machine");
    return env as Record<string, string>;
  }
}

/** Every loopback port the process was told about, plus this machine's own server. */
function loopbackPorts(env: Record<string, string>, args: string[]): number[] {
  const ports = new Set<number>([SERVER_PORT]);
  for (const text of [...Object.values(env), ...args]) for (const match of text.matchAll(/127\.0\.0\.1:(\d+)/g)) ports.add(Number(match[1]));
  return [...ports];
}

export type RemoteHarness = "claude" | "codex" | "kiro" | "antigravity" | "pi" | "setup";

/** What one harness process needs in the microVM besides its arguments. */
export interface HarnessStage {
  harness: RemoteHarness;
  /** Owner files or folders and where they live in the microVM: sign-ins, profile folders. Paths in the environment and arguments are rewritten to match. */
  map?: FileMapping[];
  /** Set after the rewrite: variables only the microVM knows, such as CODEX_HOME. */
  env?: Record<string, string>;
}

/** Replaces each owner path with its microVM path, longest first so a folder never shadows a file inside it. */
export function relocate(text: string, map: FileMapping[]): string {
  return [...map].sort((a, b) => b.local.length - a.local.length).reduce((result, mapping) => result.split(mapping.local).join(mapping.remote), text);
}

/** `spawnInRuntime` for a conversation bound to a run: the same process, started in the microVM. */
export function spawnRemote(run: RemoteRun, command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }, stage: HarnessStage = { harness: "claude" }): ChildProcessWithoutNullStreams {
  return run.link.spawn(command, args.map((arg) => relocate(arg, stage.map ?? [])), {
    cwd: options.cwd,
    harness: stage.harness,
    prepare: async () => {
      const map = stage.map ?? [];
      const env = await run.environment(options.env ?? process.env, stage.harness);
      // These name helper scripts and key files on the owner; git in the microVM authenticates over https with GH_TOKEN through its credential helper.
      delete env.GIT_ASKPASS;
      delete env.GIT_SSH_COMMAND;
      await run.putFor(args, env);
      await run.putMapped(map);
      for (const name of Object.keys(env)) env[name] = relocate(env[name], map);
      Object.assign(env, await run.taskVariables(), stage.env);
      return { env, ports: [...new Set([...loopbackPorts(env, args), await modelProxyPort()])] };
    },
  }) as unknown as ChildProcessWithoutNullStreams;
}

/** The release this owner runs. The microVM installs exactly it at run start, so an unpublished version cannot run there. */
const ownerVersion = (): string => (JSON.parse(readFileSync(path.join(APP_ROOT, "package.json"), "utf8")) as { version: string }).version;

async function openLink(runId: string): Promise<ExecutorLink> {
  const config = agentcoreConfig();
  const target = config.url
    ? directTarget(config.url)
    : agentcoreTarget({ region: config.region!, runtimeArn: config.runtimeArn!, sessionId: runSessionId(runId), keys: awsAccountCredentials(config.awsAccountId!) });
  const link = new ExecutorLink(runId, target, RECONNECT_DELAYS_MS, { version: ownerVersion(), codexVersion: CODEX_VERSION });
  link.onLog = (text) => console.log(`[agentcore ${runId}] ${text.trimEnd()}`);
  await link.connect();
  return link;
}

/** AgentCore wants a session id of at least 33 characters; a run id is 36. */
const runSessionId = (runId: string) => runId.length >= 33 ? runId : runId.padEnd(33, "0");

/**
 * Runs `work` with a microVM holding the worktree: files sent, dependencies installed, this machine's tools linked in.
 * The files come back before the run ends, and before any worktree command the agent runs through the tunnel.
 */
export async function withAgentcoreRun<T>(input: { runId: string; cwd: string }, work: (run: RemoteRun) => Promise<T>): Promise<T> {
  const link = await openLink(input.runId);
  const run = new RemoteRun(link, input.cwd);
  try {
    await link.alias([{ from: process.execPath, to: "node" }, { from: APP_ROOT.replace(/\/$/, ""), to: "app" }]);
    await link.put([{ local: input.cwd, remote: input.cwd }]);
    await link.install(input.cwd, {});
    // A worktree command changes this machine's folder: it must see what the agent changed in the microVM first.
    link.beforeTunnelRequest = async (port, first) => { if (port === SERVER_PORT && /^[A-Z]+ \/api\/worktrees\/agent/.test(first.toString("latin1", 0, 64))) await run.syncBack(); };
    const result = await work(run);
    await run.syncBack();
    return result;
  } finally {
    link.close();
  }
}

/** Turns the worktree in the microVM into a clone of the project's remote at the run's base commit, able to push with `env`'s GH_TOKEN. */
export async function attachGit(run: RemoteRun, cwd: string, git: AgentcoreGit, env: NodeJS.ProcessEnv): Promise<void> {
  const secrets = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const child = spawnRemote(run, "sh", ["-c", ATTACH_GIT_SCRIPT], { cwd, env: { ...secrets, JB_GIT_REMOTE: git.remote, JB_GIT_BASE: git.base } }, { harness: "setup" });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  if (code !== 0) throw new Error(`Could not clone ${git.remote} in the microVM: ${output.trim().slice(-400)}`);
}
