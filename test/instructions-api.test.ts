import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("read and save project instructions on a paired execution node", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-remote-instructions-"));
  const servers: Awaited<ReturnType<typeof startDevNode>>[] = [];
  t.after(async () => {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  });
  const environment = await seedDevEnvironment(root, 2);
  const [remote, local] = environment.nodes;
  for (const node of environment.nodes) servers.push(await startDevNode(environment, node));
  await pairTwinNodes(environment);
  const session = await signIn(environment, local);
  const project = remote.projects[0];
  const file = path.join(project.path, "AGENTS.md");
  await writeFile(file, "REMOTE RULES");
  const url = `/projects/${project.id}/instructions/content?nodeId=${remote.nodeId}`;
  const read = await api<{ content: string; version: string }>(local, session, "GET", url);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.content, "REMOTE RULES");
  const saved = await api(local, session, "PUT", url, { content: "UPDATED REMOTE RULES", version: read.body.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await readFile(file, "utf8"), "UPDATED REMOTE RULES");

  // A restarting execution node asks to be retried; the page retries only when Retry-After reaches it.
  await stopDevNode(servers[0]);
  const starting = createServer((_request, response) => {
    response.writeHead(503, { "Content-Type": "application/json", "Retry-After": "5" }).end(JSON.stringify({ error: "This node is starting" }));
  });
  t.after(() => new Promise<void>((resolve) => starting.close(() => resolve())));
  await new Promise<void>((resolve) => starting.listen(remote.port, "127.0.0.1", resolve));
  const response = await fetch(`${local.url}/api${url}`, { headers: { Cookie: session.cookie } });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "5");

  // An execution node that is gone entirely is a 503 the person can act on, not a 500 "fetch failed".
  await new Promise<void>((resolve) => starting.close(() => resolve()));
  const away = await api<{ error: string }>(local, session, "GET", url);
  assert.equal(away.status, 503, JSON.stringify(away.body));
  assert.equal(away.body.error, "The conversation's machine did not answer; try again when it is back");
});

function cookie(response: Response): string {
  const value = response.headers.get("set-cookie");
  if (!value) throw new Error("Expected session cookie");
  return value.split(";", 1)[0];
}

