import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Express } from "express";
import type { AuthSession } from "../src/auth.js";
import { masterSettingsSchema, saveMasterSettings } from "../src/bob-master/core.js";
import { assertBobModelAllowed, BobModelError, bobModelSettingsSchema, isStaleModelMessage, resolveBobModels, targetFromClusterAssignment } from "../src/control-center/bob-models.js";
import { extractBobStartRequest } from "../src/control-center/bob-conversation-links.js";
import type { HarnessSession } from "../src/harnesses/runtime.js";
import { runOrderedPool } from "../src/server/ordered-pool.js";
import { appendBobMessage, clearBobMessages, countBobMessages, dismissPendingBobNotifications, ensureBobSchema, listBobMessages, onBobAccountChanged, readBobModelSettings, writeBobModelSettings, writeBobSettings } from "../src/control-center/bob-store.js";

function sessionFor(role: "admin" | "member", accountId: string): AuthSession {
  return {
    token: "t",
    userId: accountId,
    accountId,
    username: accountId,
    role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

test("node-local Bob model settings persist independently and do not trigger cluster bob sync", () => {
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);
  const changed: string[] = [];
  const off = onBobAccountChanged((id) => changed.push(id));
  try {
    writeBobModelSettings(db, "acc-1", {
      assistantModel: { provider: "ollama", model: "qwen2.5:14b" },
      memoryModel: "off",
    });
    assert.deepEqual(changed, []);
    assert.deepEqual(readBobModelSettings(db, "acc-1"), {
      assistantModel: { provider: "ollama", model: "qwen2.5:14b" },
      memoryModel: "off",
    });
    writeBobSettings(db, "acc-1", { monitoring: false });
    assert.deepEqual(changed, ["acc-1"]);
  } finally {
    off();
    db.close();
  }
});

test("admin inherits Bob Master decision and planner models when Bob local models are unset, non-admin does not", () => {
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);
  try {
    saveMasterSettings(masterSettingsSchema.parse({
      decision: { provider: "jev", model: "jev-latest" },
      planner: { provider: "google-realtime", model: "gemini-4-live", secretAccountId: "sec-google" },
    }));
    const adminEffective = resolveBobModels(db, sessionFor("admin", "admin-1"));
    assert.equal(adminEffective.decisionSource, "bob-master");
    assert.equal(adminEffective.decisionModel?.provider, "jev");
    assert.equal(adminEffective.uiSource, "bob-master");
    assert.equal(adminEffective.uiModel?.provider, "google-realtime");
    assert.equal(adminEffective.uiModel?.model, "gemini-4-live");

    const memberEffective = resolveBobModels(db, sessionFor("member", "member-1"));
    assert.equal(memberEffective.decisionSource, "default");
    assert.equal(memberEffective.decisionModel, null);
    assert.equal(memberEffective.uiSource, "bob-auto");
    assert.deepEqual(memberEffective.uiModel, { provider: "bob-auto" });
    assert.equal(memberEffective.assistantSource, "bob-auto");
    assert.deepEqual(memberEffective.assistantModel, { provider: "bob-auto" });
  } finally {
    saveMasterSettings(masterSettingsSchema.parse({}));
    db.close();
  }
});

test("non-admin accounts are blocked from host-level providers and system Jev keys", () => {
  const member = sessionFor("member", "member-1");
  const admin = sessionFor("admin", "admin-1");

  assert.throws(
    () => assertBobModelAllowed(member, "assistant", { provider: "ollama", model: "llama3" }),
    (error: unknown) => error instanceof BobModelError && error.status === 403,
  );
  assert.throws(
    () => assertBobModelAllowed(member, "ui", { provider: "bedrock", model: "claude", region: "us-east-1" }),
    (error: unknown) => error instanceof BobModelError && error.status === 403,
  );
  assert.throws(
    () => assertBobModelAllowed(member, "decision", { provider: "jev" }),
    (error: unknown) => error instanceof BobModelError && error.status === 403,
  );
  // Personal Jev secret account is allowed for non-admin
  assert.doesNotThrow(() => assertBobModelAllowed(member, "decision", { provider: "jev", secretAccountId: "my-jev" }));
  // Realtime cannot be assigned to decision role
  assert.throws(
    () => assertBobModelAllowed(admin, "decision", { provider: "google-realtime", model: "gemini-4-live", secretAccountId: "sec-1" }),
    (error: unknown) => error instanceof BobModelError && error.status === 400,
  );
  // Decision-only provider cannot be assigned to ui or assistant role
  assert.throws(
    () => assertBobModelAllowed(admin, "ui", { provider: "jev" }),
    (error: unknown) => error instanceof BobModelError && error.status === 400,
  );
  // Admin can use host providers
  assert.doesNotThrow(() => assertBobModelAllowed(admin, "assistant", { provider: "ollama", model: "qwen2.5:14b" }));
});

