import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import path from "node:path";
import { chromium } from "playwright-core";
import { BrowserRuntime } from "../src/browser-runtime.js";
import { BrowserStore } from "../src/browser-store.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import { browserLoginDetectionScript } from "../src/browser-login-detection.js";
import { waitForAssertion } from "./async-assertion.js";
import { openNodeDatabase } from "../src/node-database.js";

const agent = { kind: "agent" } as const;
const human = (id: string) => ({ kind: "human" as const, id });
const deferred = <T = void>() => { let resolve!: (value: T | PromiseLike<T>) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

type MockPage = EventEmitter & {
  url(): string; title(): Promise<string>; mainFrame(): object; goto(url: string): Promise<void>;
  keyboard: { insertText(text: string): Promise<void>; press(key: string): Promise<void> };
  mouse: { click(): Promise<void>; wheel(): Promise<void> }; locator(selector: string): any;
  evaluate(expression: string): Promise<unknown>; close(): Promise<void>;
  setUrl(url: string, emit?: boolean): void; visible: Map<string, boolean>; calls: Record<string, number>;
  detectionResult: "credentials" | "challenge" | null;
  detectionError: Error | null;
  detectionGate: null | { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> };
  visibilityGate: null | { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> };
  evaluateGate: null | { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> };
};

function fixture(t: TestContext) {
  const pages: MockPage[] = [];
  const contexts: EventEmitter[] = [];
  const makePage = (): MockPage => {
    let url = "about:blank";
    const frame = {};
    const visible = new Map<string, boolean>();
    const calls: Record<string, number> = { goto: 0, text: 0, key: 0, evaluate: 0, close: 0 };
    const page = Object.assign(new EventEmitter(), {
      url: () => url, title: async () => "", mainFrame: () => frame, visible, calls, detectionResult: null as MockPage["detectionResult"], detectionError: null as MockPage["detectionError"],
      detectionGate: null as MockPage["detectionGate"], visibilityGate: null as MockPage["visibilityGate"], evaluateGate: null as MockPage["evaluateGate"],
      setUrl(next: string, emit = true) { url = next; if (emit) page.emit("framenavigated", frame); },
      async goto(next: string) { calls.goto++; page.setUrl(next); },
      keyboard: { async insertText(_text: string) { calls.text++; }, async press(_key: string) { calls.key++; } },
      mouse: { async click() {}, async wheel() {} },
      locator(selector: string) {
        const item = { async isVisible() { if (page.visibilityGate) { page.visibilityGate.entered.resolve(); await page.visibilityGate.release.promise; } return visible.get(selector) ?? false; } };
        return { filter: () => ({ first: () => item }), first: () => item, ariaSnapshot: async () => "", waitFor: async () => {} };
      },
      async evaluate(expression: string) { if (expression === browserLoginDetectionScript) { if (page.detectionError) throw page.detectionError; const result = page.detectionResult; if (page.detectionGate) { page.detectionGate.entered.resolve(); await page.detectionGate.release.promise; } return result; } calls.evaluate++; if (page.evaluateGate) { page.evaluateGate.entered.resolve(); await page.evaluateGate.release.promise; } return true; },
      async close() { calls.close++; page.emit("close"); },
      bringToFront: async () => {}, waitForFunction: async () => true, screenshot: async () => Buffer.from(""),
    });
    pages.push(page);
    return page;
  };
  t.mock.method(chromium, "launchPersistentContext", async () => {
    const context = Object.assign(new EventEmitter(), {
      setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, pages: () => [],
      async newPage() { const page = makePage(); context.emit("page", page); return page; },
      async close() { context.emit("close"); }, setStorageState: async () => {},
    });
    contexts.push(context);
    return context as never;
  });
  const runtime = () => new BrowserRuntime({ capability: async () => ({ supported: true, available: true, executable: process.execPath, reason: null }) });
  return { runtime, pages, contexts };
}

const start = (name = randomUUID()) => ({ projectId: `login-${name}`, engine: "pi" as const, conversationId: randomUUID(), appNodeId: randomUUID(), profileName: name, url: "https://mail.google.com" });
const request = { action: "requestLogin" as const, expectedOrigin: "https://mail.google.com", readySelector: "#ready", loginSelector: "#login", label: "Mail login" };

async function controlledPending(runtime: BrowserRuntime, page: MockPage, id: string) {
  const pending = await runtime.execute(id, request, agent) as any;
  await runtime.execute(id, { action: "takeControl", force: true }, human("owner"));
  page.setUrl("https://mail.google.com/inbox");
  return pending.loginRequest as { id: string };
}

async function cleanup(runtime: BrowserRuntime, id: string, owner = "owner") {
  try { await runtime.execute(id, { action: "takeControl", force: true }, human(owner)); await runtime.execute(id, { action: "close" }, human(owner)); } catch {}
  await runtime.close();
}

test("skipLoginPause skips ordinary login but still pauses on challenges", async t => {
  const f = fixture(t), runtime = f.runtime();
  const session = await runtime.create({ ...start(), skipLoginPause: true });
  const page = f.pages.at(-1)!;
  try {
    page.detectionResult = "credentials";
    page.setUrl("https://accounts.google.com/v3/signin");
    await runtime.get(session.id);
    await (runtime as any).sessions.get(session.id).loginDetection;
    assert.equal((await runtime.get(session.id)).loginRequest, null);
    await runtime.execute(session.id, { action: "snapshot" }, agent);
    page.detectionResult = "challenge";
    page.setUrl("https://accounts.google.com/challenge");
    await waitForAssertion(async () => assert.ok((await runtime.get(session.id)).loginRequest));
    await assert.rejects(runtime.execute(session.id, { action: "snapshot" }, agent), /login required|paused/i);
    await runtime.create({ ...start(), projectId: session.projectId, conversationId: session.conversationId, profileName: undefined, profileId: session.profileId, skipLoginPause: true });
    await assert.rejects(runtime.execute(session.id, { action: "snapshot" }, agent), /login required|paused/i);
  } finally { await cleanup(runtime, session.id); }
});

test("skipLoginPause handles arbitrary login forms without overriding human control", async t => {
  const f = fixture(t), runtime = f.runtime();
  const args = { ...start(), url: "https://login.example.test", skipLoginPause: true };
  const session = await runtime.create(args), page = f.pages.at(-1)!;
  try {
    page.detectionResult = "credentials";
    page.setUrl("https://login.example.test/sign-in");
    await runtime.get(session.id);
    await (runtime as any).sessions.get(session.id).loginDetection;
    assert.equal((await runtime.get(session.id)).loginRequest, null);
    await runtime.execute(session.id, { action: "takeControl" }, human("owner"));
    const resume = { ...args, profileName: undefined, profileId: session.profileId };
    await runtime.create(resume);
    await assert.rejects(runtime.execute(session.id, { action: "text", text: "blocked" }, agent), /human control/i);
    await runtime.execute(session.id, { action: "resumeAgent" }, human("owner"));
    await runtime.create({ ...resume, skipLoginPause: false });
    await waitForAssertion(async () => assert.ok((await runtime.get(session.id)).loginRequest));
  } finally { await cleanup(runtime, session.id); }
});

test("Gmail sign-in navigation automatically persists and pauses login", async t => {
  const f = fixture(t), runtime = f.runtime();
  const session = await runtime.create(start());
  try {
    f.pages.at(-1)!.setUrl("https://accounts.google.com/v3/signin");
    const paused = await runtime.get(session.id);
    assert.equal(paused.loginRequest?.expectedOrigin, "https://mail.google.com");
    await assert.rejects(runtime.execute(session.id, { action: "snapshot" }, agent), /login required|paused/i);
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("automatic login labels are bounded while preserving the exact origin", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  const hostname = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.example`;
  const origin = `https://${hostname}`;
  try {
    page.detectionResult = "credentials"; page.setUrl(`${origin}/login`);
    const paused = await waitForAssertion(async () => { const view = await runtime.get(session.id); assert.ok(view.loginRequest); return view; });
    assert.equal(paused.loginRequest!.expectedOrigin, origin);
    assert.equal(paused.loginRequest!.label.length, 80);
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("login detection on a crashed tab is not logged as an error, and other failures still are", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create({ ...start(), url: "https://login.example.test" }); const page = f.pages.at(-1)!;
  const logged = t.mock.method(console, "error", () => {});
  const failures = () => logged.mock.calls.filter(call => call.arguments[0] === "Browser login detection failed").length;
  const detect = async (error: string) => {
    page.detectionError = new Error(error);
    await runtime.get(session.id);
    await (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(session.id)!.loginDetection;
  };
  try {
    page.setUrl("https://login.example.test/sign-in");
    await detect("page.evaluate: Target crashed ");
    await detect("page.evaluate: Target crashed ");
    assert.equal(failures(), 0);
    await detect("page.evaluate: TypeError: unexpected page state");
    assert.equal(failures(), 1);
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("stale automatic login detection is discarded after a silent URL change", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create({ ...start(), url: "https://login.example.test" }); const page = f.pages.at(-1)!;
  const gate = { entered: deferred(), release: deferred() }; let probe: Promise<void> | undefined;
  try {
    page.detectionResult = "credentials"; page.detectionGate = gate; page.setUrl("https://login.example.test/sign-in");
    void runtime.get(session.id); await gate.entered.promise;
    probe = (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(session.id)!.loginDetection!;
    page.setUrl("https://login.example.test/elsewhere", false); page.detectionResult = null; gate.release.resolve(); await probe;
    assert.equal((await runtime.get(session.id)).loginRequest, null);
  } finally { gate.release.resolve(); await probe?.catch(() => {}); await cleanup(runtime, session.id, "cleanup"); }
});

test("stale automatic login detection is discarded after same-URL navigation", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create({ ...start(), url: "https://login.example.test" }); const page = f.pages.at(-1)!;
  const gate = { entered: deferred(), release: deferred() }; let probe: Promise<void> | undefined;
  try {
    page.detectionResult = "credentials"; page.detectionGate = gate; page.setUrl("https://login.example.test/sign-in");
    void runtime.get(session.id); await gate.entered.promise;
    probe = (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(session.id)!.loginDetection!;
    page.setUrl("https://login.example.test/sign-in"); page.detectionResult = null; gate.release.resolve(); await probe;
    assert.equal((await runtime.get(session.id)).loginRequest, null);
  } finally { gate.release.resolve(); await probe?.catch(() => {}); await cleanup(runtime, session.id, "cleanup"); }
});

test("stale automatic login detection is discarded after credential policy changes", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create({ ...start(), url: "https://login.example.test" }); const page = f.pages.at(-1)!;
  const gate = { entered: deferred(), release: deferred() }; let probe: Promise<void> | undefined;
  try {
    page.detectionResult = "credentials"; page.detectionGate = gate; page.setUrl("https://login.example.test/sign-in");
    void runtime.get(session.id); await gate.entered.promise;
    probe = (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(session.id)!.loginDetection!;
    await runtime.execute(session.id, { action: "snapshot" }, { kind: "agent", credentialOrigins: ["https://login.example.test"] });
    page.detectionResult = null; gate.release.resolve(); await probe;
    assert.equal((await runtime.get(session.id)).loginRequest, null);
  } finally { gate.release.resolve(); await probe?.catch(() => {}); await cleanup(runtime, session.id, "cleanup"); }
});

test("stale automatic login detection cannot interrupt human ownership", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create({ ...start(), url: "https://login.example.test" }); const page = f.pages.at(-1)!;
  const gate = { entered: deferred(), release: deferred() }; let probe: Promise<void> | undefined;
  try {
    page.detectionResult = "credentials"; page.detectionGate = gate; page.setUrl("https://login.example.test/sign-in");
    void runtime.get(session.id); await gate.entered.promise;
    probe = (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(session.id)!.loginDetection!;
    await runtime.execute(session.id, { action: "takeControl" }, human("owner"));
    page.detectionResult = null; gate.release.resolve(); await probe;
    const view = await runtime.get(session.id); assert.equal(view.loginRequest, null); assert.equal(view.owner, "human");
  } finally { gate.release.resolve(); await probe?.catch(() => {}); await cleanup(runtime, session.id); }
});

test("controlling human can navigate and type while login is pending", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  try {
    await controlledPending(runtime, page, session.id);
    await runtime.execute(session.id, { action: "text", text: "person@example.test" }, human("owner"));
    await runtime.execute(session.id, { action: "key", key: "Tab" }, human("owner"));
    await runtime.execute(session.id, { action: "navigate", url: "https://mail.google.com/signin" }, human("owner"));
    assert.deepEqual([page.calls.text, page.calls.key, page.calls.goto], [1, 1, 2]);
  } finally { await cleanup(runtime, session.id); }
});

test("lookalike Google hosts do not trigger automatic login", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start());
  try { f.pages.at(-1)!.setUrl("https://accounts.google.com.evil.example/signin"); assert.equal((await runtime.get(session.id)).loginRequest, null); }
  finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("login requests default, remain idempotent, and reject conflicts and invalid origins", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start());
  try {
    const minimal = { action: "requestLogin" as const, expectedOrigin: "https://mail.google.com", readySelector: "#ready" };
    const first = await runtime.execute(session.id, minimal, agent) as any;
    const second = await runtime.execute(session.id, minimal, agent) as any;
    assert.equal(first.loginRequest.id, second.loginRequest.id); assert.equal(first.loginRequest.label, "Sign in"); assert.equal(first.loginRequest.loginSelector, null);
    for (const changed of [{ ...minimal, expectedOrigin: "https://example.com" }, { ...minimal, readySelector: "#other" }, { ...minimal, label: "Other" }]) await assert.rejects(runtime.execute(session.id, changed, agent), /different.*pending/i);
    await assert.rejects(runtime.execute(session.id, { ...minimal, expectedOrigin: "https://mail.google.com/path" }, agent));
    const store = new BrowserStore();
    try { assert.throws(() => store.loginRequest(randomUUID()), /not found/i); assert.throws(() => store.setLoginRequest(randomUUID(), null), /not found/i); } finally { store.close(); }
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("automatic takeover is bound to the exact pending login request", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  try {
    const pending = await runtime.execute(session.id, request, agent) as any;
    await assert.rejects(runtime.execute(session.id, { action: "takeControl", loginRequestId: randomUUID() } as any, human("owner")), /login request changed/i);
    assert.equal((await runtime.get(session.id)).owner, "agent");
    await runtime.execute(session.id, { action: "takeControl", loginRequestId: pending.loginRequest.id } as any, human("owner"));
    assert.equal((await runtime.get(session.id)).owner, "human");
    page.setUrl("https://mail.google.com/inbox"); page.visible.set("#ready", true); page.visible.set("#login", false);
    await runtime.execute(session.id, { action: "completeLogin", requestId: pending.loginRequest.id, expectedPageId: session.activePageId! }, human("owner"));
    await assert.rejects(runtime.execute(session.id, { action: "takeControl", loginRequestId: pending.loginRequest.id } as any, human("owner")), /login request changed/i);
    assert.equal((await runtime.get(session.id)).owner, "agent");
    await runtime.execute(session.id, { action: "takeControl" }, human("owner"));
    await assert.rejects(runtime.execute(session.id, { action: "takeControl", loginRequestId: pending.loginRequest.id } as any, human("other")), /another human/);
    assert.equal((await runtime.get(session.id)).owner, "human");
  } finally { await cleanup(runtime, session.id); }
});

test("manual takeover without a login request remains available", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start());
  try {
    await runtime.execute(session.id, { action: "takeControl" }, human("owner"));
    assert.equal((await runtime.get(session.id)).owner, "human");
  } finally { await cleanup(runtime, session.id); }
});

test("delayed title view reads a login request after the title resolves", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  const gate = { entered: deferred(), release: deferred() };
  const normalTitle = page.title.bind(page); let titleCalls = 0; let delayed: Promise<any> | undefined;
  page.title = async () => { if (titleCalls++ === 0) { gate.entered.resolve(); await gate.release.promise; } return normalTitle(); };
  try {
    delayed = runtime.get(session.id); await gate.entered.promise;
    const fresh = await runtime.execute(session.id, request, agent) as any;
    gate.release.resolve();
    assert.equal((await delayed).loginRequest?.id, fresh.loginRequest.id);
  } finally { gate.release.resolve(); await delayed?.catch(() => {}); await cleanup(runtime, session.id, "cleanup"); }
});

test("delayed title view reads cleared login state after completion", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  const pending = await controlledPending(runtime, page, session.id); const pageId = session.activePageId!;
  page.visible.set("#ready", true); page.visible.set("#login", false);
  const gate = { entered: deferred(), release: deferred() };
  const normalTitle = page.title.bind(page); let titleCalls = 0; let delayed: Promise<any> | undefined;
  page.title = async () => { if (titleCalls++ === 0) { gate.entered.resolve(); await gate.release.promise; } return normalTitle(); };
  try {
    delayed = runtime.get(session.id); await gate.entered.promise;
    const fresh = await runtime.execute(session.id, { action: "completeLogin", requestId: pending.id, expectedPageId: pageId }, human("owner")) as any;
    assert.equal(fresh.loginRequest, null); assert.equal(fresh.owner, "agent");
    gate.release.resolve();
    const stale = await delayed; assert.equal(stale.loginRequest, null); assert.equal(stale.owner, "agent");
  } finally { gate.release.resolve(); await delayed?.catch(() => {}); await cleanup(runtime, session.id, "cleanup"); }
});

test("pending login blocks every agent operation but permits only the controlling human", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  try {
    const pending = await controlledPending(runtime, page, session.id);
    const commands: any[] = [{ action: "evaluate", expression: "1" }, { action: "navigate", url: "https://mail.google.com/x" }, { action: "snapshot" }, { action: "wait", selector: "body" }, { action: "close" }, { action: "completeLogin", requestId: pending.id, expectedPageId: session.activePageId }, { action: "resumeAgent" }];
    for (const command of commands) await assert.rejects(runtime.execute(session.id, command, agent), /login required|paused/i);
    assert.equal(page.calls.evaluate, 0); assert.equal(page.calls.close, 0);
    await runtime.execute(session.id, { action: "text", text: "x" }, human("owner"));
    await assert.rejects(runtime.execute(session.id, { action: "key", key: "A" }, human("other")), /another human/);
    await assert.rejects(runtime.execute(session.id, { action: "completeLogin", requestId: pending.id, expectedPageId: session.activePageId! }, human("other")), /controlling human/);
    await assert.rejects(runtime.execute(session.id, request, agent), /human control/i);
    await assert.rejects(runtime.execute(session.id, { action: "resumeAgent" }, human("owner")), /login required|paused/i);
  } finally { await cleanup(runtime, session.id); }
});

test("pending login rejects admission immediately and fences work queued before the pause", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  const firstGate = { entered: deferred(), release: deferred() };
  try {
    page.evaluateGate = firstGate;
    const first = runtime.execute(session.id, { action: "evaluate", expression: "first" }, agent); await firstGate.entered.promise;
    const second = runtime.execute(session.id, { action: "evaluate", expression: "second" }, agent);
    void second.catch(() => {});
    await runtime.execute(session.id, request, agent);
    const immediate = runtime.execute(session.id, { action: "navigate", url: "https://mail.google.com/no" }, agent);
    let outcome: "pending" | "rejected" | "resolved" = "pending";
    void immediate.then(() => { outcome = "resolved"; }, () => { outcome = "rejected"; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(outcome, "rejected", "pending login admission must reject before queued native work is released");
      await assert.rejects(immediate, /login required|paused/i);
    } finally { firstGate.release.resolve(); }
    await first;
    await assert.rejects(second, /login required|paused/i); assert.equal(page.calls.evaluate, 1);
  } finally { firstGate.release.resolve(); await cleanup(runtime, session.id, "cleanup"); }
});

test("explicit sign-in handoff returns control at MFA even before sign-in completes", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  try {
    const pending = await controlledPending(runtime, page, session.id);
    page.setUrl("https://mail.google.com/challenge"); page.visible.set("#ready", false); page.visible.set("#login", true);
    const returned = await runtime.execute(session.id, { action: "completeLogin", requestId: pending.id, expectedPageId: session.activePageId! }, human("owner")) as any;
    assert.equal(returned.owner, "agent"); assert.equal(returned.loginRequest, null);
    await runtime.execute(session.id, { action: "snapshot" }, agent);
  } finally { await cleanup(runtime, session.id); }
});

test("explicit return follows the login request across tabs and origins", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  try {
    const pending = await controlledPending(runtime, page, session.id);
    const origin = "https://org.example.test";
    await runtime.execute(session.id, { action: "newTab", url: origin }, human("owner"));
    const landingPage = f.pages.at(-1)!;
    landingPage.detectionResult = "credentials";
    const done = (requestId = pending.id) => runtime.execute(session.id, { action: "completeLogin", requestId, expectedPageId: session.activePageId! }, human("owner"));

    await assert.rejects(done(randomUUID()), /login request changed|could not be verified/i);
    assert.equal((await runtime.get(session.id)).loginRequest?.id, pending.id);
    await done();
    await new Promise(resolve => setImmediate(resolve));
    const returned = await runtime.get(session.id);
    assert.equal(returned.loginRequest, null);
    assert.equal(returned.owner, "agent");
    assert.equal(returned.tabs.find(tab => tab.id === returned.activePageId)?.url, origin);
    await runtime.execute(session.id, { action: "snapshot" }, agent);

    landingPage.setUrl(`${origin}/new-login`);
    await waitForAssertion(async () => assert.ok((await runtime.get(session.id)).loginRequest?.automatic));
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("automatic sign-in that lands on a different site returns control on Done", async t => {
  const f = fixture(t), runtime = f.runtime();
  const session = await runtime.create({ ...start(), url: "https://app.example.test" });
  const page = f.pages.at(-1)!;
  try {
    page.detectionResult = "credentials";
    page.setUrl("https://login.example.net/signin");
    const paused = await waitForAssertion(async () => {
      const view = await runtime.get(session.id);
      assert.ok(view.loginRequest?.automatic);
      return view;
    });
    assert.equal(paused.loginRequest!.expectedOrigin, "https://login.example.net");
    assert.equal(paused.loginRequest!.returnOrigin, "https://app.example.test");
    await runtime.execute(session.id, { action: "takeControl" }, human("owner"));
    const done = () => runtime.execute(session.id, { action: "completeLogin", requestId: paused.loginRequest!.id, expectedPageId: paused.activePageId! }, human("owner"));

    // Neither the site that showed the form nor the one the browser was sent to.
    const landing = "https://app.example.org/home";
    page.visible.set("body", true);
    page.detectionResult = "challenge";
    page.setUrl(landing);
    await assert.rejects(done(), /verification challenge/);
    assert.equal((await runtime.get(session.id)).loginRequest?.id, paused.loginRequest!.id);

    page.detectionResult = null;
    const returned = await done() as Awaited<ReturnType<BrowserRuntime["get"]>>;
    assert.equal(returned.loginRequest, null);
    assert.equal(returned.owner, "agent");
    assert.equal(returned.tabs.find(tab => tab.id === returned.activePageId)?.url, landing);
    await runtime.execute(session.id, { action: "snapshot" }, agent);
  } finally { await cleanup(runtime, session.id); }
});

test("delayed automatic completion is fenced by navigation, silent URL changes, and control ABA", async t => {
  for (const mutation of ["navigation", "silent-url", "control-aba"] as const) {
    const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
    const gate = { entered: deferred(), release: deferred() };
    try {
      page.detectionResult = "credentials"; page.setUrl("https://mail.google.com/signin");
      const paused = await waitForAssertion(async () => { const view = await runtime.get(session.id); assert.ok(view.loginRequest?.automatic); return view; });
      await runtime.execute(session.id, { action: "takeControl", force: true }, human("owner"));
      page.detectionResult = null; page.setUrl("https://mail.google.com/inbox");
      const pending = paused.loginRequest!; const pageId = (await runtime.get(session.id)).activePageId!;
      page.visible.set("body", true);
      page.visibilityGate = gate;
      const completing = runtime.execute(session.id, { action: "completeLogin", requestId: pending.id, expectedPageId: pageId }, human("owner")); await gate.entered.promise;
      try {
        if (mutation === "navigation") { page.setUrl("https://mail.google.com/other"); page.setUrl("https://mail.google.com/inbox"); }
        if (mutation === "silent-url") page.setUrl("https://mail.google.com/other", false);
        if (mutation === "control-aba") { await runtime.execute(session.id, { action: "takeControl", force: true }, human("B")); await runtime.execute(session.id, { action: "takeControl", force: true }, human("owner")); }
      } finally { gate.release.resolve(); }
      await assert.rejects(completing, /could not be verified/); assert.equal((await runtime.get(session.id)).loginRequest?.id, pending.id);
    } finally { gate?.release.resolve(); await cleanup(runtime, session.id); }
  }
});

test("login request is shared, survives checkpoints, and corrupt storage fails closed", async t => {
  const f = fixture(t), runtime = f.runtime(); const session = await runtime.create(start()); const page = f.pages.at(-1)!;
  const store = new BrowserStore();
  try {
    const pending = await runtime.execute(session.id, request, agent) as any; assert.equal(store.loginRequest(session.id)?.id, pending.loginRequest.id);
    page.setUrl("https://mail.google.com/next"); assert.equal(store.loginRequest(session.id)?.id, pending.loginRequest.id);
    const db = openNodeDatabase(path.join(resolveDataDirectory(), "node.db")); try { db.prepare("UPDATE browser_sessions SET loginRequest = ? WHERE id = ?").run("{bad", session.id); } finally { db.close(); }
    assert.throws(() => store.loginRequest(session.id), /Invalid browser login request/); await assert.rejects(runtime.execute(session.id, { action: "snapshot" }, agent), /Invalid browser login request/);
    store.setLoginRequest(session.id, pending.loginRequest);
  } finally { store.close(); await cleanup(runtime, session.id, "cleanup"); }
});

test("runtime restart restores pending login until the owner returns control", async t => {
  const f = fixture(t); let runtime = f.runtime(); const session = await runtime.create(start()); const firstPageId = (await runtime.get(session.id)).activePageId!;
  await runtime.execute(session.id, request, agent); await runtime.close();
  runtime = f.runtime(); await runtime.ready();
  try {
    const restored = await runtime.get(session.id); assert.equal(restored.loginRequest?.expectedOrigin, request.expectedOrigin); assert.notEqual(restored.activePageId, firstPageId);
    await assert.rejects(runtime.execute(session.id, { action: "snapshot" }, agent), /login required|paused/i);
    await runtime.execute(session.id, { action: "takeControl", force: true }, human("owner")); const page = f.pages.at(-1)!; page.setUrl("https://mail.google.com/inbox"); page.visible.set("#ready", true); page.visible.set("#login", false);
    await runtime.execute(session.id, { action: "completeLogin", requestId: restored.loginRequest!.id }, human("owner"));
    assert.equal((await runtime.get(session.id)).owner, "agent");
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

/** A saved website credential for the site the agent was sent to means the agent can
    sign in itself, so the automatic handoff must not interrupt it — even when the form
    lives on a separate identity-provider origin. */
async function settleDetection(runtime: BrowserRuntime, id: string) {
  void runtime.get(id);
  const probe = (runtime as unknown as { sessions: Map<string, { loginDetection?: Promise<void> }> }).sessions.get(id)!.loginDetection;
  await probe;
  return runtime.get(id);
}

test("a credential for the requested site suppresses the automatic sign-in prompt on its identity provider", async t => {
  const f = fixture(t), runtime = f.runtime();
  const session = await runtime.create({ ...start(), url: "https://site.example.test" }, ["https://site.example.test"]);
  const page = f.pages.at(-1)!;
  try {
    page.detectionResult = "credentials"; page.setUrl("https://idp.example.test/sign-in");
    assert.equal((await settleDetection(runtime, session.id)).loginRequest, null);
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});

test("a Gmail credential suppresses the Google sign-in handoff", async t => {
  const f = fixture(t), runtime = f.runtime();
  const session = await runtime.create(start(), ["https://mail.google.com"]);
  try {
    f.pages.at(-1)!.setUrl("https://accounts.google.com/v3/signin");
    assert.equal((await runtime.get(session.id)).loginRequest, null);
  } finally { await cleanup(runtime, session.id, "cleanup"); }
});
