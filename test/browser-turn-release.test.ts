// A team member's task gives its browser logins back when it ends, and its tasks take turns with one login.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { BrowserRuntime } from "../src/browser-runtime.js";
import { addPersonalAssistantTopic, savePersonalAssistant } from "../src/personal-assistants.js";

function mockChrome(t: TestContext, failures: { launch?: (directory: string) => boolean; import?: boolean; startupPage?: boolean } = {}) {
  const launches: Array<{ directory: string; options: any; context: any; imports: unknown[] }> = [];
  t.mock.method(chromium, "launch", async () => { throw new Error("Ephemeral launch forbidden"); });
  t.mock.method(chromium, "launchPersistentContext", async (directory: string, options: any) => {
    if (failures.launch?.(directory)) throw new Error("Simulated profile lock failure");
    const pages: any[] = [];
    const imports: unknown[] = [];
    let closed = false;
    const context = Object.assign(new EventEmitter(), {
      setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, pages: () => pages,
      newCDPSession: async () => Object.assign(new EventEmitter(), { detach: async () => {}, send: async () => {} }),
      setStorageState: async (state: unknown) => { if (failures.import) throw new Error("Simulated import failure: sensitive-storage-fixture"); imports.push(state); },
      newPage: async () => {
        if (closed) throw new Error("Persistent context closed after last page");
        let url = "about:blank";
        const page = Object.assign(new EventEmitter(), {
          url: () => url, title: async () => url, bringToFront: async () => {}, evaluate: async () => null, isClosed: () => false,
          mainFrame: () => page,
          goto: async (next: string) => { url = next; page.emit("framenavigated", page); },
          close: async () => {
            pages.splice(pages.indexOf(page), 1); page.emit("close");
            if (failures.startupPage && !pages.length) { closed = true; context.emit("close"); }
          },
        });
        pages.push(page); context.emit("page", page); return page;
      },
      close: async () => { for (const page of [...pages]) await page.close(); context.emit("close"); },
    });
    if (failures.startupPage) await context.newPage();
    launches.push({ directory, options, context, imports });
    return context;
  });
  return launches;
}

async function twoTasks(t: TestContext) {
  mockChrome(t);
  const runtime = new BrowserRuntime({ capability: async () => ({ supported: true, available: true, executable: process.execPath, reason: null }) });
  t.after(() => runtime.close());
  const projectId = randomUUID(), first = randomUUID(), second = randomUUID(), appNodeId = randomUUID();
  const assistant = await savePersonalAssistant("owner", { projectId, engine: "pi", sessionId: randomUUID(), name: "Mail", instructions: "" });
  for (const sessionId of [first, second]) await addPersonalAssistantTopic("owner", assistant.id, { projectId, engine: "pi", sessionId, source: false });
  const start = (conversationId: string, profileId?: string) => runtime.create({ projectId, engine: "pi", conversationId, appNodeId, ...(profileId ? { profileId } : { profileName: `Mail ${projectId}` }) });
  const share = (profileId: string) => runtime.grantProfileAccess(profileId, { scope: "conversation", projectId, conversationId: second }, appNodeId);
  const internals = runtime as unknown as { sessions: Map<string, { lastActivityAt: number; human: string | null }> };
  return { runtime, projectId, first, second, start, share, internals };
}

test("a task's browser is closed when the task ends, and the next task opens the same login", async (t) => {
  const { runtime, projectId, first, second, start, share } = await twoTasks(t);
  const opened = await runtime.holdForTurn(projectId, first, () => start(first));
  assert.equal((await runtime.get(opened.id)).state, "closed");
  share(opened.profileId!);
  assert.equal((await start(second, opened.profileId)).state, "running");
});

test("a browser a person has taken over stays open after the task", async (t) => {
  const { runtime, projectId, first, start, internals } = await twoTasks(t);
  const opened = await runtime.holdForTurn(projectId, first, async () => {
    const view = await start(first);
    internals.sessions.get(view.id)!.human = "viewer";
    return view;
  });
  assert.equal((await runtime.get(opened.id)).state, "running");
});

test("another task of the same member waits for a running task instead of taking its browser", async (t) => {
  const { runtime, projectId, first, second, start, share, internals } = await twoTasks(t);
  let finish!: () => void;
  const working = new Promise<void>((resolve) => { finish = resolve; });
  let opened!: Awaited<ReturnType<typeof start>>;
  let ready!: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; });
  const task = runtime.holdForTurn(projectId, first, async () => { opened = await start(first); ready(); await working; });
  await started;
  share(opened.profileId!);
  // Quiet for a long while: only the running task keeps it.
  internals.sessions.get(opened.id)!.lastActivityAt = 0;
  let taken = false;
  const waiting = start(second, opened.profileId).then((view) => { taken = true; return view; });
  await delay(1_500);
  assert.equal(taken, false);
  assert.equal((await runtime.get(opened.id)).state, "running");
  finish();
  await task;
  assert.equal((await waiting).state, "running");
});
