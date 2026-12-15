import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { getClusterNode } from "../src/cluster.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { ensureConversationRecord, getConversationRecord, setConversationWorktree } from "../src/conversation-records.js";
import { DatabaseSync } from "node:sqlite";
import { resolveDataDirectory } from "../src/data-directory.js";
import { closeBackgroundTaskReaders } from "../src/background-tasks.js";
import { withAutomationWorktree } from "../src/server/automation-worktree.js";
import { removeEndedAutomationWorktrees } from "../src/server/worktree-cleanup.js";
import { cronStore } from "../src/cron.js";
import { deleteProjectWorktree, listProjectWorktrees, markWorktreeConversation } from "../src/project-worktrees.js";
import { dispatchCronTasks } from "../src/server/cron.js";
import { queueConversationPrompt } from "../src/server/conversation-prompt.js";
import { flags, server, webSocketServer } from "../src/server/state.js";
import { acceptWebhookCall, webhookDeliveryPending } from "../src/server/webhooks.js";
import { addProject } from "../src/store.js";
import { createWebhook, webhookInputSchema } from "../src/webhooks.js";
import { automationRunOf, createAutomationExecution } from "../src/automation-executions.js";

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail("automation did not reach the expected state");
}

test("a completed automation never deletes a worktree still used by a background task", async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-automation-background-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const project = await addProject("Background automation", path.join(root, "project"), { writeInstructions: false });
  const local = await getClusterNode();
  const sessionId = randomUUID();
  const supervisor = new DatabaseSync(path.join(resolveDataDirectory(), "supervisor.db"));
  supervisor.exec("CREATE TABLE IF NOT EXISTS supervisor_tasks(id TEXT PRIMARY KEY, identity TEXT NOT NULL, status TEXT NOT NULL)");
  try {
    await assert.rejects(withAutomationWorktree({ projectId: project.id, name: "Background", runInWorktree: true, cleanupAfterRun: true }, randomUUID(), async worktree => {
      await ensureConversationRecord(project.id, "pi", sessionId, local.id);
      await markWorktreeConversation(project.id, worktree!.id, "pi", sessionId);
      await setConversationWorktree(project.id, "pi", sessionId, worktree!, local.id);
      supervisor.prepare("INSERT INTO supervisor_tasks(id,identity,status) VALUES(?,?,'running')").run(sessionId, JSON.stringify([project.id, sessionId]));
    }), /Cleanup failed:.*still has active work; it was retained/);
    assert.equal((await listProjectWorktrees(project.id)).length, 1);
  } finally {
    supervisor.prepare("DELETE FROM supervisor_tasks WHERE id=?").run(sessionId);
    closeBackgroundTaskReaders();
    supervisor.close();
    for (const tree of await listProjectWorktrees(project.id)) await deleteProjectWorktree(project.id, tree.id);
  }
});

test("the sweep finishes removing a worktree its run kept, once the run has ended and its work stopped", async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-automation-ended-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const project = await addProject("Ended automation", path.join(root, "project"), { writeInstructions: false });
  const local = await getClusterNode();
  const db = await clusterV2Database();
  const execution = (requestId: string, status: "running" | "failed") => createAutomationExecution(db, {
    id: randomUUID(), sourceKind: "scheduled", sourceId: "nightly", sourceName: "Nightly", workspaceId: null, projectId: project.id, ownerNodeId: local.id,
    engine: "pi", requestId, sessionId: null, tags: [], status, error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null,
  });
  const sessionId = randomUUID();
  const ended = randomUUID();
  const running = randomUUID();
  const supervisor = new DatabaseSync(path.join(resolveDataDirectory(), "supervisor.db"));
  supervisor.exec("CREATE TABLE IF NOT EXISTS supervisor_tasks(id TEXT PRIMARY KEY, identity TEXT NOT NULL, status TEXT NOT NULL)");
  try {
    // The run ends while a background task still works in its worktree, so the run keeps it.
    await assert.rejects(withAutomationWorktree({ projectId: project.id, name: "Nightly", runInWorktree: true, cleanupAfterRun: true }, ended, async worktree => {
      await ensureConversationRecord(project.id, "pi", sessionId, local.id);
      await markWorktreeConversation(project.id, worktree!.id, "pi", sessionId);
      await setConversationWorktree(project.id, "pi", sessionId, worktree!, local.id);
      supervisor.prepare("INSERT INTO supervisor_tasks(id,identity,status) VALUES(?,?,'running')").run(sessionId, JSON.stringify([project.id, sessionId]));
    }), /still has active work; it was retained/);
    execution(ended, "failed");
    // Another run is still going: its worktree is never touched.
    await withAutomationWorktree({ projectId: project.id, name: "Nightly", runInWorktree: true }, running, async () => {
      execution(running, "running");
      assert.deepEqual(await removeEndedAutomationWorktrees(project), [], "nothing goes while the kept run's task still works");
      supervisor.prepare("DELETE FROM supervisor_tasks WHERE id=?").run(sessionId);
      closeBackgroundTaskReaders();
      const removed = await removeEndedAutomationWorktrees(project);
      assert.equal(removed.length, 1);
      const left = await listProjectWorktrees(project.id);
      assert.deepEqual(left.map(tree => tree.name), [`Nightly ${running}`]);
      await access(path.join(path.dirname(left[0].path), ".retired", `${removed[0]}.json`));
    });
  } finally {
    supervisor.prepare("DELETE FROM supervisor_tasks WHERE id=?").run(sessionId);
    closeBackgroundTaskReaders();
    supervisor.close();
    for (const tree of await listProjectWorktrees(project.id)) await deleteProjectWorktree(project.id, tree.id);
  }
});

