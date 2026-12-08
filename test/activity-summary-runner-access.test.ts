// A conversation whose machine refuses runs from this one opens read-only, and that machine
// refuses to write summaries for it (test/harness-attach-race.test.ts). The page must not ask:
// each refused ask came back as an error and a backend error report.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile("public/app/activity-panel.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

/** Any DOM object: properties read as further stubs, writes stick, and listeners can be fired. */
function stub(): any {
  const values = new Map<PropertyKey, unknown>();
  const listeners = new Map<string, (event: unknown) => void>();
  return new Proxy(function () {}, {
    get(_target, key) {
      if (key === "addEventListener") return (type: string, listener: (event: unknown) => void) => listeners.set(type, listener);
      if (key === "fire") return (type: string) => listeners.get(type)!({});
      if (key === "then") return undefined;
      if (key === Symbol.toPrimitive) return () => 0;
      if (!values.has(key)) values.set(key, stub());
      return values.get(key);
    },
    set(_target, key, value) { values.set(key, value); return true; },
    apply: () => stub(),
    construct: () => stub(),
  });
}

/** The real activity panel module, already open (it starts closed), on a conversation that opened for the given reason. */
function panel(readOnlyReason: string | null, api: (path: string, options?: any) => Promise<unknown> = () => new Promise(() => {})) {
  const sent: string[] = [];
  const elements = stub();
  const window = stub();
  window.innerWidth = 2000;
  const state = {
    activeConversationId: "c1", activeConversationProjectId: "p1", activeSessionId: "s1", conversationReadOnlyReason: readOnlyReason,
    sessions: [{ id: "s1", worktree: { id: "w1" } }], socket: { readyState: 1, send: (message: string) => sent.push(message) },
  };
  const module = runInNewContext(`${source}\n({ activityReady, activityProgressed, setActivityPanelOpen })`, {
    window, document: stub(), elements, state, localStorage: stub(), console: { warn: () => {} },
    api, toast: stub(), renderMarkdown: stub(), formatDateTime: () => "", formatDuration: () => "", isNodeAdmin: () => false,
    MutationObserver: stub(), ResizeObserver: stub(), WebSocket: { OPEN: 1 }, CustomEvent: class {}, URLSearchParams,
  });
  // Not remembered as the person's choice, so opening it here asks for nothing.
  module.setActivityPanelOpen(true, false);
  const summaryRequests = () => sent.filter((message) => JSON.parse(message).type === "refreshDigest").length;
  return { ...module, elements, summaryRequests };
}

test("a machine that refuses runs from this one is never asked to write a summary", () => {
  const refused = panel("runnerAccess");
  refused.activityReady({ summaryPolicy: { updates: "panel" }, digest: null });
  refused.activityProgressed();
  refused.setActivityPanelOpen(false);
  refused.setActivityPanelOpen(true);
  refused.elements.activitySummaryRefreshButton.fire("click");
  assert.equal(refused.summaryRequests(), 0);
  assert.equal(refused.elements.activitySummaryRefreshButton.hidden, true, "no Write summary button it would refuse");
});

test("a conversation this machine may run still asks for its summary", () => {
  const allowed = panel(null);
  allowed.activityReady({ summaryPolicy: { updates: "panel" }, digest: null });
  allowed.activityProgressed();
  allowed.setActivityPanelOpen(false);
  allowed.setActivityPanelOpen(true);
  allowed.elements.activitySummaryRefreshButton.fire("click");
  assert.equal(allowed.summaryRequests(), 4);
  assert.equal(allowed.elements.activitySummaryRefreshButton.hidden, false);
});

// A cleaned-up run removes its worktree while the conversation is still open; the instructions
// read then answers 404 "Worktree is not available on this node", or 503 when the conversation's
// machine is away. The panel says so itself.
test("a removed worktree's instructions read is handled in the panel, without an error report", async () => {
  const reads: { path: string; options?: { quietStatuses?: number[] } }[] = [];
  const opened = panel(null, async (path, options) => {
    reads.push({ path, options });
    if (path.startsWith("/api/projects/")) throw Object.assign(new Error("Worktree is not available on this node"), { status: 404 });
    return { content: "", version: "absent" };
  });
  opened.activityReady({ summaryPolicy: { updates: "manual" }, digest: null });
  await new Promise((resolve) => setImmediate(resolve));
  const project = reads.find((read) => read.path === "/api/projects/p1/instructions/content?worktreeId=w1");
  assert.deepEqual(Array.from(project!.options!.quietStatuses!), [404, 503], "a machine that is away answers 503");
  assert.equal(reads.find((read) => read.path === "/api/instructions/global/content")?.options, undefined, "a failed global read still reports");
  assert.equal(opened.elements.activityInstructionsStatus.textContent, "Could not read all instructions");
});
