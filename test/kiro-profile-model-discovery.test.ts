import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runAsAccount } from "../src/account-context.js";
import { getClusterNode } from "../src/cluster.js";
import { answerKiroProfileLogin, startKiroProfileLogin } from "../src/kiro-profiles/native.js";
import { kiroModels } from "../src/harnesses/kiro/models.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { getSettings, updateSettings } from "../src/settings.js";

await getClusterNode();
const levels = ["low", "medium", "high", "xhigh", "max"];

test("A node that signs in to Kiro only through a profile still lists the account's models", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kiro-profile-models-"));
  const previous = getSettings().runtimes.kiro;
  const executable = path.join(root, "kiro-fixture.mjs");
  const configPath = path.join(root, "config");
  await mkdir(configPath, { recursive: true });
  // The machine has no sign-in; only the profile's key lets Kiro answer.
  await writeFile(executable, `#!${process.execPath}
if (process.env.KIRO_API_KEY !== "good-key") process.exit(1);
if (process.argv.includes("--list-models")) process.stdout.write(JSON.stringify({ models: [{ model_id: "account-model", model_name: "Account model" }] }));
`);
  await chmod(executable, 0o700);
  updateSettings({ runtimes: { ...getSettings().runtimes, kiro: { ...previous, executable, configPath, sessionPath: path.join(configPath, "sessions") } } });
  const account = { accountId: "kiro-models-owner", username: "kiro-models-owner", role: null, isRemoteLogin: false, homeNodeId: null };
  try {
    const profile = createProviderProfile(account.accountId, { provider: "kiro", label: "Kiro key", kiro: { apiKey: true } });
    await runAsAccount(account, async () => {
      assert.deepEqual(await kiroModels(), [{ provider: "kiro", id: "default", label: "Kiro default", thinkingLevels: levels }], "signed out: only the default");
      await startKiroProfileLogin(profile);
      await answerKiroProfileLogin(profile, "good-key");
      assert.deepEqual(await kiroModels(), [{ provider: "kiro", id: "account-model", label: "Account model", thinkingLevels: levels }]);
    });
  } finally {
    updateSettings({ runtimes: { ...getSettings().runtimes, kiro: previous } });
    await rm(root, { recursive: true, force: true });
  }
});
