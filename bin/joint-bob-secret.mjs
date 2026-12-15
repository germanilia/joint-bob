#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { pipeline } from "node:stream/promises";
import { resolveDataDirectory } from "../dist/data-directory.js";
import { createLogMaskingStream, registerEnvironmentLogSecrets } from "../scripts/log-masking.mjs";
import { secretAgentAccounts, secretAgentAccountEnvironment } from "../dist/secret-agent.js";

const usage = "Usage: joint-bob-secret list | run ACCOUNT_ID -- COMMAND [ARGS...]";

async function selectRemoteAccount(token, accountId) {
  const response = await fetch(process.env.JOINT_BOB_AGENTCORE_SECRETS_URL, {
    method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(accountId ? { accountId } : {}),
  });
  if (!response.ok) throw new Error(`Secret account request failed (${response.status})`);
  return response.json();
}

async function main() {
  const remote = process.env.JOINT_BOB_AGENTCORE_SECRETS_TOKEN;
  const token = remote || process.env.JOINT_BOB_SECRET_TOKEN;
  if (!token) throw new Error("Secret account access is unavailable outside a Joint Bob conversation");
  const [verb, accountId, separator, command, ...args] = process.argv.slice(2);
  if (verb === "list" && !accountId) {
    console.log(JSON.stringify(remote ? await selectRemoteAccount(token) : secretAgentAccounts(token)));
    return;
  }
  if (verb !== "run" || !/^[0-9a-f-]{36}$/i.test(accountId ?? "") || separator !== "--" || !command) throw new Error(usage);
  const { values, removeNames } = remote ? await selectRemoteAccount(token, accountId) : secretAgentAccountEnvironment(token, accountId);
  const env = { ...process.env };
  for (const name of removeNames) delete env[name];
  delete env.JOINT_BOB_SECRET_TOKEN;
  delete env.JOINT_BOB_AGENTCORE_SECRETS_TOKEN;
  Object.assign(env, values);
  registerEnvironmentLogSecrets({ ...values, JOINT_BOB_SECRET_ENV_NAMES: JSON.stringify(Object.keys(values)) }, resolveDataDirectory());
  const child = spawn(command, args, { env, stdio: ["inherit", "pipe", "pipe"] });
  const output = Promise.all([
    pipeline(child.stdout, createLogMaskingStream(), process.stdout, { end: false }),
    pipeline(child.stderr, createLogMaskingStream(), process.stderr, { end: false }),
  ]);
  output.catch(() => { child.kill("SIGTERM"); });
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  process.on("SIGINT", () => child.kill("SIGINT"));
  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1)));
  });
  await output;
  process.exitCode = exitCode;
}

main().catch((error) => {
  // Error paths never print variable values or the credential-bearing environment.
  console.error(error instanceof Error ? error.message : "Secret command failed");
  process.exitCode = 1;
});