test("bobModelSettingsSchema validates all provider shapes and detects stale model errors", () => {
  const parsed = bobModelSettingsSchema.parse({
    decisionModel: { provider: "jev", secretAccountId: "sec-jev" },
    uiModel: { provider: "google-realtime", model: "gemini-4-live", secretAccountId: "sec-g" },
    assistantModel: { provider: "openai-realtime", model: "gpt-realtime-2.1", secretAccountId: "sec-o" },
    memoryModel: "assistant",
  });
  assert.equal(parsed.uiModel?.model, "gemini-4-live");
  assert.equal(isStaleModelMessage("Model not found: openai-codex/gpt-6-astra"), true);
  assert.equal(isStaleModelMessage("No signed-in models for this profile."), true);
  assert.equal(isStaleModelMessage("Network timeout"), false);
});

// fix: Bob ran Pi on a model the Personal pool could not serve, and the chat showed a 502 instead of the way to Bob's settings (Mac, 2026-12-24).
test("a pool that cannot run Bob's model is a stale model, whatever stopped its last member", async () => {
  const session = { messages: [], settings: () => ({}), subscribe: () => () => {} } as unknown as HarnessSession;
  const failure = async (provider: "pi" | "codex", offered: string[]) => {
    const pool = { id: "personal", name: "Personal", candidates: [{ provider, profileId: provider, label: provider, poolId: "personal" }], preferredModels: [], harnessId: "pi" as const, fallbackModels: {}, sameProviderOnly: false };
    try {
      await runOrderedPool(session, pool, { provider: "openai-codex", modelId: "gpt-6-astra", reasoning: "medium" }, { text: "hello" }, {
        continuation: "continue", announce: () => {}, piModels: async () => undefined,
        catalog: async () => offered.map((id) => ({ provider: provider === "pi" ? "zai" : provider, id, thinkingLevels: ["medium"] })),
      });
    } catch (error) { return (error as Error).message; }
    throw new Error("The pool ran a model it does not have");
  };
  const messages = [await failure("pi", []), await failure("pi", ["glm-5.4"]), await failure("codex", ["gpt-6.3-astra"])];
  assert.deepEqual(messages, ["No signed-in models for this profile", "Model unavailable in this profile", "No eligible pool model"]);
  for (const message of messages) assert.equal(isStaleModelMessage(message), true, message);
});

test("targetFromClusterAssignment uses null poolId for mandatory cluster pools and picks remote-compatible models", () => {
  const assignment = {
    clusterId: "11111111-1111-4111-8111-111111111111",
    poolOwnerNodeId: "22222222-2222-4222-8222-222222222222",
    poolId: "33333333-3333-4333-8333-333333333333",
    manifest: {
      poolId: "33333333-3333-4333-8333-333333333333",
      name: "Cluster Claude Pool",
      preferredModels: [
        { provider: "codex" as const, modelId: "gpt-6" },
        { provider: "claude" as const, modelId: "claude-opus-5-5" },
      ],
      fallbackModels: {},
      members: [
        { profileId: "44444444-4444-4444-8444-444444444444", provider: "codex" as const, label: "Codex", position: 0 },
        { profileId: "55555555-5555-4555-8555-555555555555", provider: "claude" as const, label: "Claude", position: 1 },
      ],
    },
    managerEpoch: 1,
    revision: 1,
    updatedAt: new Date().toISOString(),
    deleted: false,
    originNodeId: "22222222-2222-4222-8222-222222222222",
  };
  const remoteTarget = targetFromClusterAssignment("proj-contigos", assignment, false);
  assert.equal(remoteTarget.poolId, null);
  assert.equal(remoteTarget.projectId, "proj-contigos");
  assert.equal(remoteTarget.harnessId, "claude");
  assert.equal(remoteTarget.modelId, "claude-opus-5-5");

  const localTarget = targetFromClusterAssignment("proj-contigos", assignment, true);
  assert.equal(localTarget.poolId, null);
  assert.equal(localTarget.harnessId, "codex");
  assert.equal(localTarget.modelId, "gpt-6");
});

