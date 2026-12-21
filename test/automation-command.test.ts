import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const schedule = { frequency: "daily" as const, hour: 9, minute: 15, weekday: 1, timezone: "UTC" };

test("restart reports a stranded local webhook command without relaunching it", async () => {
  const { createAutomationExecution, automationRunOf } = await import("../src/automation-executions.js");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { getClusterNode } = await import("../src/cluster.js");
  const { recoverWebhookRuns } = await import("../src/server/automation-recovery.js");
  const db = await clusterV2Database();
  const owner = (await getClusterNode()).id;
  const prior = new Date(Date.now() - 1000).toISOString();
  function execution(ownerNodeId: string, acceptedAt: string, engine: string | null): string {
    const id = randomUUID();
    createAutomationExecution(db, { id, requestId: id, sourceKind: "webhook", sourceId: "fixture", sourceName: "Command", ownerNodeId,
      projectId: "test-project", workspaceId: null, engine, sessionId: null, tags: [], status: "running", error: null,
      acceptedAt, startedAt: acceptedAt, finishedAt: null });
    return id;
  }
  const interrupted = execution(owner, prior, "command");
  const otherNode = execution(randomUUID(), prior, "command");
  const assistant = execution(owner, prior, null);
  const agent = execution(owner, prior, "pi");
  const newCommand = execution(owner, new Date(Date.now() + 1000).toISOString(), "command");
  await recoverWebhookRuns();
  assert.equal(automationRunOf(db, interrupted)?.status, "interrupted");
  assert.match(automationRunOf(db, interrupted)?.error ?? "", /outcome uncertain/i);
  for (const id of [otherNode, newCommand]) assert.equal(automationRunOf(db, id)?.status, "running");
  for (const id of [assistant, agent]) assert.equal(automationRunOf(db, id)?.status, "interrupted");
});

