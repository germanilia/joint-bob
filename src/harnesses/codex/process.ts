import { codexAppServerArgs, codexNotInstalled, managedCodexExecutable, managedCodexInstalled } from "../../codex-install.js";
import type { ProviderProfile } from "../../provider-profiles/store.js";
import { prepareCodexProfile } from "./profile.js";
import { mkdir } from "node:fs/promises";
import { promisify } from "node:util";
import { currentRuntime, runtimeExec, runtimeHome, spawnInRuntime } from "../../account-runtime.js";
import { execFile } from "../../subprocess.js";
import { configuredRuntime } from "../runtime-configuration.js";
import { codexDefaults } from "../codex.harness.js";
import { stopProcessGroup } from "../process-lifecycle.js";
import { connectCodex } from "./transport.js";

const execute = promisify(execFile);

export async function startCodex(cwd: string, environment: NodeJS.ProcessEnv, onEvent: Parameters<typeof connectCodex>[1], onTool?: (params: unknown) => Promise<unknown>, profile?: ProviderProfile) {
  const settings = configuredRuntime("codex", codexDefaults(runtimeHome()));
  if (!managedCodexInstalled()) throw new Error(codexNotInstalled);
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
  const child = spawnInRuntime(runtime, managedCodexExecutable(), args, {
    cwd, env: commandEnv, detached: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const connection = connectCodex(child, onEvent, async (method, params) => {
    if (method === "item/tool/call" && onTool) return onTool(params);
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { decision: "decline" };
    throw new Error(`Unsupported Codex app-server request: ${method}`);
  });
  return { ...connection, child, home, async stop() {
    child.stdin.end();
    if (child.pid) await stopProcessGroup(child, "Codex app server");
    await connection.closed;
  } };
}
