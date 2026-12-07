import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import type { BobSettings } from "../src/control-center/bob-store.js";
import type { ProjectRecord } from "../src/types.js";

// GET /api/control-center/system failed with "Could not obtain GitHub App installation token" because Bob read its
// decision model's key through the full agent environment, which mints every attached GitHub App's token.
test("Bob reads the decision model's key while an attached GitHub App cannot get a token", async () => {
  const saved = { dataDir: process.env.PI_WEB_DATA_DIR, proxy: process.env.HTTPS_PROXY, useProxy: process.env.NODE_USE_ENV_PROXY };
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "joint-bob-bob-decision-"));
  try {
    process.env.PI_WEB_DATA_DIR = dataDir;
    // The token script inherits this: its request to GitHub fails at once, offline, like a refused App.
    process.env.NODE_USE_ENV_PROXY = "1";
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    const database = openNodeDatabase(path.join(dataDir, "node.db"));
    database.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT); CREATE TABLE project_aliases (alias_id TEXT PRIMARY KEY, project_id TEXT);");
    database.exec("INSERT INTO workspaces VALUES ('work'); INSERT INTO projects VALUES ('project-a', 'work');");
    database.close();
    const secrets = await import("../src/secrets.js");
    const { bobDecisionModel } = await import("../src/server/bob.js");

    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const app = await secrets.saveSecretAccount({ label: "Refused App", provider: "github", variables: [
      { name: "GITHUB_APP_ID", kind: "value", value: "123" },
      { name: "GITHUB_APP_INSTALLATION_ID", kind: "value", value: "456" },
      { name: "GITHUB_APP_PRIVATE_KEY", kind: "file", value: privateKey },
    ] });
    const typesafe = await secrets.saveSecretAccount({ label: "TypeSafe", provider: "typesafe", variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: "synthetic-typesafe-key" }] });
    await secrets.setScopeSecretAccounts("project", "project-a", [app.id, typesafe.id]);

    assert.throws(() => secrets.genericSecretEnvironment("project-a"), /Could not obtain GitHub App installation token for Refused App/);
    const model = await bobDecisionModel([{ id: "project-a" } as ProjectRecord], { classifier: "typesafe" } as BobSettings);
    assert.equal(model?.apiKey, "synthetic-typesafe-key");
  } finally {
    for (const [name, value] of [["PI_WEB_DATA_DIR", saved.dataDir], ["HTTPS_PROXY", saved.proxy], ["NODE_USE_ENV_PROXY", saved.useProxy]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