for (const trigger of ["webhook", "schedule"] as const) test(`restart follows the original supervised ${trigger} command without launching it again`, async () => {
  const { startSupervisor } = await import("../scripts/joint-bob-supervisor.mjs");
  const { runAutomationCommandProcess } = await import("../src/server/automation-command.js");
  const { startCronScheduler } = await import("../src/server/cron.js");
  const { cronStore } = await import("../src/cron.js");
  const { createAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const { addProject } = await import("../src/store.js");
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const { createAutomationExecution, automationRunOf } = await import("../src/automation-executions.js");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { getClusterNode } = await import("../src/cluster.js");
  const { recoverWebhookRuns } = await import("../src/server/automation-recovery.js");
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-automation-"));
  const data = resolveDataDirectory();
  const db = await clusterV2Database();
  const ownerNodeId = (await getClusterNode()).id;
  const project = await addProject(`Recovery ${trigger}`, root);
  const configured = trigger === "schedule" ? createAutomation(db, webhookInputSchema.parse({ name: "Scheduled fixture", trigger,
    executionMode: "command", target: { kind: "project", projectId: project.id }, context: ":", runInWorktree: false, schedule }), { ownerNodeId }).webhook : null;
  const task = configured ? cronStore().get(configured.id)! : null;
  const id = task ? cronStore().claim(task.id, ownerNodeId, task.nextRun)!.id : randomUUID();
  const acceptedAt = new Date(Date.now() - 1000).toISOString();
  const supervisor = await startSupervisor({ dataDirectory: data, app: { executable: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], cwd: root, env: { HOME: root } } });
  try {
    if (!task) createAutomationExecution(db, { id, requestId: id, sourceKind: "webhook", sourceId: "fixture", sourceName: "Command", ownerNodeId,
      projectId: project.id, workspaceId: null, engine: "command", sessionId: null, tags: [], status: "running", error: null,
      acceptedAt, startedAt: acceptedAt, finishedAt: null });
    else cronStore().started(id, null);
    const launched = Promise.withResolvers<void>();
    const command = runAutomationCommandProcess({ automationId: randomUUID(), automationName: "Command", trigger, requestId: id,
      projectId: project.id, projectPath: root, cwd: root, secretAccountIds: [], timeoutMs: 10_000,
      command: "printf x >> invocations; while [ ! -f release ]; do sleep .05; done; cat; echo finished",
      ...(trigger === "webhook" ? { webhookCall: { method: "POST", query: "", headers: {}, body: "fixture body\n" } } : {}),
      onStarted: launched.resolve }).catch(error => { launched.reject(error); return error; });
    await launched.promise;
    if (task) await startCronScheduler(); else await recoverWebhookRuns();
    assert.equal(automationRunOf(db, id)?.status, task ? "queued" : "running");
    const { automationBlocksUpdate, automationGate } = await import("../src/server/automation-gate.js");
    assert.ok(automationGate.runningRequests().includes(id));
    assert.equal(automationBlocksUpdate(), false, "the supervisor has the original command and can report its outcome after restart");
    writeFileSync(path.join(root, "release"), "");
    const result = await command;
    assert.equal(result.exitCode, 0, String(result));
    assert.equal(result.stdout, trigger === "webhook" ? "fixture body\nfinished\n" : "finished\n");
    for (let step = 0; step < 100 && ["running", "queued"].includes(automationRunOf(db, id)!.status); step++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(automationRunOf(db, id)?.status, "succeeded");
    if (task) assert.equal(cronStore().get(task.id)?.lastRun?.status, "succeeded");
    assert.equal(readFileSync(path.join(root, "invocations"), "utf8"), "x");
  } finally {
    await supervisor.close();
    rmSync(path.join(data, "supervisor.db"), { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("command automations persist across schedule and webhook triggers without requiring a harness", async () => {
  const { createAutomation, getWebhook, updateAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const { CronStore, cronInputOf, cronInputSchema } = await import("../src/cron.js");
  const db = new DatabaseSync(":memory:");
  try {
    const ownerNodeId = randomUUID();
    const scheduledInput = webhookInputSchema.parse({
      name: "Stuck alarm",
      trigger: "schedule",
      executionMode: "command",
      target: { kind: "project", projectId: "proj-1" },
      context: "/home/ubuntu/.local/share/jb-ops/run-stuck-alarm.sh",
      runInWorktree: false,
      schedule,
    });
    const created = createAutomation(db, scheduledInput, { ownerNodeId });
    assert.equal(created.secret, null);
    assert.equal(created.webhook.executionMode, "command");
    assert.equal(created.webhook.target.kind, "project");
    assert.equal(created.webhook.target.engine, undefined);

    const store = new CronStore(db);
    const task = store.get(created.webhook.id)!;
    assert.equal(task.executionMode, "command");
    assert.equal(task.engine, null);
    assert.equal(task.prompt, "/home/ubuntu/.local/share/jb-ops/run-stuck-alarm.sh");
    assert.equal(cronInputSchema.parse(cronInputOf(scheduledInput, ownerNodeId, null)).executionMode, "command");

    const run = store.claim(task.id, ownerNodeId, task.nextRun);
    assert.ok(run);
    store.started(run.id, null);
    store.finish(run.id, "succeeded", null);
    assert.equal(store.get(task.id)!.lastRun?.status, "succeeded");
    assert.equal(store.get(task.id)!.lastRun?.sessionId, null);

    const webhookInput = webhookInputSchema.parse({
      name: "Hook script",
      trigger: "webhook",
      executionMode: "command",
      target: { kind: "project", projectId: "proj-1" },
      context: "cat",
      runInWorktree: false,
    });
    const switched = updateAutomation(db, created.webhook.id, webhookInput);
    assert.ok(switched.secret);
    assert.equal(getWebhook(db, created.webhook.id)!.executionMode, "command");
    assert.equal(getWebhook(db, created.webhook.id)!.trigger, "webhook");

    assert.throws(() => webhookInputSchema.parse({ ...webhookInput, context: "   " }), /command automation needs a command/i);
    assert.throws(() => webhookInputSchema.parse({ ...webhookInput, model: { provider: "anthropic", modelId: "claude" } }), /do not use a model/i);
    assert.throws(() => webhookInputSchema.parse({ ...webhookInput, target: { kind: "conversation", projectId: "proj-1", sessionId: "s1", engine: "claude" } }), /run in a project/i);
  } finally {
    db.close();
  }
});

test("control-center rows label command automations clearly", async () => {
  const { scheduleRow, webhookRow } = await import("../src/control-center/automations.js");
  const { createAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const owner = randomUUID();
    const ctx = { projectName: (id: string) => id, nodeName: () => "Homeserver", nodeId: owner };
    const sched = createAutomation(db, webhookInputSchema.parse({
      name: "Alarm", trigger: "schedule", executionMode: "command",
      target: { kind: "project", projectId: "ops" }, context: "/bin/true", runInWorktree: false, schedule,
    }), { ownerNodeId: owner }).webhook;
    const hook = createAutomation(db, webhookInputSchema.parse({
      name: "Deploy hook", trigger: "webhook", executionMode: "command",
      target: { kind: "project", projectId: "ops" }, context: "/bin/true", runInWorktree: false,
    })).webhook;
    assert.match(scheduleRow({ ...sched, lastDelivery: null, lastRun: null }, ctx).when, /command/);
    assert.match(webhookRow({ ...hook, lastDelivery: null, lastRun: null }, ctx).when, /Runs a command/);
  } finally {
    db.close();
  }
});

test("runAutomationCommandProcess runs shell commands, passes webhook payload/env, handles failures and timeouts, and supports secret CLI", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "jb-auto-cmd-"));
  try {
    const { runAutomationCommandProcess } = await import("../src/server/automation-command.js");
    const { saveSecretAccount } = await import("../src/secrets.js");
    const { secretAgentIdentity } = await import("../src/secret-agent.js");
    const { addProject } = await import("../src/store.js");

    const projectDir = path.join(tmpDir, "project");
    mkdirSync(projectDir, { recursive: true });
    const project = await addProject("Ops", projectDir);
    const projectId = project.id;
    const secretVal = `super-secret-value-${randomUUID()}`;
    const account = await saveSecretAccount({
      label: "Ops Token",
      provider: "custom",
      replicate: false,
      variables: [{ name: "OPS_API_TOKEN", kind: "value", value: secretVal }],
    });

    // 1. Webhook payload via stdin + env + attached secret + JOINT_BOB_SECRET_CLI
    let startedCalled = false;
    const markerFile = path.join(tmpDir, "token.txt");
    const scriptPath = path.join(tmpDir, "check.mjs");
    writeFileSync(scriptPath, `
      import fs from "node:fs";
      const body = fs.readFileSync(0, "utf8");
      fs.writeFileSync(${JSON.stringify(markerFile)}, process.env.JOINT_BOB_SECRET_TOKEN || "");
      console.log(JSON.stringify({
        trigger: process.env.JOINT_BOB_AUTOMATION_TRIGGER,
        method: process.env.JOINT_BOB_WEBHOOK_METHOD,
        query: process.env.JOINT_BOB_WEBHOOK_QUERY,
        sender: process.env.JOINT_BOB_WEBHOOK_SENDER,
        hasSecret: process.env.OPS_API_TOKEN === ${JSON.stringify(secretVal)},
        hasSecretCli: Boolean(process.env.JOINT_BOB_SECRET_CLI),
        hasNtfyCli: Boolean(process.env.JOINT_BOB_NTFY_CLI),
        body,
      }));
    `);

    const result = await runAutomationCommandProcess({
      automationId: randomUUID(),
      automationName: "Webhook script",
      trigger: "webhook",
      requestId: randomUUID(),
      projectId,
      projectPath: projectDir,
      cwd: tmpDir,
      command: `node ${JSON.stringify(scriptPath)}`,
      secretAccountIds: [account.id],
      webhookCall: { method: "POST", query: "a=1", headers: { "x-test": "yes" }, body: '{"hello":"world"}', sender: "alice" },
      onStarted: () => { startedCalled = true; },
    });

    assert.equal(startedCalled, true);
    assert.equal(result.exitCode, 0);
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.trigger, "webhook");
    assert.equal(parsed.method, "POST");
    assert.equal(parsed.query, "a=1");
    assert.equal(parsed.sender, "alice");
    assert.equal(parsed.hasSecret, true);
    assert.equal(parsed.hasSecretCli, true);
    assert.equal(parsed.hasNtfyCli, true);
    assert.equal(parsed.body, '{"hello":"world"}');

    // Temporary secret token must be revoked after run finishes
    const usedToken = (await import("node:fs")).readFileSync(markerFile, "utf8");
    assert.ok(usedToken);
    assert.throws(() => secretAgentIdentity(usedToken), /unavailable/i);

    // 1b. End-to-end JOINT_BOB_SECRET_CLI run ACCOUNT_ID -- COMMAND
    const cliCheckScript = path.join(tmpDir, "cli-check.mjs");
    writeFileSync(cliCheckScript, `console.log(process.env.OPS_API_TOKEN === ${JSON.stringify(secretVal)} ? "MATCH" : "MISS");\n`);
    const cliResult = await runAutomationCommandProcess({
      automationId: randomUUID(),
      automationName: "Secret CLI script",
      trigger: "schedule",
      requestId: randomUUID(),
      projectId,
      projectPath: projectDir,
      cwd: tmpDir,
      command: `node "$JOINT_BOB_SECRET_CLI" run ${account.id} -- node ${JSON.stringify(cliCheckScript)}`,
      secretAccountIds: [account.id],
    });
    assert.equal(cliResult.stdout.trim(), "MATCH");

    // 2. Non-zero exit masks secret values in error output
    await assert.rejects(
      () => runAutomationCommandProcess({
        automationId: randomUUID(),
        automationName: "Failing script",
        trigger: "schedule",
        requestId: randomUUID(),
        projectId,
        projectPath: projectDir,
        cwd: tmpDir,
        command: `echo "leaked $OPS_API_TOKEN" >&2; exit 42`,
        secretAccountIds: [account.id],
      }),
      (error: Error) => {
        assert.match(error.message, /exited with code 42/);
        assert.ok(!error.message.includes(secretVal), "secret value must be masked");
        return true;
      },
    );

    // 3. Timeout kills hung script
    await assert.rejects(
      () => runAutomationCommandProcess({
        automationId: randomUUID(),
        automationName: "Slow script",
        trigger: "schedule",
        requestId: randomUUID(),
        projectId,
        projectPath: projectDir,
        cwd: tmpDir,
        command: "sleep 10",
        secretAccountIds: [],
        timeoutMs: 150,
      }),
      /timed out/i,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scheduled recovery finds the responder after a Pi turn moved to Antigravity", async () => {
  const { getClusterNode } = await import("../src/cluster.js");
  const { cronStore } = await import("../src/cron.js");
  const { startCronScheduler } = await import("../src/server/cron.js");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { automationRunOf } = await import("../src/automation-executions.js");
  const { ensureConversationRecord } = await import("../src/conversation-records.js");
  const { enableAutoRespond, disableAutoRespond } = await import("../src/conversation-auto-respond.js");
  const { completionCheckConfig } = await import("../src/automation-completion.js");
  const db = await clusterV2Database();
  const ownerNodeId = (await getClusterNode()).id;
  const projectId = randomUUID(), conversationId = randomUUID(), sessionId = randomUUID();
  const store = cronStore();
  const task = store.create({ name: "Review", projectId, ownerNodeId, engine: "pi", sessionId: null,
    prompt: "Review", enabled: true, schedule, pauseOnFailure: true });
  const run = store.claim(task.id, ownerNodeId, task.nextRun)!;
  await ensureConversationRecord(projectId, "pi", conversationId, ownerNodeId);
  await ensureConversationRecord(projectId, "antigravity", sessionId, ownerNodeId, undefined, { conversationId, segmentIndex: 1 });
  store.target(run.id, sessionId, "antigravity");
  store.started(run.id, sessionId);
  await enableAutoRespond(projectId, conversationId, completionCheckConfig("pi"), null, null, randomUUID(), run.id);
  await disableAutoRespond(projectId, conversationId);

  await startCronScheduler();
  for (let i = 0; i < 50 && store.activeRuns(task.id).length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(automationRunOf(db, run.id)?.status, "succeeded");
  assert.equal(automationRunOf(db, run.id)?.sessionId, sessionId);
  assert.equal(store.get(task.id)?.enabled, true);
  assert.equal(store.get(task.id)?.lastRun?.status, "succeeded");
});
