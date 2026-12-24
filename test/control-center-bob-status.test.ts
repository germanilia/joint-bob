import assert from "node:assert/strict";
import test from "node:test";
import type { BoardCard } from "../src/control-center/board.js";
import { bobContext, type BobLiveStatus } from "../src/control-center/bob-context.js";

const card = (overrides: Partial<BoardCard>): BoardCard => ({
  projectId: "p", projectName: "Joint Bob", conversationId: "c", sessionId: "c", path: "/c", title: "UI work", column: "running",
  agentId: "claude", agentLabel: "Claude", agentModel: null, executionNodeId: null, updatedAt: null, turnRunning: true, backgroundRunning: false,
  summary: "Building Bob assistant", autoRespondActive: false, startedBy: "you", ...overrides,
});
const facts = { localNodeId: "mac", machineName: (id: string) => ({ server: "Homeserver" })[id] ?? "other", jointBobSource: null };

test("bobContext formats full live status snapshot across all subsystems within budget", () => {
  const liveStatus: BobLiveStatus = {
    nodes: [
      { name: "MacBook", local: true, online: true },
      { name: "Homeserver", local: false, online: false },
    ],
    tasks: [{ label: "npm run dev", status: "running", projectName: "Joint Bob" }],
    browsers: { nodeName: "MacBook", available: true, runningCount: 2 },
    automations: [{ name: "Daily digest", kind: "schedule", enabled: true, state: "succeeded" }],
    worktrees: [{ projectName: "Joint Bob", name: "bob-ui", prNumber: 42, prState: "open" }],
    assistants: [{ name: "Ops", purpose: "Tracks deploys" }],
    teams: [{ name: "Core", roles: ["reviewer", "tester"] }],
    alerts: ["Homeserver offline: 1 conversation cannot be reached"],
  };

  const text = bobContext([card({})], [{ id: "p", name: "Joint Bob", headlines: ["UI work"] }], facts, liveStatus);
  assert.match(text, /MacBook \(this machine\): online/);
  assert.match(text, /Homeserver: offline/);
  assert.match(text, /\[Joint Bob\] npm run dev \(running\)/);
  assert.match(text, /Browser sessions on MacBook: 2 running \(browser ready\)/);
  assert.match(text, /Daily digest \(schedule, enabled, succeeded\)/);
  assert.match(text, /\[Joint Bob\] bob-ui \(PR #42, open\)/);
  assert.match(text, /Ops: Tracks deploys/);
  assert.match(text, /Core \(reviewer, tester\)/);
  assert.match(text, /Homeserver offline: 1 conversation cannot be reached/);
  assert.ok(text.length <= 12_000);
});
