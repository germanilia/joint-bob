import assert from "node:assert/strict";
import test from "node:test";
import { teamTurnNeedsSignIn, teamTurnStoppedForUpdate } from "../src/assistant-teams/turn-failure.js";

// fix: "Team developer turn failed Error: Google Antigravity is not signed in on this node." (joint-bob-contigos 2.366.23, 2026-12-09).
// A signed-out harness on the host is the person's to fix, so the team turn logs a warning instead of an error report.
test("a team turn stopped by a signed-out harness is recognised as a sign-in problem", () => {
  assert.ok(teamTurnNeedsSignIn(new Error("Google Antigravity is not signed in on this node. Open Settings > Harnesses > Google Antigravity and sign in with Google.")));
  assert.ok(teamTurnNeedsSignIn(new Error("Google Antigravity profile Work is not signed in on this node. Open Settings > Connections and sign in to that profile.")));
  assert.ok(teamTurnNeedsSignIn(new Error("Sign in to Antigravity profile Work on this node. No other account was used.")));
  assert.ok(teamTurnNeedsSignIn(new Error("Claude is not signed in on this node")));
  assert.equal(teamTurnNeedsSignIn(new Error("Assignment is not executable")), false);
  assert.equal(teamTurnNeedsSignIn("not signed in on this node"), false);
});

// fix: "Team chief turn failed Error: Joint Bob stopped Claude to install an update" (joint-bob-contigos 2.369.2, 2026-12-12).
test("a team turn the host stopped to install an update is recognised as an update stop", () => {
  assert.ok(teamTurnStoppedForUpdate(new Error("Joint Bob stopped Claude to install an update")));
  assert.equal(teamTurnStoppedForUpdate(new Error("Assistant response could not be confirmed")), false);
  assert.equal(teamTurnStoppedForUpdate("Joint Bob stopped Claude to install an update"), false);
});
