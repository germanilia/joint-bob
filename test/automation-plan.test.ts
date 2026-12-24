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
import { createAutomation, getWebhook, updateAutomation, webhookInputSchema, webhookMessage } from "../src/webhooks.js";
import { scheduleRow, webhookRow } from "../src/control-center/automations.js";
import { draftAutomationPlan, fillMissingPlans, evaluateRunPhases, locateActivePhase, runEvidence } from "../src/server/automation-plan-ai.js";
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
    { plan: drafted, projectId: "p1", transcript: "npm test passed. Skipped Telegram.", status: "succeeded" },
    {
      runLlm: async () => JSON.stringify([
        { id: "run_tests", choice: "met", evidence: "npm test passed", reason: "The test suite passed." },
        { id: "notify_team", choice: "missed", evidence: "Skipped Telegram", reason: "The agent explicitly skipped Telegram." },
      ]),
      ask: async () => ({
        run_tests: { choice: "met", confidence: 0.95 },
        notify_team: { choice: "missed", confidence: 0.88 },
      }),
    },
  );
  assert.ok(evaluated);
  assert.equal(evaluated.verdicts.run_tests.choice, "met");
  assert.equal(evaluated.verdicts.notify_team.choice, "missed");
  assert.equal(parseVerdict(evaluated.verdicts.notify_team)?.reason, "The agent explicitly skipped Telegram.");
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

    // The seeded node's agents are signed in to nothing, so no agent can run its model.
    const draft = await api<{ error: string }>(node, session, "POST", "/automations/plan/draft", { name: "Error triage", instructions: "Read the logs, then open a pull request.", projectId });
    assert.equal(draft.status, 422, JSON.stringify(draft.body));
    assert.match(draft.body.error, /^The agent that splits instructions cannot run its model \(Model not found: .+\)\. Choose another agent in Settings → System AI\.$/);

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

test("existing and new workers get phases, manual plans survive, and commands never need AI", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const base = { name: "Release", target: { kind: "project", projectId: "p" }, context: "Build then publish" };
  const create = (extra: object) => createAutomation(db, webhookInputSchema.parse({ ...base, ...extra })).webhook;
  const agent = create({ enabled: false });
  const command = create({ executionMode: "command", trigger: "schedule", context: "echo test",
    schedule: { frequency: "daily", hour: 1, minute: 0, weekday: 1, timezone: "UTC" } });
  const context = { projectName: () => "Demo", nodeName: () => "owner", nodeId: "owner" };
  const history = { lastDelivery: null, lastRun: null, activeRuns: 0, latestPlanState: null };
  assert.ok(webhookRow({ ...agent, ...history }, context).plan!.phases.length >= 2);
  assert.ok(scheduleRow({ ...command, ...history }, context).plan!.phases.length >= 2);
  const answer = JSON.stringify({ phases: [{ name: "Build", question: "Built?" }, { name: "Publish", question: "Published?" }] });
  let calls = 0;
  const run = async () => { calls++; return answer; };
  await fillMissingPlans(db, run);
  const plan = getWebhook(db, agent.id)!.plan!;
  assert.equal(formatPlanGuidance(plan), "", "unreviewed AI checkpoints never change execution instructions");
  assert.deepEqual(plan.phases.map(p => p.name), ["Build", "Publish"]);
  assert.equal(getWebhook(db, agent.id)!.enabled, false);
  const manual = create({ plan: { version: 4, phases: plan.phases } });
  await fillMissingPlans(db, run);
  assert.equal(calls, 1);
  const newHook = create({});
  await fillMissingPlans(db, async () => {
    updateAutomation(db, newHook.id, webhookInputSchema.parse({ ...base, plan: manual.plan }));
    return answer;
  });
  assert.deepEqual(getWebhook(db, newHook.id)!.plan, manual.plan);
  const edited = updateAutomation(db, agent.id, webhookInputSchema.parse({ ...base, context: "Review", plan })).webhook;
  assert.equal(edited.plan, null);
  await fillMissingPlans(db, run);
  assert.equal(calls, 2);
});