test("the global and project AGENTS.md are read, created and saved without overwriting a newer edit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-instructions-"));
  const previous = { dataDir: process.env.PI_WEB_DATA_DIR, username: process.env.MASTER_BOB_ADMIN_USERNAME, password: process.env.MASTER_BOB_INITIAL_PASSWORD };
  process.env.PI_WEB_DATA_DIR = root;
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
  let appServer: import("node:http").Server | undefined;
  try {
    ({ server: appServer } = await import(new URL(`../src/server.ts?instructions=${Date.now()}`, import.meta.url).href));
    const { agentResourcePaths } = await import("../src/agent-resources.ts");
    const { globalInstructionsPath } = await import("../src/agent-instructions.ts");
    const { applyGlobalInstructionsEvent } = await import("../src/global-instructions.ts");
    const { settingsDatabase } = await import("../src/settings-store.ts");
    await new Promise<void>((resolve) => appServer?.listen(0, "127.0.0.1", resolve));
    const address = appServer.address();
    if (!address || typeof address === "string") throw new Error("App server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${baseUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "initial-password" }) });
    const auth = await login.json() as { csrfToken: string };
    const headers = { "Content-Type": "application/json", Cookie: cookie(login), "X-CSRF-Token": auth.csrfToken };
    await fetch(`${baseUrl}/api/auth/change-password`, { method: "POST", headers, body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }) });
    const get = async (url: string) => { const response = await fetch(url, { headers }); return { status: response.status, body: await response.json() as { path: string; content: string; version: string; exists?: boolean } }; };
    const put = async (url: string, content: string, version: string) => { const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ content, version }) }); return { status: response.status, body: await response.json() as { path?: string; version?: string; error?: string } }; };

    // Every project's AGENTS.md.
    const globalUrl = `${baseUrl}/api/instructions/global/content`;
    const empty = await get(globalUrl);
    assert.deepEqual(empty.body, { path: "AGENTS.md", content: "", version: "absent" });
    const created = await put(globalUrl, "GLOBAL ONE", "absent");
    assert.equal(created.status, 200);
    const file = globalInstructionsPath(agentResourcePaths());
    assert.equal(await readFile(file, "utf8"), "GLOBAL ONE");
    assert.equal((await put(globalUrl, "LOST", "absent")).status, 409, "an editor opened before the file existed cannot overwrite it");
    const saved = await put(globalUrl, "GLOBAL TWO", created.body.version!);
    assert.equal(saved.status, 200);
    const outbox = settingsDatabase().prepare("SELECT payload FROM replication_outbox WHERE entity_type = 'instructions.global' ORDER BY created_at").all() as Array<{ payload: string }>;
    assert.deepEqual(outbox.map((row) => JSON.parse(row.payload).content), ["GLOBAL ONE", "GLOBAL TWO"], "each save goes to this person's other machines");

    // The same file edited on another machine: the newest edit wins wherever it arrives first.
    const latest = JSON.parse(outbox[1].payload) as { updatedAt: string };
    const remote = (content: string, updatedAt: string) => ({ id: `remote-${content}`, originNodeId: "other-node", entityType: "instructions.global", entityKey: "AGENTS.md", operation: "upsert", createdAt: updatedAt, payload: { content, updatedAt, originNodeId: "other-node" } });
    applyGlobalInstructionsEvent(settingsDatabase(), remote("OLDER", new Date(Date.parse(latest.updatedAt) - 60_000).toISOString()));
    assert.equal(await readFile(file, "utf8"), "GLOBAL TWO");
    applyGlobalInstructionsEvent(settingsDatabase(), remote("NEWER", new Date(Date.parse(latest.updatedAt) + 60_000).toISOString()));
    assert.equal(await readFile(file, "utf8"), "NEWER");
    assert.throws(() => applyGlobalInstructionsEvent(settingsDatabase(), { ...remote("BAD", latest.updatedAt), entityKey: "other.md" }), /Malformed/);

    // The project's own, in the folder the agent runs in.
    const projectPath = path.join(root, "project");
    await mkdir(projectPath, { recursive: true });
    const project = (await (await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "Instructions", path: projectPath }) })).json() as { project: { id: string } }).project;
    const projectUrl = `${baseUrl}/api/projects/${project.id}/instructions/content`;
    await writeFile(path.join(projectPath, "CLAUDE.md"), "ONLY CLAUDE");
    const fallback = await get(projectUrl);
    assert.deepEqual([fallback.body.path, fallback.body.content, fallback.body.exists], ["CLAUDE.md", "ONLY CLAUDE", true]);
    assert.equal((await put(projectUrl, "EDITED CLAUDE", fallback.body.version)).body.path, "CLAUDE.md");
    assert.equal(await readFile(path.join(projectPath, "CLAUDE.md"), "utf8"), "EDITED CLAUDE");
    await rm(path.join(projectPath, "CLAUDE.md"));

    const absent = await get(projectUrl);
    assert.deepEqual([absent.body.path, absent.body.version, absent.body.exists], ["AGENTS.md", "absent", false]);
    const made = await put(projectUrl, "PROJECT RULES", "absent");
    assert.deepEqual([made.status, made.body.path], [200, "AGENTS.md"]);
    assert.equal(await readFile(path.join(projectPath, "AGENTS.md"), "utf8"), "PROJECT RULES");
    await mkdir(path.join(projectPath, ".claude", "rules"), { recursive: true });
    await writeFile(path.join(projectPath, ".claude", "rules", "api.md"), "API RULES");
    const withRules = await fetch(projectUrl, { headers });
    assert.deepEqual((await withRules.json() as { others: string[] }).others, [".claude/rules/api.md"], "the page names the project's other instruction files");
    await rm(path.join(projectPath, ".claude"), { recursive: true });
    assert.equal((await put(projectUrl, "STALE", absent.body.version)).status, 409);
    assert.equal((await get(`${projectUrl}?worktreeId=missing`)).status, 404);

    const outside = path.join(root, "outside.md");
    await writeFile(outside, "OUTSIDE");
    await rm(path.join(projectPath, "AGENTS.md"));
    await symlink(outside, path.join(projectPath, "AGENTS.md"));
    const linked = await get(projectUrl);
    assert.equal((await put(projectUrl, "ESCAPED", linked.body.version)).status, 403);
    assert.equal(await readFile(outside, "utf8"), "OUTSIDE");
  } finally {
    await new Promise<void>((resolve) => appServer?.close(() => resolve()) ?? resolve());
    for (const [key, value] of [["PI_WEB_DATA_DIR", previous.dataDir], ["MASTER_BOB_ADMIN_USERNAME", previous.username], ["MASTER_BOB_INITIAL_PASSWORD", previous.password]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
