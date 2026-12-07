import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Runs the real socket handlers with their imports stubbed. Safari can hand over a message cut short when
// the connection breaks; that used to throw "JSON Parse error: Unterminated string" from the handler.
const source = readFileSync(new URL("../public/app/socket.js", import.meta.url), "utf8");
const imported = [...source.matchAll(/^import \{([^}]+)\} from/gm)].flatMap(([, names]) => names.split(",").map((name) => name.trim()));
const body = source.replace(/^import .*\n/gm, "").replace(/^export /gm, "");
const CUT_SHORT = '{"type":"ready","messages":[{"role":"assistant","text":"half a sen';

const stub: any = new Proxy(function () {}, {
  get: (_target, key) => (key === "then" ? undefined : key === Symbol.toPrimitive ? () => "" : stub),
  apply: () => stub,
  construct: () => stub,
});

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeSocket.OPEN;
  closed = false;
  listeners = new Map<string, (event: unknown) => void>();
  constructor(readonly url: string, sockets: FakeSocket[]) { sockets.push(this); }
  addEventListener(type: string, listener: (event: unknown) => void) { this.listeners.set(type, listener); }
  // Calls the listener directly so an exception reaches the test instead of a later uncaught error.
  emit(type: string, event: unknown) { this.listeners.get(type)!(event); }
  close() { this.closed = true; this.readyState = FakeSocket.CLOSED; }
  send() {}
}

function load() {
  const sockets: FakeSocket[] = [];
  const timers: Array<{ run: () => void; ms: number }> = [];
  const warnings: unknown[][] = [];
  const state: any = {
    harnesses: [{ newSessionPath: "new" }], pendingWorktreeSessions: new Map(), sessionNodes: [], newSessionSecretAccountIds: [],
    activeProjectId: "project", activeSessionId: "conversation", activeSessionPath: "/sessions/conversation.jsonl", socket: null, watchSocket: null,
  };
  const WebSocket = class extends FakeSocket { constructor(url: string) { super(url, sockets); } };
  const globals: Record<string, unknown> = {
    state, WebSocket, window: stub, document: stub, location: { protocol: "https:", host: "node.test" },
    console: { info() {}, warn: (...args: unknown[]) => warnings.push(args) },
    setTimeout: (run: () => void, ms: number) => { timers.push({ run, ms }); return timers.length; },
    clearTimeout() {}, setInterval() {}, clearInterval() {},
  };
  const names = [...imported.filter((name) => !(name in globals)), ...Object.keys(globals)];
  const values = [...imported.filter((name) => !(name in globals)).map(() => stub), ...Object.values(globals)];
  const module = new Function(...names, `"use strict";\n${body}\nreturn { openSession, ensureWatchSocket };`)(...values);
  return { ...module, state, sockets, timers, warnings };
}

test("a conversation message cut short reconnects and reloads the conversation instead of throwing", () => {
  const app = load();
  app.openSession("/sessions/conversation.jsonl", "Conversation", true);
  const [cut] = app.sockets;
  assert.equal(app.state.socket, cut);

  assert.doesNotThrow(() => cut.emit("message", { data: CUT_SHORT }));
  assert.equal(cut.closed, true);
  assert.equal(app.state.socket, null);
  assert.match(String(app.warnings[0][0]), /Conversation socket message unreadable/);

  app.timers.at(-1)!.run();
  assert.equal(app.sockets.length, 2, "the scheduled reconnect opens the conversation again");
  assert.equal(app.state.socket, app.sockets[1]);
});

test("a watch message cut short starts a fresh subscription instead of throwing", () => {
  const app = load();
  app.ensureWatchSocket();
  const [cut] = app.sockets;

  assert.doesNotThrow(() => cut.emit("message", { data: '{"type":"sessions","projectId":"proj' }));
  assert.equal(cut.closed, true);
  assert.equal(app.sockets.length, 2);
  assert.equal(app.state.watchSocket, app.sockets[1]);
  assert.match(String(app.warnings[0][0]), /Watch socket message unreadable/);
});
