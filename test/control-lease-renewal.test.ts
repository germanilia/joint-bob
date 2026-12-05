import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile("public/app/control-lease.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

type Call = { body: { action: string }; background?: boolean };

function element(): Record<string, unknown> {
  return {
    hidden: true, textContent: "", checked: false,
    addEventListener: () => undefined, querySelector: () => element(),
    classList: { toggle: () => undefined, contains: () => true },
  };
}

/** The real control lease over stubbed page parts; `renew` runs the renewal timer's callback once. */
function page() {
  const calls: Call[] = [];
  const errors: string[] = [];
  const warnings: unknown[] = [];
  let answer: () => Promise<unknown> = async () => ({ leased: true, keptOut: false });
  let renewal: () => Promise<void> = async () => undefined;
  const card = { projectId: "p1", conversationId: "c1" };
  const module = runInNewContext(`${source}\n({ takeControl })`, {
    api: async (_path: string, options: { body: string; background?: boolean }) => {
      calls.push({ body: JSON.parse(options.body), background: options.background });
      return answer();
    },
    toast: { error: (message: string) => { errors.push(message); } },
    console: { warn: (...args: unknown[]) => { warnings.push(args); } },
    state: { sessions: [{ id: "c1" }], activeSessionId: "c1", activeProjectId: "p1" },
    document: { querySelector: () => element(), addEventListener: () => undefined, body: element() },
    window: { addEventListener: () => undefined },
    setInterval: (callback: () => Promise<void>) => { renewal = callback; return 1; },
    clearInterval: () => undefined,
    registerCardAction: () => undefined, registerCardDecorator: () => undefined,
    openConversation: async () => undefined, closeConversationPopup: () => undefined,
    refreshControlCenter: async () => undefined, openAutoRespond: async () => undefined,
  });
  return {
    calls, errors, warnings,
    take: () => module.takeControl(card),
    renew: () => renewal(),
    answerWith: (next: () => Promise<unknown>) => { answer = next; },
  };
}

test("taking control is an ordinary write and each renewal is a background one", async () => {
  const lease = page();
  await lease.take();
  await lease.renew();
  assert.deepEqual(lease.calls.map(({ body, background }) => [body.action, background]), [["take", undefined], ["take", true]]);
});

test("a renewal the node did not answer is logged without a notice or an error report", async () => {
  const lease = page();
  await lease.take();
  lease.answerWith(async () => { throw new Error("Could not complete POST /api/control-center/lease: No response was received. Check your connection."); });
  await lease.renew();
  assert.deepEqual(lease.errors, []);
  assert.equal(lease.warnings.length, 1);
});
