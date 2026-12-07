import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("creating a worktree while GitHub refuses an attached App's token is a 400 naming the reason, not a server error", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-worktree-app-token-"));
  const names = ["PI_WEB_DATA_DIR", "MASTER_BOB_ADMIN_USERNAME", "MASTER_BOB_INITIAL_PASSWORD", "NODE_USE_ENV_PROXY", "HTTPS_PROXY"] as const;
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const errors: unknown[][] = [];
  const consoleError = console.error;
  process.env.PI_WEB_DATA_DIR = root;
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
  const { createApp } = await import("../src/app.js");
  const server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "initial-password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0];
    const { csrfToken } = await login.json() as { csrfToken: string };
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    assert.equal((await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST", headers, body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }),
    })).status, 204);

    const project = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "app project", type: "personal" }) });
    assert.equal(project.status, 201);
    const projectId = (await project.json() as { project: { id: string } }).project.id;
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const app = await fetch(`${baseUrl}/api/secrets/accounts`, {
      method: "POST", headers,
      body: JSON.stringify({ label: "Contigos APP", provider: "github", projectId, variables: [
        { name: "GITHUB_APP_ID", kind: "value", value: "123" },
        { name: "GITHUB_APP_INSTALLATION_ID", kind: "value", value: "456" },
        { name: "GITHUB_APP_PRIVATE_KEY", kind: "file", value: privateKey },
      ] }),
    });
    assert.equal(app.status, 201);

    // The token script inherits these, so its request to GitHub goes to a closed local port and fails offline.
    process.env.NODE_USE_ENV_PROXY = "1";
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    console.error = (...args: unknown[]) => { errors.push(args); };
    const created = await fetch(`${baseUrl}/api/projects/${projectId}/worktrees`, { method: "POST", headers, body: JSON.stringify({ name: "fix" }) });
    assert.equal(created.status, 400);
    assert.deepEqual(await created.json(), { error: "Could not obtain GitHub App installation token for Contigos APP: fetch failed (ECONNREFUSED)" });
    assert.deepEqual(errors.filter((args) => String(args[0]).startsWith("Unhandled")), []);
  } finally {
    console.error = consoleError;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    for (const name of names) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
    await rm(root, { recursive: true, force: true });
  }
});