test("a failed draft keeps execution stages, backs off and lets the next automation proceed", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const make = (name: string) => createAutomation(db, webhookInputSchema.parse({
    name, target: { kind: "project", projectId: "p" }, context: name,
  })).webhook;
  const failed = make("Bad draft");
  const good = make("Good draft");
  const changed: string[] = [];
  const run = async (_prompt: string, text: string) => text === failed.context ? "invalid" :
    JSON.stringify({ phases: [{ name: "Collect", question: "Collected?" }, { name: "Report", question: "Reported?" }] });
  await fillMissingPlans(db, run, project => changed.push(project));
  assert.deepEqual(changed, ["p"]);
  assert.equal(getWebhook(db, failed.id)!.plan, null);
  assert.equal(getWebhook(db, good.id)!.plan?.phases.length, 2);
  let retries = 0;
  await fillMissingPlans(db, async () => { retries++; return "invalid"; });
  assert.equal(retries, 0);
});

test("phase assessments distinguish missing evidence, conditional exits, disagreement and provider failures", async () => {
  const plan = { version: 1, draftedAt: null, phases: [{ id: "review", name: "Review", question: "Was this eligible PR reviewed?" }] };
  const input = { projectId: "p1", plan, transcript: "Draft PR excluded by policy.", status: "succeeded" };
  const ask = async () => ({ review: { choice: "missed", confidence: .92 } });
  const runLlm = async () => JSON.stringify([{ id: "review", choice: "not_applicable", evidence: "Draft PR excluded", reason: "Draft PRs are exempt." }]);
  const conflict = await evaluateRunPhases(input, { ask, runLlm });
  assert.equal(conflict?.verdicts.review.choice, "uncertain");
  assert.match(conflict!.verdicts.review.reason!, /disagree/i);
  const excluded = await evaluateRunPhases(input, { ask: async () => ({ review: { choice: "uncertain", confidence: .6 } }), runLlm });
  assert.equal(excluded?.verdicts.review.choice, "not_applicable");
  const unsupported = await evaluateRunPhases({ ...input, transcript: "Checking..." }, { ask, runLlm });
  assert.equal(unsupported?.verdicts.review.choice, "uncertain");
  assert.match(unsupported!.verdicts.review.reason!, /evidence/i);
  const unavailable = await evaluateRunPhases(input, { ask, runLlm: async () => { throw Error("private provider error"); } });
  assert.match(unavailable!.verdicts.review.reason!, /language model/i);
  assert.doesNotMatch(unavailable!.verdicts.review.reason!, /private/);
  const noDecision = await evaluateRunPhases(input, { ask: async () => null, runLlm });
  assert.match(noDecision!.verdicts.review.reason!, /decision model was unavailable/);
  const malformed = await evaluateRunPhases(input, { ask, runLlm: async () => "invalid" });
  assert.match(malformed!.verdicts.review.reason!, /unreadable/);
  const empty = await evaluateRunPhases({ ...input, transcript: "" }, { ask, runLlm });
  assert.match(empty!.verdicts.review.reason!, /no .*transcript/i);
});

test("run evidence includes tools, excludes earlier runs and ignores trailing requests", () => {
  const evidence = runEvidence([
    { id: "a", role: "assistant", text: "old approval", timestamp: "2026-12-14T10:00:00Z" },
    { id: "b", role: "toolResult", toolName: "checks", text: "test job failed", isError: true, timestamp: "2026-12-14T10:05:15Z" },
    { id: "c", role: "assistant", text: "Requested changes", timestamp: "2026-12-14T10:05:30Z" },
    { id: "d", role: "user", text: "next request", timestamp: "2026-12-14T10:08:00Z" },
  ], "2026-12-14T10:05:00Z", "2026-12-14T10:06:00Z");
  assert.match(evidence, /Tool checks failed: test job failed/);
  assert.match(evidence, /Requested changes/);
  assert.doesNotMatch(evidence, /old approval|next request/);
});

test("a completed eligibility check and a valid no-work exit are compatible when cited", async () => {
  const plan = { version: 1, draftedAt: null, phases: [{ id: "check", name: "Check", question: "Were open PRs checked?" }] };
  const input = { projectId: "p", plan, transcript: "Tool list: no open PRs", status: "succeeded" };
  for (const [choice, other] of [["met", "not_applicable"], ["not_applicable", "met"]]) {
    const ask = async () => ({ check: { choice: other, confidence: .88 } });
    const runLlm = async () => JSON.stringify([{ id: "check", choice, evidence: "no open PRs", reason: "The query returned no open PRs." }]);
    const result = await evaluateRunPhases(input, { ask, runLlm });
    assert.equal(result?.verdicts.check.choice, choice);
    assert.match(result!.verdicts.check.reason!, /no open PRs/);
    const unsupported = await evaluateRunPhases({ ...input, transcript: "Planning to check" }, { ask, runLlm });
    assert.equal(unsupported?.verdicts.check.choice, "uncertain");
  }
});

