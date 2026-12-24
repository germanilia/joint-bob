// The Costs dashboard timed out on a node with 260,000 saved requests: grouping by difficulty
// looked each request's turn up by scanning the whole difficulty table. These tests pin the
// indexed lookup, and the revision a viewer polls instead of re-reading every grouping.
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { clearUsageTotalsCache, mergeUsageBreakdowns, saveDifficulty, saveUsageEvent, usageBreakdown, usageBreakdownPlan, usageDatabase, usageDayWindows, usageLedgerRevision, usageTotals } from "../src/usage-ledger.js";
import type { UsageDifficulty, UsageEvent } from "../src/usage-types.js";

const db = usageDatabase();
beforeEach(() => {
  db.exec("CREATE TABLE IF NOT EXISTS project_aliases(alias_id TEXT PRIMARY KEY, project_id TEXT NOT NULL)");
  db.exec("DELETE FROM model_usage_events; DELETE FROM usage_difficulty; DELETE FROM usage_inventory; DELETE FROM replication_outbox; DELETE FROM project_aliases;");
  clearUsageTotalsCache();
});

function event(id: string, minute: number, overrides: Partial<UsageEvent> = {}): UsageEvent {
  return { id, projectId: "project", conversationId: "chat", sessionId: "session", engine: "pi", provider: "provider", modelId: "model",
    occurredAt: `2026-03-01T10:${String(minute).padStart(2, "0")}:00.000Z`, requestId: null, input: 10, output: 5, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0,
    cacheWriteUnknown: 0, reasoning: 0, apiCostUsd: 1, pricing: null, usageStatus: "reported", difficultyLevel: null,
    difficultyConfidence: null, difficultyStatus: "not-classified", turnId: null, toolCalls: 0, toolErrors: 0, ...overrides };
}
function turn(turnId: string, level: number, fromMinute: number, toMinute: number, overrides: Partial<UsageDifficulty> = {}): UsageDifficulty {
  const at = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return { turnId, projectId: "project", conversationId: "chat", sessionId: "session", engine: "pi", occurredAt: at(fromMinute),
    status: "classified", level, confidence: 0.9, startedAt: at(fromMinute), endedAt: at(toMinute), ...overrides };
}
const requestsByLevel = (rows: Array<{ key: string; totals: { requests: number } }>) => Object.fromEntries(rows.map((row) => [row.key, row.totals.requests]));
const filters = { projectIds: ["project"] };

test("grouping by difficulty looks each request's turn up by index instead of scanning every turn", () => {
  saveDifficulty(turn("easy", 2, 0, 9), "node");
  saveDifficulty(turn("hard", 7, 10, 19), "node");
  for (const [id, minute] of [["a", 1], ["b", 5], ["c", 12], ["d", 30]] as const) saveUsageEvent(event(id, minute), "node");
  // A request in another session is never matched to this session's turns.
  saveUsageEvent(event("elsewhere", 5, { sessionId: "other-session", conversationId: "other-chat" }), "node");

  assert.deepEqual(requestsByLevel(usageBreakdown(filters, "difficulty")), { "2": 2, "7": 1, "not-classified": 2 });
  const plan = usageBreakdownPlan(filters, "difficulty");
  assert.ok(plan.some((step) => /SEARCH x USING INDEX/.test(step)), plan.join(" | "));
  assert.ok(!plan.some((step) => /^SCAN x\b/.test(step)), `the turn lookup must not scan the table: ${plan.join(" | ")}`);
});

test("the lookup stays indexed when a project has an alias, and still matches through it", () => {
  db.prepare("INSERT INTO project_aliases(alias_id, project_id) VALUES(?, ?)").run("old-project", "project");
  saveDifficulty(turn("easy", 2, 0, 9), "node");
  // Saved under the project's old id; its turn is saved under the current one.
  saveUsageEvent(event("under-alias", 3, { projectId: "old-project" }), "node");
  saveUsageEvent(event("current", 4), "node");
  saveUsageEvent(event("later", 40), "node");

  assert.deepEqual(requestsByLevel(usageBreakdown(filters, "difficulty")), { "2": 2, "not-classified": 1 });
  const plan = usageBreakdownPlan(filters, "difficulty");
  assert.ok(plan.some((step) => /SEARCH x USING INDEX usage_difficulty_session/.test(step)), plan.join(" | "));
  assert.ok(!plan.some((step) => /^SCAN x\b/.test(step)), `aliases must not bring the full scan back: ${plan.join(" | ")}`);
});

