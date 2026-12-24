import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/** The API routes that answer without a session, by design: health, sign-in, joining and signed machine calls. */
const OPEN_ROUTES = new Set([
  "/api/cluster/v2/membership/redeem", "/api/cluster/v2/manager-transfer/certificate", "/api/cluster/v2/twins/confirm", "/api/cluster/v2/user-replication",
  "/api/health", "/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/auth/login/mfa", "/api/auth/login/mfa/setup", "/api/auth/login/mfa/confirm",
]);

// fix: maintenance.ts imported a helper from routes/project-files.ts, so project files were served
// without signing in and other machines' file requests got "Not found" (2026-12-19 to 2026-12-24).
test("no API route is registered before the sign-in check", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-route-order-"));
  process.env.PI_WEB_DATA_DIR = root;
  process.env.JOINT_BOB_WORKTREE_ROOT = path.join(root, "worktrees");
  try {
    await import("../src/server.js");
    const { app } = await import("../src/server/state.js");
    const { requireHttpAuth } = await import("../src/server/http-auth.js");
    const stack = (app as unknown as { _router: { stack: Array<{ handle: unknown; route?: { path: string } }> } })._router.stack;
    const check = stack.findIndex((layer) => layer.handle === requireHttpAuth);
    assert.ok(check > 0, "the sign-in check is installed");
    const early = stack.slice(0, check).flatMap((layer) => layer.route ? [String(layer.route.path)] : []);
    assert.deepEqual(early.filter((route) => route.startsWith("/api") && !OPEN_ROUTES.has(route)), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