test("a timed-out automation waits for chat setup before deleting its worktree", { timeout: 15_000 }, async context => {
  await import("../src/server/chat-socket.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-automation-timeout-"));
  const project = await addProject("Slow automation", path.join(root, "project"), { writeInstructions: false });
  const sessionId = randomUUID();
  await ensureConversationRecord(project.id, "pi", sessionId, (await getClusterNode()).id);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const enteringMarker = Promise.withResolvers<void>();
  const continueMarker = Promise.withResolvers<void>();
  const realAccess = fs.access;
  context.mock.method(fs, "access", async (file, mode) => {
    if (String(file).endsWith(`pi--${sessionId}.json`)) {
      enteringMarker.resolve();
      await continueMarker.promise;
    }
    return realAccess(file, mode);
  });
  const realTimeout = setTimeout;
  let expireStartup: (() => void) | undefined;
  context.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay === 120_000) expireStartup ??= () => callback(...args);
    return realTimeout(callback, delay, ...args);
  });
  const connection = once(webSocketServer, "connection");
  let folder: string;
  let promptSettled = false;
  const done = assert.rejects(withAutomationWorktree({ projectId: project.id, name: "Slow automation", runInWorktree: true }, randomUUID(), worktree => {
    folder = worktree!.path;
    return queueConversationPrompt({ projectId: project.id, engine: "pi", sessionId, worktreeId: worktree!.id,
      message: "Do not start", requestId: randomUUID(), label: "Webhook", until: "completed" }).finally(() => { promptSettled = true; });
  }), /Webhook conversation did not become ready within 120 seconds/);
  try {
    const [socket] = await Promise.race([connection, done.then(() => assert.fail("automation failed before connecting"))]);
    await Promise.race([enteringMarker.promise, done.then(() => assert.fail("automation failed before writing its marker"))]);
    const closed = once(socket, "close");
    assert.ok(expireStartup);
    expireStartup();
    await closed;
    assert.equal(promptSettled, false, "the caller must not start cleanup while the socket can still write");
    await access(folder!);
  } finally {
    continueMarker.resolve();
    try {
      await done;
    } finally {
      for (const socket of webSocketServer.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }
  await assert.rejects(access(folder!), { code: "ENOENT" });
  const record = await getConversationRecord(project.id, "pi", sessionId);
  assert.ok(record && !record.worktree, "the failed draft must not reference the removed worktree");
});

