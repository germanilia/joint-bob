import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment } from "./dev-nodes.js";
import { writeManagedCodexFixture } from "./codex-managed-fixture.js";

interface HarnessStatus { id: string; ready: boolean; forks: boolean; unavailableReason?: string }
interface RuntimeSettings { executable: string; configPath: string; sessionPath: string }

let root: string;
let environment: DevEnvironment;
let server: ChildProcess | undefined;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-harness-readiness-"));
  environment = await seedDevEnvironment(root, 1);
  server = await startDevNode(environment, environment.nodes[0]);
}, { timeout: 120_000 });

after(async () => {
  if (server) await stopDevNode(server);
  await rm(root, { recursive: true, force: true });
});

/** A CLI that is installed but reports no signed-in account, the way `claude auth status` and `kiro-cli whoami` do. */
async function signedOutCli(name: string): Promise<string> {
  const file = path.join(root, `${name}-signed-out`);
  await writeFile(file, `#!/bin/sh
case "$1" in
  --version) echo "1.0.0" ;;
  auth) echo '{"loggedIn": false, "authMethod": "none"}'; exit 1 ;;
  whoami) echo "Not logged in"; exit 1 ;;
  *) exit 1 ;;
esac
`);
  await chmod(file, 0o755);
  return file;
}

async function harnessStatuses(): Promise<HarnessStatus[]> {
  const session = await signIn(environment, environment.nodes[0]);
  const response = await api<{ harnesses: HarnessStatus[] }>(environment.nodes[0], session, "GET", "/harnesses");
  assert.equal(response.status, 200);
  return response.body.harnesses;
}

