import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { startSupervisor } from "../scripts/joint-bob-supervisor.mjs";
import { requestSupervisor } from "../scripts/supervisor-client.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

const root = mkdtempSync(path.join(os.tmpdir(), "joint-bob-secret-agent-"));
process.env.PI_WEB_DATA_DIR = root;
const setup = openNodeDatabase(path.join(root, "node.db"));
setup.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT); CREATE TABLE project_aliases (alias_id TEXT PRIMARY KEY, project_id TEXT); INSERT INTO workspaces VALUES ('work'); INSERT INTO projects VALUES ('project-a','work'), ('project-b','work');");
setup.close();
const secrets = await import("../src/secrets.js");
const agent = await import("../src/secret-agent.js");

test("conversation cleanup locates only the deleted conversation's agent grants by index", async () => {
  const { browserAgentEnvironment, revokeBrowserAgentTokens } = await import("../src/browser-agent.js");
  const { ntfyAgentEnvironment, revokeNtfyAgentTokens } = await import("../src/ntfy-agent.js");
  const db = openNodeDatabase(path.join(root, "node.db"));
  try {
    for (const [table, issue, revoke] of [
      ["browser_agent_tokens", browserAgentEnvironment, revokeBrowserAgentTokens],
      ["ntfy_agent_tokens", ntfyAgentEnvironment, revokeNtfyAgentTokens],
    ] as const) {
      issue("project-a", "pi", "old");
      issue("project-b", "pi", "old");
      issue("project-a", "pi", "other");
      revoke("project-a", "old");
      const plan = db.prepare(`EXPLAIN QUERY PLAN DELETE FROM ${table} WHERE project_id=? AND conversation_id=?`).get("project-a", "old");
      assert.match(String(plan?.detail), /SEARCH .*\(project_id=\? AND conversation_id=\?\)/);
      const remaining = db.prepare(`SELECT project_id, conversation_id FROM ${table} ORDER BY project_id`).all();
      assert.deepEqual(remaining.map(row => [row.project_id, row.conversation_id]), [["project-a", "other"], ["project-b", "old"]]);
    }
  } finally { db.close(); }
});