test("clearBobMessages clears only the targeted project or non-background chat messages", () => {
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);
  try {
    appendBobMessage(db, "acc-1", { role: "user", text: "In project A", projectId: "proj-a", projectName: "Project A", importance: "fyi" });
    appendBobMessage(db, "acc-1", { role: "bob", text: "Reply A", projectId: "proj-a", projectName: "Project A", importance: "report" });
    appendBobMessage(db, "acc-1", { role: "user", text: "In project B", projectId: "proj-b", projectName: "Project B", importance: "fyi" });
    appendBobMessage(db, "acc-1", { role: "bob", text: "Guardian alert", projectId: null, projectName: null, importance: "needs-ok", via: "Guardian · rule" });

    assert.equal(clearBobMessages(db, "acc-1", "proj-a"), 2);
    assert.equal(listBobMessages(db, "acc-1", { project: "proj-a" }).length, 0);
    assert.equal(listBobMessages(db, "acc-1", { project: "proj-b" }).length, 1);

    // Clearing without a project removes chat messages across projects while keeping Guardian/Review check updates.
    assert.equal(clearBobMessages(db, "acc-1", null), 1);
    const remaining = listBobMessages(db, "acc-1");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.via, "Guardian · rule");
  } finally {
    db.close();
  }
});

test("dismissPendingBobNotifications resolves pending notifications while protecting active Guardian approvals", () => {
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);
  try {
    appendBobMessage(db, "acc-1", {
      role: "bob", text: "Auto respond ended", projectId: "proj-a", projectName: "Project A", importance: "needs-you",
      actions: [{ id: "open", label: "Open" }], via: "Auto respond ended",
    });
    appendBobMessage(db, "acc-1", {
      role: "bob", text: "Review check", projectId: "proj-b", projectName: "Project B", importance: "urgent",
      actions: [{ id: "review.push", label: "Push it on" }], via: "Review check",
    });
    appendBobMessage(db, "acc-1", {
      role: "bob", text: "Guardian step", projectId: "proj-a", projectName: "Project A", importance: "needs-ok",
      actions: [{ id: "guardian.allow", label: "Allow" }], via: "Guardian",
    });
    assert.equal(countBobMessages(db, "acc-1", "important"), 3);
    assert.equal(dismissPendingBobNotifications(db, "acc-1", null), 2);
    assert.equal(countBobMessages(db, "acc-1", "important"), 1);
    const cleared = listBobMessages(db, "acc-1", { cleared: true });
    assert.equal(cleared.length, 2);
  } finally {
    db.close();
  }
});

test("extractBobStartRequest parses accessible project start requests and strips tags cleanly", () => {
  const projects = [
    { id: "IOfATtRL0L", name: "Joint Bob" },
    { id: "Mt8wA3IX3Q", name: "Contigos" },
  ];
  const explicit = extractBobStartRequest(
    "Found the cause at src/browser-runtime.ts:893.\n\n[[start-conversation:IOfATtRL0L]]Remove the origin check in completeLogin and update tests.[[/start-conversation]]",
    projects,
    projects[1],
  );
  assert.equal(explicit.text, "Found the cause at src/browser-runtime.ts:893.");
  assert.deepEqual(explicit.startRequest, {
    projectId: "IOfATtRL0L",
    projectName: "Joint Bob",
    brief: "Remove the origin check in completeLogin and update tests.",
  });

  const byDefault = extractBobStartRequest(
    "On it.\n[[start-conversation]]Fix the build.[[/start-conversation]]",
    projects,
    projects[0],
  );
  assert.equal(byDefault.startRequest?.projectId, "IOfATtRL0L");
  assert.equal(byDefault.text, "On it.");

  const byName = extractBobStartRequest(
    "Starting.\n[[start-conversation:Contigos]]Check AWS costs.[[/start-conversation]]",
    projects,
  );
  assert.equal(byName.startRequest?.projectId, "Mt8wA3IX3Q");

  const unknown = extractBobStartRequest(
    "Hmm.\n[[start-conversation:secret-project]]Do something.[[/start-conversation]]",
    projects,
    projects[0],
  );
  assert.equal(unknown.startRequest, null);
  assert.equal(unknown.text, "Hmm.");
});

