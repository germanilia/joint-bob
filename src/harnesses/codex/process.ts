import { codexAppServerArgs, codexNotInstalled, managedCodexExecutable, managedCodexInstalled } from "../../codex-install.js";
import { currentRuntime, runtimeHome, spawnInRuntime } from "../../account-runtime.js";
import { configuredRuntime } from "../runtime-configuration.js";
import { codexDefaults } from "../codex.harness.js";
import { stopProcessGroup } from "../process-lifecycle.js";
import { connectCodex } from "./transport.js";

export function startCodex(cwd: string, environment: NodeJS.ProcessEnv, onEvent: Parameters<typeof connectCodex>[1]) {
  const settings = configuredRuntime("codex", codexDefaults(runtimeHome()));
  if (!managedCodexInstalled()) throw new Error(codexNotInstalled);
  // The app server authenticates through its own node-local account, not ambient provider credentials.
  const commandEnv: NodeJS.ProcessEnv = { ...environment, CODEX_HOME: settings.configPath };
  for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME_OVERRIDE"]) delete commandEnv[name];
  const child = spawnInRuntime(currentRuntime(), managedCodexExecutable(), codexAppServerArgs, {
    cwd, env: commandEnv, detached: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const connection = connectCodex(child, onEvent, async (method) => {
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { decision: "decline" };
    throw new Error(`Unsupported Codex app-server request: ${method}`);
  });
  return { ...connection, child, async stop() {
    child.stdin.end();
    if (child.pid) await stopProcessGroup(child, "Codex app server");
    await connection.closed;
  } };
}