test("long assessments retain opening checks and final outcomes without leaking raw webhook content", () => {
  const timestamp = "2026-12-15T10:00:01Z";
  const text = webhookMessage({ name: "Release", context: "private instructions" }, {
    method: "POST", query: "", headers: {},
    body: JSON.stringify({ environment: "dev", pull_request: { draft: false, title: "private title" }, notes: "private notes" }),
  });
  assert.equal(runEvidence([{ id: "start", role: "user", text, timestamp }], timestamp, null), "");
  const evidence = runEvidence([
    { id: "start", role: "user", text, timestamp },
    { id: "check", role: "toolResult", text: "Eligibility checked", timestamp },
    ...Array.from({ length: 20 }, (_, i) => ({ id: String(i), role: "tool", text: "x".repeat(3000), timestamp })),
    { id: "end", role: "assistant", text: "Report delivered", timestamp },
  ], "2026-12-15T10:00:00Z", null);
  assert.match(evidence, /Eligibility checked/);
  assert.match(evidence, /Report delivered/);
  assert.match(evidence, /"environment":"dev"/);
  assert.match(evidence, /"draft":false/);
  assert.doesNotMatch(evidence, /private/);
  assert.ok(evidence.length <= 16_000);
});

test("webhook facts survive worktree, cleanup and title instructions without treating task examples as inputs", async () => {
  const { automationWorktreeInstruction, automationCleanupInstruction } = await import("../src/server/automation-worktree.js");
  const { automationTitleInstruction } = await import("../src/webhook-title.js");
  const timestamp = "2026-12-15T10:00:01Z";
  const trigger = webhookMessage({ name: "Review", context: 'Payload:\n```\n{"environment":"prod"}\n```' }, {
    method: "POST", query: "", headers: {}, body: JSON.stringify({ environment: "dev", pull_request: { draft: false } }),
  });
  for (const prefix of [[], [automationTitleInstruction("Review [PR]")], [automationWorktreeInstruction, automationCleanupInstruction, automationTitleInstruction("Review [PR]")]]) {
    const text = [...prefix, trigger].join("\n\n");
    const evidence = runEvidence([
      { id: "request", role: "user", text, timestamp },
      { id: "outcome", role: "assistant", text: "Reviewed", timestamp },
    ], timestamp, null);
    assert.match(evidence, /"environment":"dev"/);
    assert.match(evidence, /"draft":false/);
    assert.doesNotMatch(evidence, /prod|instructions/);
  }
});

function triggerEvidence(body: string, manual = false) {
  const timestamp = "2026-12-15T10:00:01Z";
  const text = webhookMessage({ name: "Checks", context: "" }, { method: "POST", query: "", headers: {}, body, manual });
  return runEvidence([
    { id: "start", role: "user", text, timestamp },
    { id: "result", role: "assistant", text: "Nothing to report", timestamp },
  ], timestamp, null);
}

test("only complete trigger facts survive oversized GitHub events", () => {
  const evidence = triggerEvidence(JSON.stringify({
    pull_request: { draft: false, state: "open" },
    workflow_run: { conclusion: "cancelled", status: "completed" },
    extra: "private".repeat(4000),
  }));
  assert.match(evidence, /"draft":false/);
  assert.match(evidence, /"conclusion":"cancelled"/);
  assert.doesNotMatch(evidence, /private/);
  assert.doesNotMatch(triggerEvidence('{"environment":"dev",'), /"environment"/);
  assert.doesNotMatch(triggerEvidence('{"environment":"dev' + 'x'.repeat(30000)), /"environment"/);
  assert.match(triggerEvidence("", true), /manual.*no payload/i);
});

test("release evidence uses bounded commit subjects without raw descriptions and contact lines", () => {
  const evidence = triggerEvidence(JSON.stringify({
    environment: "prod", sha: "a".repeat(40), baseline: "b".repeat(40),
    notes: "fix(queue): keep pending jobs\nPrivate body\nCo-authored-by: person@example.org",
  }));
  assert.match(evidence, /keep pending jobs/);
  assert.doesNotMatch(evidence, /Private body|person@/);
});