test("seeded harnesses are ready and unconfigured native harnesses are unavailable", { timeout: 60_000 }, async () => {
  const node = environment.nodes[0];
  const session = await signIn(environment, node);
  const current = (await api<{ runtimes: Record<string, RuntimeSettings> }>(node, session, "GET", "/settings")).body;
  const put = await api(node, session, "PUT", "/settings", {
    runtimes: { ...current.runtimes, antigravity: { ...current.runtimes.antigravity, executable: path.join(root, "missing-agy") } },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const statuses = await harnessStatuses();
  assert.deepEqual(statuses.map(({ id, ready }) => ({ id, ready })), [
    { id: "pi", ready: true }, { id: "claude", ready: true }, { id: "kiro", ready: true },
    { id: "antigravity", ready: false }, { id: "codex", ready: false },
  ]);
  assert.match(statuses.find(({ id }) => id === "antigravity")!.unavailableReason!, /Google Antigravity CLI unavailable/);
  const codex = await api(node, session, "GET", "/harnesses/codex/model-options");
  assert.equal(codex.status, 200);
  assert.deepEqual(codex.body, { providers: [], models: [] });
});

test("app-managed Codex becomes selectable without using an external executable", { timeout: 60_000 }, async () => {
  const node = environment.nodes[0];
  const session = await signIn(environment, node);
  const managedRoot = await writeManagedCodexFixture(node.dataDir, `#!/bin/sh
exec '${process.execPath}' -e '
const rl = require("node:readline").createInterface({input:process.stdin});
rl.on("line", line => {
  const msg = JSON.parse(line);
  const results = {
    "initialize": {},
    "account/read": { account: { type: "chatgpt" }, requiresOpenaiAuth: true },
    "model/list": { data: [{ id: "codex-fixture", model: "codex-fixture", displayName: "Codex Fixture", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }], nextCursor: null },
  };
  if (msg.id) console.log(JSON.stringify({ id: msg.id, result: results[msg.method] }));
});'
`);
  const current = (await api<{ runtimes: Record<string, RuntimeSettings> }>(node, session, "GET", "/settings")).body;
  try {
    const update = await api(node, session, "PUT", "/settings", { runtimes: { ...current.runtimes, codex: { ...current.runtimes.codex, executable: path.join(root, "missing-external-codex") } } });
    assert.equal(update.status, 200, JSON.stringify(update.body));
    assert.equal((await harnessStatuses()).find(({ id }) => id === "codex")?.ready, true);
    const options = await api<{ models: Array<{ id: string }> }>(node, session, "GET", "/harnesses/codex/model-options");
    assert.equal(options.status, 200, JSON.stringify(options.body));
    assert.deepEqual(options.body.models.map(({ id }) => id), ["codex-fixture"]);
    const automations = await api<{ models: Array<{ id: string; harnessId: string }> }>(node, session, "GET", "/automations/options");
    assert.equal(automations.status, 200, JSON.stringify(automations.body));
    assert.deepEqual(automations.body.models.filter(({ harnessId }) => harnessId === "codex").map(({ id }) => id), ["codex-fixture"]);
  } finally {
    await api(node, session, "PUT", "/settings", { runtimes: current.runtimes });
    await rm(managedRoot, { recursive: true, force: true });
  }
});

test("Codex device sign-in runs from Settings and refreshes the model picker", { timeout: 60_000 }, async () => {
  const node = environment.nodes[0];
  const session = await signIn(environment, node);
  const codexHome = path.join(root, "codex-login-home");
  await mkdir(codexHome);
  const managedRoot = await writeManagedCodexFixture(node.dataDir, `#!/bin/sh
exec '${process.execPath}' -e '
const fs = require("node:fs"), path = require("node:path");
const auth = path.join(process.env.CODEX_HOME, "signed-in");
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (value) => console.log(JSON.stringify(value));
let approval;
rl.on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "account/login/start") {
    if (params.type !== "chatgptDeviceCode") process.exit(7);
    send({ id, result: { type: "chatgptDeviceCode", loginId: "fixture", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-EFGH" } });
    approval = setInterval(() => {
      if (!fs.existsSync(path.join(process.env.CODEX_HOME, "approve"))) return;
      clearInterval(approval);
      fs.writeFileSync(auth, "yes");
      send({ method: "account/login/completed", params: { loginId: "fixture", success: true, error: null } });
    }, 20);
    return;
  }
  if (method === "account/login/cancel") {
    if (params.loginId !== "fixture") process.exit(8);
    clearInterval(approval);
    send({ id, result: { status: "canceled" } });
    return;
  }
  const result = {
    "initialize": {},
    "account/read": { account: fs.existsSync(auth) ? { type: "chatgpt", email: "private@example.test" } : null, requiresOpenaiAuth: true },
    "model/list": { data: [{ id: "fixture-model", model: "fixture-model", displayName: "Fixture model", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }], nextCursor: null },
  }[method];
  send({ id, result });
});'
`);
  const current = (await api<{ runtimes: Record<string, RuntimeSettings> }>(node, session, "GET", "/settings")).body;
  const endpoint = "/harnesses/codex/login";
  type LoginResponse = { login: { state: string; url?: string; userCode?: string; message: string } | null; signedIn?: boolean };
  try {
    const update = await api(node, session, "PUT", "/settings", { runtimes: { ...current.runtimes, codex: { ...current.runtimes.codex, executable: "", configPath: codexHome } } });
    assert.equal(update.status, 200, JSON.stringify(update.body));
    const start = () => api<LoginResponse>(node, session, "POST", endpoint, {});
    const waiting = await start();
    assert.equal(waiting.status, 200, JSON.stringify(waiting.body));
    assert.equal(waiting.body.login?.state, "waiting");
    assert.equal(waiting.body.login?.url, "https://auth.openai.com/codex/device");
    assert.equal(waiting.body.login?.userCode, "ABCD-EFGH");
    assert.equal((await start()).status, 409);
    const cancelled = await api<LoginResponse>(node, session, "DELETE", endpoint);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.login?.state, "cancelled");
    assert.equal(cancelled.body.login?.userCode, undefined);
    assert.equal((await start()).body.login?.state, "waiting");
    await writeFile(path.join(codexHome, "approve"), "yes");
    let completed;
    for (let attempt = 0; attempt < 30; attempt++) {
      completed = await api<LoginResponse>(node, session, "GET", endpoint);
      if (completed.body.login?.state !== "waiting") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(completed?.body.login?.state, "complete");
    assert.equal(completed?.body.login?.userCode, undefined);
    assert.doesNotMatch(JSON.stringify(completed?.body), /private@example/);
    assert.equal((await harnessStatuses()).find(({ id }) => id === "codex")?.ready, true);
  } finally {
    await api(node, session, "DELETE", endpoint);
    await api(node, session, "PUT", "/settings", { runtimes: current.runtimes });
    await rm(managedRoot, { recursive: true, force: true });
  }
});

test("the harness list says which agents' conversations can be forked", { timeout: 60_000 }, async () => {
  const statuses = await harnessStatuses();
  assert.deepEqual(statuses.map(({ id, forks }) => ({ id, forks })), [
    { id: "pi", forks: true }, { id: "claude", forks: true }, { id: "kiro", forks: true },
    { id: "antigravity", forks: false }, { id: "codex", forks: true },
  ]);
});

test("a signed-out harness is reported unavailable with the reason", { timeout: 60_000 }, async () => {
  const node = environment.nodes[0];
  const session = await signIn(environment, node);
  const current = (await api<{ runtimes: Record<string, RuntimeSettings> }>(node, session, "GET", "/settings")).body;
  const put = await api(node, session, "PUT", "/settings", {
    runtimes: {
      ...current.runtimes,
      claude: { ...current.runtimes.claude, executable: await signedOutCli("claude") },
      kiro: { ...current.runtimes.kiro, executable: await signedOutCli("kiro-cli") },
    },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));

  const statuses = Object.fromEntries((await harnessStatuses()).map((status) => [status.id, status]));
  assert.equal(statuses.pi.ready, true);
  assert.equal(statuses.claude.ready, false);
  assert.match(statuses.claude.unavailableReason ?? "", /Claude is not signed in/);
  assert.equal(statuses.kiro.ready, false);
  assert.match(statuses.kiro.unavailableReason ?? "", /Kiro is not signed in/);
});

test("a harness that cannot load is listed as not ready, and the others still answer", { timeout: 180_000 }, async t => {
  const registry = createServer((_request, response) => {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Package not found" }));
  });
  await new Promise<void>(resolve => registry.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => registry.close(() => resolve())));
  const address = registry.address();
  assert.ok(address && typeof address !== "string");
  const seeded = await seedDevEnvironment(path.join(root, "broken-package"), 1);
  const node = seeded.nodes[0];
  const resources = path.join(seeded.home, "JointBob/.agent-resources/pi");
  await mkdir(resources, { recursive: true });
  await writeFile(path.join(resources, "packages.json"), '{"packages":["npm:joint-bob-test-no-such-package"]}');
  const broken = await startDevNode(seeded, node, { npm_config_registry: `http://127.0.0.1:${address.port}` });
  try {
    const session = await signIn(seeded, node);
    const response = await api<{ harnesses: HarnessStatus[] }>(node, session, "GET", "/harnesses");
    assert.equal(response.status, 200, "one harness failing to load must not fail the list");
    const pi = response.body.harnesses.find(({ id }) => id === "pi");
    assert.equal(pi?.ready, false);
    assert.match(pi?.unavailableReason ?? "", /joint-bob-test-no-such-package/);
    assert.ok(response.body.harnesses.some(({ id }) => id === "claude"), "the other harnesses are still listed");
  } finally { await stopDevNode(broken); }
});
