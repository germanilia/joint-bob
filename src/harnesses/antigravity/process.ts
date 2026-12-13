import { currentRuntime, runtimeExec, spawnInRuntime } from "../../account-runtime.js";
import { remoteRunFor, spawnRemote, type HarnessStage } from "../../agentcore/runs.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { getSettings } from "../../settings.js";
import path from "node:path";
import { configuredRuntime } from "../runtime-configuration.js";

const GOOGLE_AUTH_ENV = [
  "AGY_ADC_AUTH", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GEMINI_BASE_URL",
];

// Forces agy's CompositeTokenStorage to use the per-HOME token file instead of the OS keyring,
// preventing macOS "Keychain Not Found" dialogs in isolated profile/account homes and keeping
// credentials isolated per profile.
const KEYRING_BYPASS_SSH_CONNECTION = "127.0.0.1 1 127.0.0.1 2";

export function antigravitySettings() {
  return configuredRuntime("antigravity", getSettings().runtimes.antigravity);
}

export function antigravityEnvironment(environment: NodeJS.ProcessEnv, home?: string): NodeJS.ProcessEnv {
  const settings = antigravitySettings();
  const sshConnection = process.env.SSH_CONNECTION === KEYRING_BYPASS_SSH_CONNECTION
    ? "127.0.0.1 1 127.0.0.1 3"
    : KEYRING_BYPASS_SSH_CONNECTION;
  const result: NodeJS.ProcessEnv = {
    ...environment,
    HOME: home ?? (settings.configPath ? path.dirname(settings.configPath) : currentRuntime().home),
    SSH_CONNECTION: sshConnection,
  };
  for (const name of GOOGLE_AUTH_ENV) delete result[name];
  return result;
}

/** The microVM gets the profile's whole home, or this machine's own Google sign-in files. */
function remoteStage(home?: string): HarnessStage {
  // A profile's home also holds its whole conversation history and caches (over a gigabyte): only what signs the CLI in is sent.
  if (home) return { harness: "antigravity", env: { HOME: "/root/agy-home" }, map: [".gemini/config", ".gemini/antigravity-cli/antigravity-oauth-token", ".gemini/antigravity-cli/installation_id", ".gemini/antigravity-cli/cache"]
    .map((name) => ({ local: path.join(home, name), remote: path.join("/root/agy-home", name) })) };
  const folder = antigravitySettings().configPath;
  return { harness: "antigravity", env: { HOME: "/root" }, map: ["oauth_creds.json", "google_accounts.json", "installation_id"].map((name) => ({ local: path.join(folder, name), remote: `/root/.gemini/${name}` })) };
}

export function spawnAntigravity(cwd: string, args: string[], environment: NodeJS.ProcessEnv, home?: string, conversation?: { projectId: string; sessionId: string }): ChildProcessWithoutNullStreams {
  const options = { cwd, env: antigravityEnvironment(environment, home), detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"] };
  // On AgentCore the CLI runs in the microVM, signed in with the files staged beside it.
  const remote = conversation && remoteRunFor(conversation.projectId, conversation.sessionId);
  if (remote) return spawnRemote(remote, "agy", args, options, remoteStage(home));
  const executable = antigravitySettings().executable || "agy";
  const command = home ? "/usr/bin/env" : executable;
  const commandArgs = home ? [`HOME=${home}`, executable, ...args] : args;
  return spawnInRuntime(currentRuntime(), command, commandArgs, options);
}

export function antigravityRuntimeCommand(args: string[], environment: NodeJS.ProcessEnv, home?: string) {
  const executable = antigravitySettings().executable || "agy";
  const command = home ? "/usr/bin/env" : executable;
  const commandArgs = home ? [`HOME=${home}`, executable, ...args] : args;
  return runtimeExec(command, commandArgs, antigravityEnvironment(environment, home));
}
