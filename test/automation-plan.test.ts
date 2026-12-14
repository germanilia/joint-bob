import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { autoCharacter, characterOf, formatPlanGuidance, parsePlan, parseVerdict, slugifyPhaseId, type AutomationPlan } from "../src/automation-plan.js";
import { getAutomationRunPlanState, listAutomationRunPlanStates, mapAutomationRunPlanStates, saveAutomationRunPlanState } from "../src/automation-plan-runs.js";
import { createAutomationExecution } from "../src/automation-executions.js";
import { draftAutomationPlan, evaluateRunPhases, locateActivePhase } from "../src/server/automation-plan-ai.js";
import { openNodeDatabase } from "../src/node-database.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("automation-plan helpers: character spread, phase slugs, verdict parsing and guidance formatting", () => {
  const auto = autoCharacter("00000000-0000-4000-8000-000000000001");
  assert.ok(["alex", "maya", "jonah"].includes(auto));
  assert.equal(characterOf("any-id", "maya"), "maya");
  assert.equal(characterOf("00000000-0000-4000-8000-000000000001", null), auto);

  const used = new Set<string>();
  assert.equal(slugifyPhaseId("Run Tests!", used), "run_tests");
  assert.equal(slugifyPhaseId("Run Tests!", used), "run_tests_2");

  const plan: AutomationPlan = {
    version: 2,
    draftedAt: "2026-12-14T08:00:00.000Z",
    phases: [
      { id: "inspect_logs", name: "Inspect logs", question: "Did the agent read the failure logs?" },
      { id: "open_pr", name: "Open PR", question: "Did the agent open a pull request with the fix?" },
    ],
  };
  assert.deepEqual(parsePlan(plan), plan);
  assert.equal(parsePlan({ version: 0, phases: [] }), null);
  assert.deepEqual(parseVerdict({ choice: "uncertain", confidence: 0.61 }), { choice: "uncertain", confidence: 0.61 });
  assert.equal(parseVerdict({ choice: "invalid", confidence: 0.5 }), null);

  const guidance = formatPlanGuidance(plan);
  assert.match(guidance, /plan v2/);
  assert.match(guidance, /1\. Inspect logs/);
  assert.match(guidance, /2\. Open PR/);
});

test("automation-plan-runs persists and queries per-run phase state", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const saved = saveAutomationRunPlanState(db, {
      requestId: "req-1",
      automationId: "auto-1",
      planVersion: 1,
      currentPhaseId: "inspect_logs",
      currentConfidence: 0.78,
      verdicts: {},
      evaluatedAt: null,
    });
    assert.equal(saved.currentPhaseId, "inspect_logs");
    const updated = saveAutomationRunPlanState(db, {
      requestId: "req-1",
      automationId: "auto-1",
      planVersion: 1,
      currentPhaseId: null,
      currentConfidence: null,
      verdicts: { inspect_logs: { choice: "met", confidence: 0.92 }, open_pr: { choice: "uncertain", confidence: 0.61 } },
      evaluatedAt: "2026-12-14T08:05:00.000Z",
    });
    assert.equal(updated.verdicts.open_pr.choice, "uncertain");
    assert.equal(getAutomationRunPlanState(db, "req-1")?.verdicts.inspect_logs.choice, "met");
    assert.equal(listAutomationRunPlanStates(db, "auto-1").length, 1);
    assert.equal(mapAutomationRunPlanStates(db, ["req-1", "missing"]).size, 1);
  } finally {
    db.close();
  }
});

test("automation-plan-ai drafts plans, locates active phases conservatively, and evaluates verdicts", async () => {
  const drafted = await draftAutomationPlan(
    { name: "Nightly release", instructions: "Run tests, then build, then notify Telegram.", trigger: "schedule", projectId: "p1", currentVersion: 1 },
    {
      runLlm: async () => "```json\n{\"phases\":[{\"name\":\"Run tests\",\"question\":\"Did the test suite pass?\"},{\"name\":\"Notify team\",\"question\":\"Was a Telegram summary sent?\"}]}\n```",
    },
  );
  assert.equal(drafted.version, 2);
  assert.equal(drafted.phases.length, 2);
  assert.equal(drafted.phases[0].id, "run_tests");
  assert.equal(drafted.phases[1].id, "notify_team");

  const located = await locateActivePhase(
    { plan: drafted, transcript: "Running npm test... 42 passed." },
    { ask: async () => ({ current: { choice: "run_tests", confidence: 0.84 } }) },
  );
  assert.deepEqual(located, { currentPhaseId: "run_tests", currentConfidence: 0.84 });

  const lowConfidence = await locateActivePhase(
    { plan: drafted, transcript: "Thinking..." },
    { ask: async () => ({ current: { choice: "run_tests", confidence: 0.31 } }) },
  );
  assert.equal(lowConfidence.currentPhaseId, null, "low confidence falls back to null instead of guessing");

  const evaluated = await evaluateRunPhases(
    { plan: drafted, transcript: "npm test passed. Skipped Telegram.", status: "succeeded" },
    {
      ask: async () => ({
        run_tests: { choice: "met", confidence: 0.95 },
        notify_team: { choice: "missed", confidence: 0.88 },
      }),
    },
  );
  assert.ok(evaluated);
  assert.equal(evaluated.verdicts.run_tests.choice, "met");
  assert.equal(evaluated.verdicts.notify_team.choice, "missed");
});