test("a scheduled health check can open initialized settings while another process writes", async () => {
  const { reliabilityDatabase } = await import("../src/provider-profiles/pool-health.js");
  const db = reliabilityDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { reliabilityDatabase } from "./dist/provider-profiles/pool-health.js";
      const db = reliabilityDatabase();
      console.log(db.prepare("PRAGMA busy_timeout").get().timeout);
    `], { env: { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_AUTOMATION_RUN_ID: randomUUID() }, encoding: "utf8", timeout: 7500 });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Number(result.stdout) > 11_400);
    assert.equal(db.prepare("PRAGMA busy_timeout").get()?.timeout, 5000);
  } finally { db.exec("ROLLBACK"); }
});

// 2026-12-27: "vplans", a website login, was attached to a conversation. The list omitted it and run refused it as
// "not available", so the agent reported four times that the credentials were not attached.
test("the list names an attached website account with its origin, and run on it says to sign in with login-fill", async () => {
  const site = await secrets.saveSecretAccount({ label: "VPlans", provider: "website", websiteOrigin: "https://app.vplans.example", variables: [
    { name: "LOGIN_USERNAME", kind: "value", value: "synthetic-site-user" },
    { name: "LOGIN_PASSWORD", kind: "value", value: "synthetic-site-password" },
  ] });
  await secrets.setScopeSecretAccounts("conversation", "pi:site", [site.id]);
  const { JOINT_BOB_SECRET_TOKEN: token, JOINT_BOB_SECRET_CLI: cli } = agent.secretAgentEnvironment("project-a", "pi", "site");
  assert.deepEqual(agent.secretAgentAccounts(token).find((account) => account.id === site.id),
    { id: site.id, label: "VPlans", provider: "website", scope: "conversation", variables: ["LOGIN_USERNAME", "LOGIN_PASSWORD"], websiteOrigin: "https://app.vplans.example" });
  assert.throws(() => agent.secretAgentAccountEnvironment(token, site.id), /login-fill SELECTOR <selector> [0-9a-f-]{36} VARIABLE/);
  const env = { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_SECRET_TOKEN: token };
  const accounts = spawnSync(process.execPath, [cli, "list"], { env, encoding: "utf8" });
  assert.equal(accounts.status, 0, accounts.stderr);
  assert.match(accounts.stdout, /"VPlans"/);
  assert.match(accounts.stdout, /https:\/\/app\.vplans\.example/);
  const denied = spawnSync(process.execPath, [cli, "run", site.id, "--", process.execPath, "-e", "process.stdout.write('ran')"], { env, encoding: "utf8" });
  assert.equal(denied.status, 1);
  assert.doesNotMatch(denied.stdout, /ran/);
  assert.match(denied.stderr, /login-fill SELECTOR <selector> [0-9a-f-]{36} VARIABLE/);
  assert.doesNotMatch(accounts.stdout + denied.stderr + denied.stdout, /synthetic-/);
});

test("a remote run is not offered a website account: it has no browser to sign in with", async () => {
  const { RemoteRun } = await import("../src/agentcore/runs.js");
  const site = await secrets.saveSecretAccount({ label: "VPlans", provider: "website", websiteOrigin: "https://app.vplans.example", variables: [{ name: "LOGIN_USERNAME", kind: "value", value: "synthetic-site-user" }] });
  const token = await secrets.saveSecretAccount({ label: "Project token", provider: "custom", variables: [{ name: "PROJECT_TOKEN", kind: "value", value: "synthetic-project-token" }] });
  const remote = new RemoteRun({} as never, "/tmp/work");
  remote.allowSecrets("project-a", [site.id, token.id]);
  assert.deepEqual(remote.secretAccounts().map((account) => account.id), [token.id]);
});

test("selects only attached accounts for one command without exposing values in metadata", async () => {
  try {
    const one = await secrets.saveSecretAccount({ label: "Dev AWS", provider: "aws", variables: [
      { name: "AWS_ACCESS_KEY_ID", kind: "value", value: "synthetic-dev-id" },
      { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "synthetic-dev-secret" },
    ] });
    const two = await secrets.saveSecretAccount({ label: "Prod AWS", provider: "aws", variables: [
      { name: "AWS_ACCESS_KEY_ID", kind: "value", value: "synthetic-prod-id" },
      { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: "synthetic-prod-secret" },
    ] });
    const outside = await secrets.saveSecretAccount({ label: "Elsewhere", provider: "custom", variables: [{ name: "OTHER_TOKEN", kind: "value", value: "synthetic-other" }] });
    await secrets.setScopeSecretAccounts("workspace", "work", [one.id, two.id]);
    await secrets.setScopeSecretAccounts("conversation", "pi:only-this", [outside.id]);
    assert.equal(secrets.genericSecretEnvironment("project-a").AWS_ACCESS_KEY_ID, undefined);
    const { JOINT_BOB_SECRET_TOKEN: token, JOINT_BOB_SECRET_CLI: cli } = agent.secretAgentEnvironment("project-a", "pi", "another-session");
    assert.ok(token && cli);
    const listed = JSON.stringify(agent.secretAgentAccounts(token));
    assert.match(listed, /Dev AWS|Prod AWS/);
    assert.doesNotMatch(listed, /synthetic-/);
    assert.ok(!listed.includes(outside.id));
    assert.throws(() => agent.secretAgentAccountEnvironment(token, outside.id), /not available/);
    assert.throws(() => agent.secretAgentAccountEnvironment("wrong", one.id), /unavailable/);
    const selected = agent.secretAgentAccountEnvironment(token, two.id);
    assert.equal(selected.values.AWS_ACCESS_KEY_ID, "synthetic-prod-id");
    assert.equal(selected.values.AWS_SECRET_ACCESS_KEY, "synthetic-prod-secret");
    assert.ok(selected.removeNames.includes("AWS_SESSION_TOKEN"));
    assert.equal(agent.secretAgentAccountEnvironment(token, one.id).values.AWS_ACCESS_KEY_ID, "synthetic-dev-id");

    const writer = openNodeDatabase(path.join(root, "node.db"));
    writer.exec("BEGIN IMMEDIATE");
    try {
      const accounts = spawnSync(process.execPath, [cli, "list"], {
        env: { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_SECRET_TOKEN: token }, encoding: "utf8",
      });
      assert.equal(accounts.status, 0, accounts.stderr);
      assert.match(accounts.stdout, /Dev AWS/);
      assert.doesNotMatch(accounts.stdout, /synthetic-/);
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }

    // The CLI adds the selected values to its child process, not to stdout or its parent.
    const child = spawnSync(process.execPath, [cli, "run", two.id, "--", process.execPath, "-e", "process.stdout.write(String(process.env.AWS_ACCESS_KEY_ID === 'synthetic-prod-id' && process.env.AWS_SECRET_ACCESS_KEY === 'synthetic-prod-secret' && !process.env.AWS_SESSION_TOKEN))"], {
      env: { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_SECRET_TOKEN: token, AWS_ACCESS_KEY_ID: "synthetic-dev-id", AWS_SECRET_ACCESS_KEY: "synthetic-dev-secret", AWS_SESSION_TOKEN: "old-session" }, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "true");
    assert.doesNotMatch(child.stderr, /synthetic-/);
    const supervisor = await startSupervisor({ dataDirectory: path.join(root, "state"), app: {
      executable: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: root, env: {},
    } });
    try {
      const id = randomUUID();
      const request = (body: unknown) => requestSupervisor(supervisor.socketPath, supervisor.token, body);
      await request({ action: "start", id, identity: "synthetic", name: "selected account log test", executable: process.execPath,
        args: [cli, "run", two.id, "--", process.execPath, "-e", "console.log(process.env.AWS_SECRET_ACCESS_KEY);console.error(process.env.AWS_SECRET_ACCESS_KEY)"],
        cwd: root, env: { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_SECRET_TOKEN: token,
          JOINT_BOB_TASK_SOCKET: supervisor.socketPath, JOINT_BOB_TASK_TOKEN: supervisor.token },
      });
      const deadline = Date.now() + 10000;
      while ((await request({ action: "task", id }) as { status: string }).status !== "completed") {
        assert.ok(Date.now() < deadline, "selected account command did not complete");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const logged = await readFile(path.join(root, "state", "background-tasks", `${id}.log`), "utf8");
      assert.ok(!logged.includes("synthetic-prod-secret"), "explicitly selected account values must be registered before the command can log them");
      assert.ok(logged.includes("***\n"));
    } finally { await supervisor.close(); }
    const denied = spawnSync(process.execPath, [cli, "run", outside.id, "--", process.execPath, "-e", "process.stdout.write('ran')"], {
      env: { HOME: root, PI_WEB_DATA_DIR: root, JOINT_BOB_SECRET_TOKEN: token }, encoding: "utf8",
    });
    assert.equal(denied.status, 1);
    assert.doesNotMatch(denied.stdout, /ran/);
    await secrets.setScopeSecretAccounts("workspace", "work", [one.id]);
    assert.throws(() => agent.secretAgentAccountEnvironment(token, two.id), /not available/, "removing an attachment revokes existing tokens");
    const database = openNodeDatabase(path.join(root, "node.db"));
    database.prepare("UPDATE secret_agent_tokens SET expires_at=0").run();
    database.close();
    assert.throws(() => agent.secretAgentAccounts(token), /unavailable/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
