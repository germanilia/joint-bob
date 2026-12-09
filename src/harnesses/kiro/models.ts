import { getSettings } from "../../settings.js";
import { runtimeExec } from "../../account-runtime.js";
import { actingAccount } from "../../account-context.js";
import { kiroProfileLaunch, kiroProfileLoginState } from "../../kiro-profiles/native.js";
import { adminAccountId } from "../../ownership.js";
import { listAccessibleProviderProfiles } from "../../provider-profiles/store.js";
import type { ProviderProfile } from "../../provider-profiles/store.js";
import { execFile } from "../../subprocess.js";
import { promisify } from "node:util";
import { configuredRuntime } from "../runtime-configuration.js";
import type { HarnessModel } from "../runtime.js";

const execute = promisify(execFile);
export const kiroThinkingLevels = ["low", "medium", "high", "xhigh", "max"];

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid Kiro ACP ${label}`);
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Invalid Kiro ACP ${label}`);
  return value;
}

/** The machine's own `kiro-cli` sign-in first, then the signed-in Kiro profiles this account can use: a node that signs in only through profiles still lists its models. */
export async function kiroModels(): Promise<HarnessModel[]> {
  if (!getSettings().kiroEnabled) return [];
  let stdout: string | undefined;
  try { stdout = await queryKiroCatalogue(); }
  catch (error) { console.warn("Kiro model discovery unavailable", { code: (error as NodeJS.ErrnoException).code }); }
  if (stdout !== undefined) return parseKiroCatalogue(stdout);
  const owner = actingAccount()?.accountId ?? adminAccountId();
  const profiles = owner ? listAccessibleProviderProfiles(owner, "interactive").filter((profile) => profile.provider === "kiro") : [];
  for (const profile of profiles) {
    try {
      if ((await kiroProfileLoginState(profile)).signedIn) return await kiroSubscriptionModels(profile);
    } catch (error) { console.warn("Kiro model discovery with a profile unavailable", { code: (error as NodeJS.ErrnoException).code }); }
  }
  return [{ provider: "kiro", id: "default", label: "Kiro default", thinkingLevels: kiroThinkingLevels }];
}

export async function kiroSubscriptionModels(profile?: ProviderProfile): Promise<HarnessModel[]> {
  if (!getSettings().kiroEnabled) return [];
  return parseKiroCatalogue(await queryKiroCatalogue(profile));
}

async function queryKiroCatalogue(profile?: ProviderProfile): Promise<string> {
  const settings = configuredRuntime("kiro", getSettings().runtimes.kiro);
  const env = { ...process.env, KIRO_HOME: settings.configPath, KIRO_NO_AUTO_UPDATE: "1" };
  const run = async (args: string[]) => {
    const native = profile ? await kiroProfileLaunch(profile, env, args) : { command: settings.executable || "kiro-cli", args, env };
    const launch = runtimeExec(native.command, native.args, native.env);
    return execute(launch.command, launch.args, { env: launch.env, timeout: 5_000, maxBuffer: 1024 * 1024 });
  };
  await run(["whoami"]);
  const { stdout } = await run(["chat", "--no-interactive", "--list-models", "--format", "json"]);
  return stdout;
}

function parseKiroCatalogue(stdout: string): HarnessModel[] {
  const catalogue = object(JSON.parse(stdout), "model catalogue");
  if (!Array.isArray(catalogue.models)) throw new Error("Invalid Kiro ACP model catalogue");
  return catalogue.models.map((value) => {
    const model = object(value, "catalogue model");
    return {
      provider: "kiro",
      id: requiredString(model.model_id, "model ID"),
      label: requiredString(model.model_name, "model name"),
      thinkingLevels: kiroThinkingLevels,
    };
  });
}