test("automations API persists character & phase plan, preserves them on toggle, and surfaces executions + verdicts", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-automation-plan-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const child = await startDevNode(environment, node);
  try {
    const session = await signIn(environment, node);
    const projectId = node.projects[0].id;
    const plan: AutomationPlan = {
      version: 1,
      draftedAt: "2026-12-14T08:00:00.000Z",
      phases: [
        { id: "triage", name: "Triage alert", question: "Did the agent identify the failing service?" },
        { id: "open_pr", name: "Open fix PR", question: "Did the agent open a pull request?" },
      ],
    };

    const created = await api<{ automation: { id: string; character: string | null; plan: AutomationPlan | null } }>(node, session, "POST", "/automations", {
      name: "Error triage",
      target: { kind: "project", projectId, engine: "claude" },
      context: "Triage the error and open a PR.",
      trigger: "webhook",
      character: "maya",
      plan,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.automation.id;
    assert.equal(created.body.automation.character, "maya");
    assert.deepEqual(created.body.automation.plan, plan);

    // Toggling enabled via control-center preserves character and plan.
    const toggled = await api<{ row: { enabled: boolean; character: string; plan: AutomationPlan | null } }>(
      node, session, "PUT", `/control-center/automations/webhook/${id}/enabled`, { enabled: false },
    );
    assert.equal(toggled.status, 200, JSON.stringify(toggled.body));
    assert.equal(toggled.body.row.enabled, false);
    assert.equal(toggled.body.row.character, "maya");
    assert.deepEqual(toggled.body.row.plan, plan);

    // Record a synthetic running execution + phase verdict directly in node DB, then verify history & control-center APIs.
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    const requestId = `req-${randomUUID()}`;
    try {
      createAutomationExecution(db, {
        id: randomUUID(),
        sourceKind: "webhook",
        sourceId: id,
        sourceName: "Error triage",
        workspaceId: "personal",
        projectId,
        ownerNodeId: "local",
        engine: "pi",
        requestId,
        sessionId: null,
        tags: [],
        status: "running",
        error: null,
        acceptedAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        finishedAt: null,
      });
      saveAutomationRunPlanState(db, {
        requestId,
        automationId: id,
        planVersion: 1,
        currentPhaseId: "open_pr",
        currentConfidence: 0.82,
        verdicts: { triage: { choice: "met", confidence: 0.94 } },
        evaluatedAt: null,
      });
    } finally {
      db.close();
    }

    const cc = await api<{ rows: Array<{ id: string; character: string; activeRuns: number; latestPlanState: { currentPhaseId: string | null; verdicts: Record<string, { choice: string }> } | null }> }>(
      node, session, "GET", "/control-center/automations",
    );
    assert.equal(cc.status, 200);
    const row = cc.body.rows.find(r => r.id === id);
    assert.ok(row);
    assert.equal(row.character, "maya");
    assert.equal(row.activeRuns, 1);
    assert.equal(row.latestPlanState?.currentPhaseId, "open_pr");
    assert.equal(row.latestPlanState?.verdicts.triage.choice, "met");

    const history = await api<{ executions: Array<{ requestId: string; status: string; planState: { currentPhaseId: string | null } | null }> }>(
      node, session, "GET", `/automations/${id}/history`,
    );
    assert.equal(history.status, 200);
    assert.equal(history.body.executions.length, 1);
    assert.equal(history.body.executions[0].requestId, requestId);
    assert.equal(history.body.executions[0].planState?.currentPhaseId, "open_pr");
  } finally {
    await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});
