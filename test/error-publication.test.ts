import assert from "node:assert/strict";
import test from "node:test";
import { listErrorDestinations, manualError, publishOccurrence, recordSystemError, recentSystemErrors, saveErrorDestination, saveErrorDefaults, renderErrorMessage, type PublishableError } from "../src/error-publication.js";
import { listTurnFailures, recordTurnFailure, withTurnFailures } from "../src/turn-failures.js";

const occurrence: PublishableError = {
  id: "one", scope: "conversation", cause: "provider", summary: "Model rate limit reached", at: "2026-12-03T11:30:00.000Z",
  node: "Example", version: "1.0.0", source: "pi",
};

test("manual captures distinguish scope from cause and strip sensitive diagnostic context", () => {
  const event = manualError("conversation", "turn", "429 Too Many Requests for https://example.com/api?token=hidden at /Users/jane/projects/key.txt\n    at stack", occurrence.at);
  assert.equal(event.cause, "provider");
  assert.equal(event.scope, "conversation");
  assert.doesNotMatch(event.summary, /token=|hidden|\/Users\/|stack/);
  recordSystemError("backend", "Database write lock not obtained");
  assert.equal(recentSystemErrors()[0].cause, "infrastructure");
  assert.equal(recentSystemErrors()[0].scope, "system");
});

test("turn failures expose the same publication identity live and on reopen", () => {
  const failure = recordTurnFailure("pi", "fixture-turn", "429 Too Many Requests", occurrence.at);
  assert.equal(recordTurnFailure("pi", "fixture-turn", failure.error, occurrence.at).id, failure.id);
  const failures = listTurnFailures("pi", "fixture-turn");
  assert.equal(failures.length, 1);
  assert.equal(withTurnFailures([], failures, "pi", "fixture-turn")[0].turnFailure?.id, failure.id);
});

test("destinations are named, credentials are write-only, and defaults are per scope", () => {
  const teams = saveErrorDestination({ type: "teams", name: "Engineering alerts", label: "Engineering / AI alerts", url: "https://workflow.example.com/trigger?sig=fake-signature" });
  const visible = listErrorDestinations();
  assert.equal(visible.destinations.find(entry => entry.id === teams.id)?.label, "Engineering / AI alerts");
  assert.doesNotMatch(JSON.stringify(visible), /trigger|fake-signature/);
  assert.equal(saveErrorDefaults({ conversation: teams.id, system: null }).defaults.conversation, teams.id);
  assert.throws(() => saveErrorDestination({ type: "slack", name: "Local", url: "http://localhost:1234" }), /HTTPS/);
});

test("Teams and Slack are rendered in their own formats without interpreting alert content as mentions", () => {
  const report = { ...occurrence, summary: "<!channel> **failure**" };
  const teams = JSON.stringify(renderErrorMessage("teams", report));
  assert.match(teams, /application\/vnd\.microsoft\.card\.adaptive/);
  const slack = JSON.stringify(renderErrorMessage("slack", report));
  assert.match(slack, /plain_text/);
  assert.match(slack, /&lt;!channel&gt;/);
  assert.equal(renderErrorMessage("custom", report).summary, report.summary);
});

test("explicit publishing deduplicates per occurrence and destination, not per message", async () => {
  let sends = 0;
  const send = async () => { sends++; };
  const actual = await Promise.all([publishOccurrence(occurrence, "fixture-a", send), publishOccurrence(occurrence, "fixture-a", send)]);
  assert.ok(actual.includes("accepted"));
  assert.equal(sends, 1);
  assert.equal(await publishOccurrence(occurrence, "fixture-a", send), "accepted");
  await publishOccurrence(occurrence, "fixture-b", send);
  await publishOccurrence({ ...occurrence, id: "two" }, "fixture-a", send);
  assert.equal(sends, 3);
  assert.equal(await publishOccurrence(occurrence, "fixture-uncertain", async () => { throw new Error("timed out"); }), "uncertain");
  assert.equal(await publishOccurrence(occurrence, "fixture-uncertain", send), "uncertain");
  assert.equal(sends, 3);
});
