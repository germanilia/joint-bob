import { codexAppServerArgs, codexNotInstalled, managedCodexExecutable, managedCodexInstalled } from "../../codex-install.js";
import type { ProviderProfile } from "../../provider-profiles/store.js";
import { prepareCodexProfile } from "./profile.js";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { agentcoreConfig, remoteRunFor, spawnRemote, type RemoteRun } from "../../agentcore/runs.js";
import { directProxyCredential } from "../../provider-profiles/relay-proxy.js";
import { promisify } from "node:util";
import { currentRuntime, runtimeExec, runtimeHome, spawnInRuntime } from "../../account-runtime.js";
import { execFile } from "../../subprocess.js";
import { configuredRuntime } from "../runtime-configuration.js";
import { codexDefaults } from "../codex.harness.js";
import { stopProcessGroup } from "../process-lifecycle.js";
import { connectCodex } from "./transport.js";

const execute = promisify(execFile);

/**
 * Codex in the microVM holds only a placeholder, given as the key of a model provider whose address is this machine's
 * loopback proxy. The proxy puts the real ChatGPT token on each model request, so the sign-in never leaves this machine.
 */
async function spawnRemoteCodex(remote: RemoteRun, codexHome: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  const access = JSON.parse(await readFile(path.join(codexHome, "auth.json"), "utf8")).tokens?.access_token;
  if (typeof access !== "string") throw new Error("AgentCore Codex runs need this machine's ChatGPT sign-in for Codex. Sign in to Codex on this machine first");
  const lease = await directProxyCredential(access, "openai-codex", agentcoreConfig().modelOrigin);
  const provider = `{name="joint-bob",base_url="${lease.baseUrl}/codex",env_key="JOINT_BOB_CODEX_KEY",wire_api="responses"}`;
  return spawnRemote(remote, "codex", ["-c", 'model_provider="joint-bob"', "-c", `model_providers.joint-bob=${provider}`, ...args], options,
    { harness: "codex", env: { CODEX_HOME: "/root/.codex", JOINT_BOB_CODEX_KEY: lease.placeholder } });
}

export async function startCodex(cwd: string, environment: NodeJS.ProcessEnv, onEvent: Parameters<typeof connectCodex>[1], onTool?: (params: unknown) => Promise<unknown>, profile?: ProviderProfile, conversation?: { projectId: string; sessionId: string }) {
  const settings = configuredRuntime("codex", codexDefaults(runtimeHome()));
  // On AgentCore the app server is the image's, so this machine needs no install of its own.
  const remote = conversation && remoteRunFor(conversation.projectId, conversation.sessionId);
  if (!remote && !managedCodexInstalled()) throw new Error(codexNotInstalled);
  const runtime = currentRuntime();
  // Codex refuses to start if an explicit CODEX_HOME is missing, even for account discovery.
  const home = profile ? await prepareCodexProfile(profile) : settings.configPath;
  if (runtime.name) {
    const { command, args, env } = runtimeExec("/bin/mkdir", ["-p", "-m", "700", "--", home]);
    await execute(command, args, { env, timeout: 15_000, killSignal: "SIGKILL" });
  } else {
    await mkdir(home, { recursive: true, mode: 0o700 });
  }
  // The app server authenticates through its own node-local account, not ambient provider credentials.
  const commandEnv: NodeJS.ProcessEnv = { ...environment, CODEX_HOME: home };
  for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME_OVERRIDE"]) delete commandEnv[name];
  const args = onTool ? [...codexAppServerArgs, "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "view_image", "--disable", "multi_agent", "--disable", "multi_agent_v2", "--disable", "goals", "--disable", "browser_use", "--disable", "in_app_browser", "--disable", "computer_use", "--disable", "image_generation"] : codexAppServerArgs;
  const spawnOptions = { cwd, env: commandEnv, detached: true, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"] };
  // On AgentCore the app server runs in the microVM with this machine's Codex sign-in beside it.
  const child = remote
    ? await spawnRemoteCodex(remote, home, args, spawnOptions)
    : spawnInRuntime(runtime, managedCodexExecutable(), args, spawnOptions);
  const connection = connectCodex(child, onEvent, async (method, params) => {
    if (method === "item/tool/call" && onTool) return onTool(params);
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { decision: "decline" };
    throw new Error(`Unsupported Codex app-server request: ${method}`);
  }, remote ? { initialize: 480_000 } : {});
  return { ...connection, child, home, async stop() {
    child.stdin.end();
    if (child.pid || remote) await stopProcessGroup(child, "Codex app server");
    await connection.closed;
  } };
}