for (const cleanupAfterRun of [false, true]) {
for (const source of ["webhook", "scheduled"] as const) {
  for (const fail of [false, true]) {
    test(`${source} cleanup=${cleanupAfterRun} runs use fresh origin main worktrees and remove them after ${fail ? "failure" : "completion"}`, async context => {
      const root = await mkdtemp(path.join(os.tmpdir(), "jb-automation-worktrees-"));
      context.after(() => rm(root, { recursive: true, force: true }));
      const origin = path.join(root, "origin.git");
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      const projectPath = path.join(root, "project");
      execFileSync("git", ["clone", "-q", origin, projectPath]);
      const git = (...args: string[]) => execFileSync("git", ["-C", projectPath, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args]);
      await writeFile(path.join(projectPath, "source.txt"), "origin main\n");
      git("add", "source.txt"); git("commit", "-qm", "initial"); git("push", "-q", "origin", "main");
      await writeFile(path.join(projectPath, "source.txt"), "unpublished main\n");
      git("add", "source.txt"); git("commit", "-qm", "local only");
      await writeFile(path.join(projectPath, "source.txt"), "dirty project\n");
      const project = await addProject("Automation", projectPath, { writeInstructions: false });
      const local = await getClusterNode();
      const pinnedSessionId = randomUUID();
      await ensureConversationRecord(project.id, "pi", pinnedSessionId, local.id);
      const endpoint = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(endpoint, "listening");
      context.mock.method(server, "address", () => endpoint.address());
      const previousReady = flags.startupReady;
      flags.startupReady = true;
      let active: { socket: WebSocket; sessionId: string; worktreeId: string | null; bypassGuardian: string | null; prompt: { requestId: string; message: string } } | undefined;
      endpoint.on("connection", (socket, request) => {
        const url = new URL(request.url!, "http://localhost");
        socket.send(JSON.stringify({ type: "ready", status: { model: { provider: "test", id: "test" }, thinkingLevel: "low" } }));
        socket.on("message", raw => {
          const prompt = JSON.parse(raw.toString());
          active = { socket, sessionId: url.searchParams.get("sessionId")!, worktreeId: url.searchParams.get("worktreeId"), bypassGuardian: url.searchParams.get("bypassGuardian"), prompt };
          socket.send(JSON.stringify({ type: "userMessage", queued: true, requestId: prompt.requestId, queueId: "q" }));
          socket.send(JSON.stringify({ type: "promptStarted", queueId: "q" }));
        });
      });
      const db = await clusterV2Database();
      const hook = source === "webhook" ? createWebhook(db, webhookInputSchema.parse({ name: "Fresh run", bypassGuardian: true, cleanupAfterRun, preserveFiles: !cleanupAfterRun, target: { kind: "conversation", projectId: project.id, engine: "pi", sessionId: pinnedSessionId } })).webhook : null;
      const task = source === "scheduled" ? cronStore().create({ projectId: project.id, name: "Fresh run", bypassGuardian: true, cleanupAfterRun, prompt: "Check code", engine: "pi", sessionId: pinnedSessionId, ownerNodeId: local.id, enabled: true, schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" } }) : null;
      try {
        const worktreeIds: string[] = [];
        for (let run = 0; run < 2; run++) {
          active = undefined;
          if (hook) acceptWebhookCall(hook, { method: "POST", headers: {}, query: "", body: "Check code" });
          if (task) await dispatchCronTasks(cronStore().runNow(task.id).nextRun);
          await until(() => active !== undefined || Boolean(task && cronStore().get(task.id)!.lastRun?.status === "failed"));
          assert.ok(active, task ? cronStore().get(task.id)!.lastRun?.error ?? "scheduled prompt missing" : "webhook prompt missing");
          assert.ok(active.worktreeId, "the automation socket must select a real project worktree");
          assert.equal(active.bypassGuardian, "1", "isolating a run must preserve its trusted Guardian setting");
          if (source === "scheduled") assert.ok(active.prompt.message.startsWith("[Joint Bob scheduled task]\n"), "worktree instructions must not hide the scheduler marker");
          assert.notEqual(active.sessionId, pinnedSessionId, "an isolated run must not relocate an existing conversation");
          const trees = await listProjectWorktrees(project.id);
          assert.equal(trees.length, 1);
          assert.equal(trees[0].id, active.worktreeId);
          assert.equal(await readFile(path.join(trees[0].path, "source.txt"), "utf8"), "origin main\n");
          worktreeIds.push(trees[0].id);
          if (cleanupAfterRun) assert.match(active.prompt.message, /Keep downloads, attachments and generated files inside this worktree/);
          await mkdir(path.join(trees[0].path, "downloads"));
          await writeFile(path.join(trees[0].path, "downloads", "output.bin"), Buffer.alloc(1024));
          await mkdir(path.join(trees[0].path, ".joint-bob-attachments"));
          await writeFile(path.join(trees[0].path, ".joint-bob-attachments", "input.bin"), Buffer.alloc(1024));
          await symlink(projectPath, path.join(trees[0].path, "shared-project"));
          // The worktree must survive the started event, until the entire turn settles.
          active.socket.send(JSON.stringify({ type: fail ? "promptFailed" : "promptCompleted", queueId: "q", ...(fail ? { error: "synthetic turn failure" } : {}) }));
          if (hook) await until(() => !webhookDeliveryPending(hook.id));
          if (task) await until(() => ["succeeded", "failed"].includes(cronStore().get(task.id)!.lastRun!.status));
          assert.deepEqual(await listProjectWorktrees(project.id), []);
          await assert.rejects(access(trees[0].path), { code: "ENOENT" });
          assert.ok(await getConversationRecord(project.id, "pi", active.sessionId), "cleanup keeps conversation metadata");
          if (task) assert.equal(cronStore().get(task.id)!.lastRun!.status, fail ? "failed" : "succeeded");
          if (hook) {
            assert.equal(automationRunOf(db, active.prompt.requestId)?.status, fail ? "failed" : "succeeded");
            if (fail) assert.equal(automationRunOf(db, active.prompt.requestId)?.error, "synthetic turn failure");
          }
        }
        assert.notEqual(worktreeIds[0], worktreeIds[1], "every invocation creates its own worktree");
        assert.equal(await readFile(path.join(projectPath, "source.txt"), "utf8"), "dirty project\n", "cleanup must not follow links into shared files");
      } finally {
        flags.startupReady = previousReady;
        for (const socket of endpoint.clients) socket.terminate();
        await new Promise<void>(resolve => endpoint.close(() => resolve()));
      }
    });
  }
}
}
