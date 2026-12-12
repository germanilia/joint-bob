import assert from "node:assert/strict";
import test from "node:test";
import { clearUsageTotalsCache, conversationUsage, projectUsage, saveUsageEvent, upsertUsageInventory, usageDatabase, usageTotals } from "../src/usage-ledger.js";
import type { UsageEvent, UsageTotals } from "../src/usage-types.js";
import { counting } from "./perf-statement-counter.js";

// 2026-12-12: each new model call, and each changed catalogue row, threw away the totals of its project, and the project
// list read them again: every event payload of the project, eight fields each. The Mac's three 200,000-event projects were
// recomputed again and again, 1.6 s of every 30 s on its main thread. Totals now take each saved event's difference.

const db = usageDatabase();
let next = 0;
function event(projectId: string, conversationId: string, values: Partial<UsageEvent> = {}): UsageEvent {
  const id = values.id ?? `delta-${++next}`;
  return {
    id, projectId, conversationId, sessionId: conversationId, engine: "pi", provider: "test", modelId: "fixture", occurredAt: "2026-12-12T10:00:00.000Z", requestId: null,
    input: 100, output: 20, cacheRead: 1000, cacheWrite5m: 10, cacheWrite1h: 0, cacheWriteUnknown: 0, reasoning: 5,
    apiCostUsd: 0.5, pricing: null, usageStatus: "reported", difficultyLevel: null, difficultyConfidence: null, difficultyStatus: "not-classified", turnId: null,
    toolCalls: 2, toolErrors: 0, ...values,
  };
}
/** Statements that summed a scope's event payloads. */
const aggregates = (statements: string[]) => statements.filter((sql) => sql.includes("COUNT(*) requests")).length;
/** What reading the totals from the tables gives now. */
function fresh(read: () => UsageTotals): UsageTotals { clearUsageTotalsCache(); return read(); }
function cleanup(projectId: string): void {
  db.prepare("DELETE FROM model_usage_events WHERE project_id=?").run(projectId);
  db.prepare("DELETE FROM usage_inventory WHERE project_id=?").run(projectId);
  clearUsageTotalsCache();
}

test("a saved model call is added to the kept totals of its project and conversation without reading the events again", (t) => {
  const project = "delta-project";
  t.after(() => cleanup(project));
  saveUsageEvent(event(project, "a"), "node");
  saveUsageEvent(event(project, "b", { apiCostUsd: null, usageStatus: "missing", input: null, output: null, cacheRead: null }), "node");
  projectUsage(project); conversationUsage(project, "a"); conversationUsage(project, "b");

  const saved = counting(() => {
    saveUsageEvent(event(project, "a", { apiCostUsd: 1.25, input: 7, toolCalls: 3, toolErrors: 1 }), "node");
    saveUsageEvent(event(project, "c", { apiCostUsd: null }), "node");
    return [projectUsage(project), conversationUsage(project, "a"), conversationUsage(project, "b")];
  });
  assert.equal(aggregates(saved.statements), 0, saved.statements.join("\n"));
  const [byProject, a, b] = saved.result;
  assert.equal(byProject.requests, 4);
  assert.equal(byProject.apiCostUsd, 1.75);
  assert.deepEqual(byProject, fresh(() => projectUsage(project)));
  assert.deepEqual(a, fresh(() => conversationUsage(project, "a")));
  assert.deepEqual(b, fresh(() => conversationUsage(project, "b")));
});

test("a better copy of a saved model call replaces its share of the totals", (t) => {
  const project = "delta-upgrade";
  t.after(() => cleanup(project));
  saveUsageEvent(event(project, "a", { id: "upgraded", apiCostUsd: null, usageStatus: "missing", input: null, output: null, cacheRead: null, toolCalls: 1 }), "node");
  saveUsageEvent(event(project, "a"), "node");
  const before = projectUsage(project);
  assert.equal(before.missingRequests, 1);

  const upgraded = counting(() => { saveUsageEvent(event(project, "a", { id: "upgraded", apiCostUsd: 2, toolCalls: 4 }), "node"); return projectUsage(project); });
  assert.equal(aggregates(upgraded.statements), 0, upgraded.statements.join("\n"));
  assert.equal(upgraded.result.requests, 2, "the same call is not counted twice");
  assert.equal(upgraded.result.missingRequests, 0);
  assert.equal(upgraded.result.apiCostUsd, 2.5);
  assert.deepEqual(upgraded.result, fresh(() => projectUsage(project)));
});

test("a model call of another project leaves the kept totals as they are", (t) => {
  t.after(() => { cleanup("delta-mine"); cleanup("delta-other"); });
  saveUsageEvent(event("delta-mine", "a"), "node");
  const mine = projectUsage("delta-mine");
  const other = counting(() => { saveUsageEvent(event("delta-other", "a", { apiCostUsd: 9 }), "node"); return projectUsage("delta-mine"); });
  assert.equal(aggregates(other.statements), 0);
  assert.deepEqual(other.result, mine);
});

test("a catalogue change recounts the sessions without usage, not the model calls", (t) => {
  const project = "delta-catalogue";
  t.after(() => cleanup(project));
  saveUsageEvent(event(project, "a"), "node");
  assert.equal(projectUsage(project).unavailableSessions, 0);
  const catalogued = counting(() => {
    upsertUsageInventory({ projectId: project, conversationId: "a", sessionId: "kiro-run", engine: "kiro", title: "Kiro run", classification: null, usageStatus: "unavailable" });
    return projectUsage(project);
  });
  assert.equal(aggregates(catalogued.statements), 0, catalogued.statements.join("\n"));
  assert.equal(catalogued.result.unavailableSessions, 1);
  assert.equal(catalogued.result.partial, true);
  assert.deepEqual(catalogued.result, fresh(() => projectUsage(project)));
});

test("totals filtered by what a model call carries in its payload are read again after a change", (t) => {
  const project = "delta-filtered";
  t.after(() => cleanup(project));
  saveUsageEvent(event(project, "a"), "node");
  const filters = { projectIds: [project], provider: "test" };
  assert.equal(usageTotals(filters).requests, 1);
  const changed = counting(() => { saveUsageEvent(event(project, "a", { provider: "other" }), "node"); saveUsageEvent(event(project, "a"), "node"); return usageTotals(filters); });
  assert.equal(aggregates(changed.statements), 1);
  assert.equal(changed.result.requests, 2);
});

test("kept totals are read from the table again once they are ten minutes old", (t) => {
  const project = "delta-old";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-12T10:00:00.000Z") });
  t.after(() => cleanup(project));
  saveUsageEvent(event(project, "a"), "node");
  projectUsage(project);
  t.mock.timers.tick(9 * 60_000);
  assert.equal(aggregates(counting(() => { saveUsageEvent(event(project, "a"), "node"); return projectUsage(project); }).statements), 0);
  t.mock.timers.tick(2 * 60_000);
  const old = counting(() => { saveUsageEvent(event(project, "a"), "node"); return projectUsage(project); });
  assert.equal(aggregates(old.statements), 1);
  assert.equal(old.result.requests, 3);
});
