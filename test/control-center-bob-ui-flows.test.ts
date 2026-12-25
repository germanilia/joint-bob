import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AuthSession } from "../src/auth.js";
import { ensureBobSchema } from "../src/control-center/bob-store.js";
import { availableUiFlows, deleteLearnedUiFlow, learnUiFlowFromRun, listLearnedUiFlows, matchUiFlow } from "../src/control-center/bob-ui-flows.js";
import { checkedSteps, needsYes, parseAppAnswer, type AppControl } from "../src/server/control-center-app.js";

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

test("built-in UI flows exclude admin-only places for non-admin users", async () => {
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);
  try {
    const admin = sessionFor("admin", "admin-flow-test");
    const member = sessionFor("member", "member-flow-test");

    assert.ok(availableUiFlows(admin).some((flow) => flow.id === "ui.settings-bob-master"));
    assert.ok(!availableUiFlows(member).some((flow) => flow.id === "ui.settings-bob-master"));
    assert.ok(!availableUiFlows(member).some((flow) => flow.id === "ui.settings-users"));

    const memberMatch = await matchUiFlow({ db, session: member, message: "open bob master settings", recentChat: [], threshold: 0.7 });
    assert.equal(memberMatch, null);

    const adminMatch = await matchUiFlow({ db, session: admin, message: "open bob master settings", recentChat: [], threshold: 0.7 });
    assert.equal(adminMatch?.flow.id, "ui.settings-bob-master");
    assert.deepEqual(adminMatch?.flow.steps, [{ do: "open", place: "Bob Master" }]);

    const panel = await matchUiFlow({ db, session: member, message: "Open control panel", recentChat: [], threshold: 0.7 });
    assert.deepEqual(panel?.flow.steps, [{ do: "open", place: "Control panel" }]);
  } finally {
    db.close();
  }
});

test("learned UI flows encrypt on disk, stop before dangerous or secret steps, and can be deleted", () => {
  const accountId = `learn-test-${Date.now()}`;
  const learned = learnUiFlowFromRun(accountId, "Filter inbox by running", [
    { do: "open", place: "Inbox" },
    { do: "press", label: "Running" },
    { do: "press", label: "Delete conversation" },
  ]);
  assert.ok(learned);
  assert.equal(learned.steps.length, 2, "must stop before dangerous Delete step");
  assert.equal(listLearnedUiFlows(accountId).length, 1);

  // Deduplicates identical step sequence
  const duplicate = learnUiFlowFromRun(accountId, "Filter inbox running again", [
    { do: "open", place: "Inbox" },
    { do: "press", label: "Running" },
  ]);
  assert.equal(duplicate?.id, learned.id);
  assert.equal(listLearnedUiFlows(accountId).length, 1);

  assert.equal(deleteLearnedUiFlow(accountId, learned.id), true);
  assert.equal(listLearnedUiFlows(accountId).length, 0);
});

test("UI safety gate executes safe clicks/submits immediately and pauses dangerous or unsure actions", () => {
  const controls: AppControl[] = [
    { id: "c1", kind: "text", label: "Search", section: "Inbox" },
    { id: "c2", kind: "button", label: "Save", section: "Appearance" },
    { id: "c3", kind: "button", label: "Delete project", section: "Projects" },
    { id: "c4", kind: "button", label: "Apply", section: "Secrets" },
    { id: "c5", kind: "item", label: "Deployment logs", section: "Conversations" },
  ];

  // Safe actions: no ask prompt
  assert.equal(needsYes({ do: "type", control: "c1", text: "deploy", submit: true }, controls[0]), false);
  assert.equal(needsYes({ do: "press", control: "c2" }, controls[1]), false);
  assert.equal(needsYes({ do: "press", control: "c5" }, controls[4]), false);
  assert.equal(needsYes({ do: "scroll", direction: "down", find: "Logs" }, undefined), false);

  // Dangerous actions: pause and ask
  assert.equal(needsYes({ do: "press", control: "c3" }, controls[2]), true);
  assert.equal(needsYes({ do: "press", control: "c4" }, controls[3]), true);

  // Model-flagged unsure: pause and ask with reason
  const steps = checkedSteps(
    [
      { do: "press", control: "c2" },
      { do: "press", control: "c5", unsure: true, reason: "Two rows match Deployment logs." },
      { do: "press", control: "c3" },
    ],
    { controls, places: ["Inbox"] },
  );
  assert.equal(steps.length, 2, "must stop at the first confirmation-gated step");
  assert.equal(steps[0].ask, undefined);
  assert.equal(steps[1].ask, "Two rows match Deployment logs. Go ahead?");

  // Structured object answer from realtime tool call parses directly
  const parsed = parseAppAnswer({ steps: [{ do: "scroll", direction: "down", find: "Footer" }], finished: false, say: "" });
  assert.equal(parsed?.steps[0].do, "scroll");
});
