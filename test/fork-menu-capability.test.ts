import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

// Runs the browser's own menu builders without a browser: the conversation menu (`sessionMenuItems`) and the
// Inbox row menu's entries (`SESSION_ACTIONS`). Helpers they call that do not decide these entries are stubbed.
const source = readFileSync(new URL("../public/app/session-list.js", import.meta.url), "utf8");
const extract = (pattern: RegExp): string => {
  const found = source.match(pattern);
  assert.ok(found, `${pattern} not found in session-list.js`);
  return found[0];
};
const code = [
  extract(/function agentsCanFork\(engines\) \{[\s\S]*?\n\}/),
  extract(/function cardCanFork\(card\) \{[\s\S]*?\n\}/),
  extract(/function sessionMenuItems\(session, sessionActive\) \{[\s\S]*?\n\}/),
  extract(/const SESSION_ACTIONS = \[[\s\S]*?\n\];/),
  "this.sessionMenuItems = sessionMenuItems; this.SESSION_ACTIONS = SESSION_ACTIONS;",
].join("\n");

const harnesses = [{ id: "claude", forks: true }, { id: "pi", forks: true }, { id: "antigravity", forks: false }];
const known: Record<string, unknown> = {
  state: { harnesses, activeProjectId: "project" },
  sessionEngine: (session: { harnessId: string }) => session.harnessId,
  runnerRefusesThisMachine: () => false,
};
// Any other free name the builders mention resolves to a no-op function.
const context = vm.createContext(new Proxy(known, {
  has: () => true,
  get: (target, name) => (name in target ? target[name as string] : name === Symbol.unscopables ? undefined : () => undefined),
}));
vm.runInContext(code, context);
const menu = context.sessionMenuItems as (session: object, active: boolean) => Array<{ testid: string }>;
const inbox = context.SESSION_ACTIONS as Array<{ id: string; when?: (card: object) => boolean }>;

const forkEntries = ["session-fork-button", "session-transfer-button"];
const menuTestids = (session: object) => menu(session, true).map(({ testid }) => testid);
const inboxIds = (card: object) => inbox.filter((action) => !action.when || action.when(card)).map(({ id }) => id);

test("the conversation menu offers Fork and Move or copy only when every segment's agent can fork", () => {
  for (const session of [{ id: "a", harnessId: "claude" }, { id: "b", harnessId: "pi", segments: [{ engine: "claude" }, { engine: "pi" }] }]) {
    for (const testid of forkEntries) assert.ok(menuTestids(session).includes(testid), `${testid} missing for ${JSON.stringify(session)}`);
  }
  for (const session of [{ id: "c", harnessId: "antigravity" }, { id: "d", harnessId: "claude", segments: [{ engine: "antigravity" }, { engine: "claude" }] }]) {
    const testids = menuTestids(session);
    for (const testid of forkEntries) assert.ok(!testids.includes(testid), `${testid} offered for ${JSON.stringify(session)}`);
    assert.ok(testids.includes("session-rename-button"), "the rest of the menu stays");
  }
});

test("the Inbox row menu offers Fork and Move or copy only when the card's agents can fork", () => {
  for (const card of [{ harnessId: "claude" }, { harnessId: "pi", pinEngine: "claude" }]) {
    assert.ok(["fork", "transfer"].every((id) => inboxIds(card).includes(id)), `missing for ${JSON.stringify(card)}`);
  }
  for (const card of [{ harnessId: "antigravity" }, { harnessId: "claude", pinEngine: "antigravity" }, { harnessId: "antigravity", pinEngine: "claude" }]) {
    const ids = inboxIds(card);
    assert.ok(!ids.includes("fork") && !ids.includes("transfer"), `offered for ${JSON.stringify(card)}`);
    assert.ok(ids.includes("rename") && ids.includes("delete"), "the rest of the menu stays");
  }
});