test("the ledger revision moves only when saved usage changes", () => {
  const start = usageLedgerRevision();
  saveUsageEvent(event("a", 1), "node");
  const afterEvent = usageLedgerRevision();
  assert.ok(afterEvent > start, "a new request is a change");
  saveUsageEvent(event("a", 1), "node");
  assert.equal(usageLedgerRevision(), afterEvent, "saving the same request again changes nothing");
  saveDifficulty(turn("easy", 2, 0, 9), "node");
  const afterTurn = usageLedgerRevision();
  assert.ok(afterTurn > afterEvent, "a classified turn regroups requests");
  saveDifficulty(turn("easy", 2, 0, 9), "node");
  assert.equal(usageLedgerRevision(), afterTurn);
});

// A conversation listed from another machine takes its usage by session. Without an index that
// begins with (project, session), each lookup read the project's whole history: on the
// homeserver 144 ms each, up to 50 per conversation list.
test("a read-only conversation's usage is looked up by its session, not by scanning the project", () => {
  for (let index = 0; index < 30; index += 1) saveUsageEvent(event(`other-${index}`, index % 60, { sessionId: `other-${index}`, conversationId: `other-${index}` }), "node");
  saveUsageEvent(event("mine-1", 1, { sessionId: "mine", conversationId: "mine-chat", input: 7 }), "node");
  saveUsageEvent(event("mine-2", 2, { sessionId: "mine", conversationId: "mine-chat", input: 3 }), "node");
  const plan = (db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM model_usage_events e WHERE 1=1 AND e.project_id IN (?) AND e.session_id=?").all("project", "mine") as Array<{ detail: string }>).map((row) => row.detail).join(" ");
  assert.match(plan, /COVERING INDEX usage_events_session_totals \(project_id=\? AND session_id=\?\)/, plan);
  const totals = usageTotals({ projectIds: ["project"], projectId: "project", sessionId: "mine" });
  assert.equal(totals.input, 10);
});

// Without ANALYZE statistics SQLite read a date window across all projects through the project
// index, every saved request: the home page's spend for today blocked the homeserver for 28 s.
test("a date window across every project is read by time, and counts only that window", () => {
  saveUsageEvent(event("before", 1), "node");
  saveUsageEvent(event("inside", 3), "node");
  saveUsageEvent(event("other-project", 4, { projectId: "other" }), "node");
  saveUsageEvent(event("after", 9), "node");
  const window = { projectIds: ["project", "other"], from: "2026-03-01T10:02:00.000Z", to: "2026-03-01T10:05:00.000Z" };

  const plan = usageBreakdownPlan(window, "day");
  assert.ok(plan.some((step) => /USING INDEX usage_events_time/.test(step)), plan.join(" | "));
  assert.equal(usageTotals(window).requests, 2);
  assert.equal(usageTotals({ ...window, projectIds: ["project"] }).requests, 1);
});

// Grouping a month by difficulty in one query froze a Mac's app for 7 s, every 20 s (2026-12-24).
test("a grouping read a day at a time has the same rows as one query", () => {
  const day = (index: number, time = "10:00:00.000Z") => `2026-03-0${index}T${time}`;
  saveDifficulty(turn("easy", 2, 0, 9), "node");
  saveDifficulty(turn("hard", 7, 10, 19, { occurredAt: day(3), startedAt: day(3), endedAt: day(3, "11:00:00.000Z") }), "node");
  for (const [id, occurredAt, overrides] of [
    ["first", day(1, "10:05:00.000Z"), {}], ["edge-before", day(1, "23:59:59.999Z"), { modelId: "other" }], ["edge", day(2, "00:00:00.000Z"), { apiCostUsd: null }],
    ["hard-turn", day(3, "10:30:00.000Z"), { projectId: "second" }], ["last", day(4, "23:59:59.999Z"), { modelId: "other", apiCostUsd: 3 }], ["outside", day(5, "00:00:00.000Z"), {}],
  ] as const) saveUsageEvent(event(id, 0, { occurredAt, ...overrides }), "node");
  const projects = { projectIds: ["project", "second"] };
  const month = { ...projects, from: day(1, "00:00:00.000Z"), to: day(5, "00:00:00.000Z") };

  assert.deepEqual(usageDayWindows(month).map(({ from, to }) => [from, to]), [1, 2, 3, 4].map((index) => [day(index, "00:00:00.000Z"), day(index + 1, "00:00:00.000Z")]));
  for (const filters of [month, projects, { ...projects, from: day(2) }, { ...projects, to: day(3) }]) for (const dimension of ["project", "classification", "difficulty", "model"] as const) {
    assert.ok(usageDayWindows(filters).length > 1);
    assert.deepEqual(mergeUsageBreakdowns(usageDayWindows(filters).map((window) => usageBreakdown(window, dimension))), usageBreakdown(filters, dimension), `${dimension} ${JSON.stringify(filters)}`);
  }
  // One project's requests are read through its own index, which every window would read in full again.
  assert.equal(usageDayWindows({ ...month, projectId: "project" }).length, 1);
  assert.equal(usageDayWindows({ projectIds: [] }).length > 0, true);
});