async function listen(app: Express) {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("Bob model-settings, sources, flows, and test-model HTTP routes work end-to-end", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-models-api-"));
  const previous = { dataDir: process.env.PI_WEB_DATA_DIR, user: process.env.MASTER_BOB_ADMIN_USERNAME, password: process.env.MASTER_BOB_INITIAL_PASSWORD };
  let node: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    process.env.PI_WEB_DATA_DIR = root;
    process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
    process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
    const app = await import(`../src/app.js?bob-models=${Date.now()}-${Math.random()}`);
    node = await listen(app.createApp());
    const login = await fetch(`${node.baseUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "initial-password" }) });
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0];
    const { csrfToken } = await login.json() as { csrfToken: string };
    await fetch(`${node.baseUrl}/api/auth/change-password`, { method: "POST", headers: { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: "initial-password", newPassword: "a-new-long-password-123" }) });
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };

    const sources = await fetch(`${node.baseUrl}/api/control-center/bob/sources`, { headers: { Cookie: cookie } });
    assert.equal(sources.status, 200);
    const sourcesBody = await sources.json() as { isAdmin: boolean; pools: unknown[]; googleRealtimeModels: string[]; openaiRealtimeModels: string[] };
    assert.equal(sourcesBody.isAdmin, true);
    assert.ok(Array.isArray(sourcesBody.pools));
    assert.ok(sourcesBody.googleRealtimeModels.includes("gemini-4-live"));
    assert.ok(sourcesBody.openaiRealtimeModels.includes("gpt-realtime-2.1"));

    const saved = await fetch(`${node.baseUrl}/api/control-center/bob/model-settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ decisionModel: { provider: "local" }, memoryModel: "off" }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { models: { decisionModel?: { provider: string }; memoryModel?: string } };
    assert.equal(savedBody.models.decisionModel?.provider, "local");
    assert.equal(savedBody.models.memoryModel, "off");

    const probed = await fetch(`${node.baseUrl}/api/control-center/bob/test-model`, {
      method: "POST",
      headers,
      body: JSON.stringify({ role: "decision" }),
    });
    assert.equal(probed.status, 200);
    assert.match(((await probed.json()) as { message: string }).message, /built-in matching/i);

    const flows = await fetch(`${node.baseUrl}/api/control-center/bob/flows`, { headers: { Cookie: cookie } });
    assert.equal(flows.status, 200);
    const flowsBody = await flows.json() as { flows: Array<{ id: string; source: string }> };
    assert.ok(flowsBody.flows.some((flow) => flow.id === "ui.control-center" && flow.source === "built-in"));

    const cleared = await fetch(`${node.baseUrl}/api/control-center/bob/clear`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: null }),
    });
    assert.equal(cleared.status, 200);
    assert.equal(typeof ((await cleared.json()) as { cleared: number }).cleared, "number");

    const dismissed = await fetch(`${node.baseUrl}/api/control-center/bob/dismiss-pending`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: null }),
    });
    assert.equal(dismissed.status, 200);
    const dismissedBody = await dismissed.json() as { dismissed: number; waiting: number };
    assert.equal(typeof dismissedBody.dismissed, "number");
    assert.equal(dismissedBody.waiting, 0);
  } finally {
    await node?.close();
    process.env.PI_WEB_DATA_DIR = previous.dataDir;
    process.env.MASTER_BOB_ADMIN_USERNAME = previous.user;
    process.env.MASTER_BOB_INITIAL_PASSWORD = previous.password;
    await rm(root, { recursive: true, force: true });
  }
});
