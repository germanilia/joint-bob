import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { changedRelayedProjects } from "../src/server/twin-relay.js";

// 2026-12-12: a twin sends its whole list of passed-on projects whenever any of it changes, and each request cleared
// every accepted project's conversation cache (18 on the Mac), so their next listings read every transcript again.
test("a twin passing on the same projects again clears only the ones that changed", () => {
  const sender = randomUUID(), other = randomUUID();
  const project = (id: string, name: string) => ({ id, ownerNodeId: "owner", metadata: { name }, locations: [] });
  const first = [project("a", "A"), project("b", "B"), project("c", "C")];
  assert.deepEqual(changedRelayedProjects(sender, first, ["a", "b", "c", "a"]), ["a", "b", "c"], "the first time, each once");
  assert.deepEqual(changedRelayedProjects(sender, first, ["a", "b", "c"]), [], "the same list again");
  const second = [project("a", "A"), project("b", "B renamed"), project("c", "C")];
  assert.deepEqual(changedRelayedProjects(sender, second, ["a", "b", "c"]), ["b"]);
  assert.deepEqual(changedRelayedProjects(other, second, ["a"]), ["a"], "another twin's list is its own");
  assert.deepEqual(changedRelayedProjects(sender, second, ["a", "d"]), ["d"], "an accepted id the list does not describe is cleared");
});