test("a bad quote gets one targeted citation correction and fabricated evidence stays unverified", async () => {
  const plan = { version: 1, draftedAt: null, phases: [{ id: "lookup", name: "Lookup", question: "Was the PR list checked?" }] };
  const input = { projectId: "p", plan, transcript: "Tool result: []", status: "succeeded" };
  for (const corrected of [true, false]) {
    let calls = 0;
    const result = await evaluateRunPhases(input, {
      ask: async () => ({ lookup: { choice: "met", confidence: .9 } }),
      runLlm: async () => JSON.stringify([{ id: "lookup", choice: "met", reason: "No open PRs.", evidence: ++calls === 2 && corrected ? "Tool result: []" : "No open PRs" }]),
    });
    assert.equal(calls, 2);
    assert.equal(result?.verdicts.lookup.choice, corrected ? "met" : "uncertain");
  }
});

test("pipeline assessments can identify completed workflows without copying arbitrary payload text", () => {
  const event = (name: string) => triggerEvidence(JSON.stringify({
    action: "completed", workflow_run: { name, conclusion: "cancelled", display_title: "private title" },
  }));
  const evidence = event("PR quality gates");
  assert.match(evidence, /"workflow":"PR quality gates"/);
  assert.match(evidence, /"action":"completed"/);
  assert.doesNotMatch(evidence, /private title/);
  for (const name of ["private@example.org", "one\ntwo", "a".repeat(101)]) {
    assert.doesNotMatch(event(name), /"workflow":/);
  }
});

test("the phase reviewer sees the same final answer as the person reading it", () => {
  const timestamp = "2026-12-15T11:00:00Z";
  const evidence = runEvidence([
    { id: "one", role: "assistant", text: "Release link\n\nBOB_GOAL_COMPLETE", timestamp },
    { id: "two", role: "assistant", text: "BOB_GOAL_COMPLETE", timestamp },
  ], timestamp, null);
  assert.equal(evidence, "Assistant: Release link");
});

test("release reviews include plain titles from matching deployment headers and commit trailers", () => {
  const sha = "a".repeat(40), baseline = "b".repeat(40);
  const notes = [
    "dev release " + sha, "Baseline: " + baseline, "https://example.org/build", "",
    "Reload open tabs onto a new client release", "", "Private description", "",
    "Co-Authored-By: Person <private@example.org>", "Claude-Session: https://example.org/private", "",
    "Let the assistant work with handovers", "", "More private text", "",
    "# Conflicts:", "#\tprivate/path", "", "Add board tasks", "", "More private text", "",
    "Merge pull request #123 from owner/topic", "", "Reload open tabs onto a new client release", "",
  ].join("\n");
  const event = { environment: "dev", sha, baseline, notes };
  const evidence = triggerEvidence(JSON.stringify(event));
  assert.match(evidence, /Let the assistant work with handovers/);
  assert.match(evidence, /Add board tasks/);
  assert.equal(evidence.match(/Reload open tabs/g)?.length, 1);
  assert.doesNotMatch(evidence, /private|example.org|Merge pull request/i);
  assert.doesNotMatch(triggerEvidence(JSON.stringify({ ...event, baseline: sha })), /Reload|handovers/);
});

test("review evidence identifies the triggering action and exact PR revision without copying free text", () => {
  const event = {
    action: "synchronize", pull_request: { number: 42, head: { sha: "a".repeat(40) },
      base: { ref: "private-branch" }, title: "private-title" },
  };
  const evidence = triggerEvidence(JSON.stringify(event));
  assert.match(evidence, /"action":"synchronize"/);
  assert.match(evidence, /"pullRequest":42/);
  assert.match(evidence, /"baseIsMain":false/);
  assert.ok(evidence.includes("a".repeat(40)));
  assert.doesNotMatch(evidence, /private/);
  const invalid = triggerEvidence(JSON.stringify({ action: "private", pull_request: { number: -5, head: { sha: "private" } } }));
  assert.doesNotMatch(invalid, /private|pullRequest/);
});

test("GitHub issue comment routing facts keep the event distinct from its untrusted content", () => {
  const evidence = triggerEvidence(JSON.stringify({ action: "created",
    issue: { number: 12, state: "open", pull_request: { url: "private-url" }, body: "private-issue" },
    comment: { user: { type: "Bot", login: "private-login" }, body: "private-comment" },
  }));
  assert.match(evidence, /"action":"created"/);
  assert.match(evidence, /"issue":12/);
  assert.match(evidence, /"onPullRequest":true/);
  assert.match(evidence, /"commentByBot":true/);
  assert.doesNotMatch(evidence, /private/);
});
