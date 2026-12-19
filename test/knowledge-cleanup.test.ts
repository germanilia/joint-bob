import assert from "node:assert/strict";
import test from "node:test";
import { buildRuleReport, type ScannedRule } from "../src/server/knowledge-cleanup.js";

const today = new Date("2026-12-19T12:00:00Z");
const rule = (id: string, fields: Partial<ScannedRule> = {}): ScannedRule => ({
  id, subject: "deploys", text: id, added: "2026-01-01", evidence: "", pinned: false, ...fields,
});

test("the configured window protects recently used and newly added rules", () => {
  const rules = [rule("used"), rule("old"), rule("new", { added: "2026-12-01" }), rule("pinned", { pinned: true }), rule("undated", { added: "" }), rule("unclear")];
  const used = new Map([["deploys/used", "2026-10-25T12:00:00Z"]]);
  const uncertain = new Set(["deploys/unclear"]);
  assert.deepEqual(buildRuleReport(rules, [], used, 90, true, today, uncertain).map(change => change.rule.id), ["old"]);
  assert.deepEqual(buildRuleReport(rules, [], used, 30, true, today, uncertain).map(change => change.rule.id), ["used", "old"]);
  assert.deepEqual(buildRuleReport(rules, [], used, 30, false, today), []);
});

test("a merge keeps a pinned duplicate and never nominates its target for removal", () => {
  const rules = [rule("first"), rule("pinned", { pinned: true }), rule("third")];
  const changes = buildRuleReport(rules, [["deploys/first", "deploys/pinned"], ["deploys/third", "deploys/first"], ["deploys/pinned", "deploys/pinned"]], new Map(), 90, true, today);
  assert.deepEqual(changes.map(change => [change.action, change.rule.id, change.target?.id]), [["merge", "first", "pinned"]]);
});
