import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> } };

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("a machine that hangs up during a relay ask cancels Jev without reaching the error handler", async () => {
  // Jev stand-in that never answers, so the only way the ask ends is the caller hanging up.
  let jevAsked!: () => void, jevClosed!: () => void;
  const asked = new Promise<void>((resolve) => { jevAsked = resolve; });
  const closed = new Promise<void>((resolve) => { jevClosed = resolve; });
  const jev = createServer((request) => { request.on("close", jevClosed); jevAsked(); });
  process.env.JOINT_BOB_TYPESAFE_ENDPOINT = `${await listen(jev)}/v1/systemone`;

  const { saveSecretAccount } = await import("../src/secrets.js");
  const { systemAiDefaults } = await import("../src/system-ai-config.js");
  const { save, settingsDatabase } = await import("../src/settings-store.js");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { ensureRelaySchema } = await import("../src/relay/store.js");
  const { DECISION_ASK_PATH } = await import("../src/decision-relay-proxy.js");
  await import("../src/server/routes/routing.js");
  const { app } = await import("../src/server/state.js");

  const key = await saveSecretAccount({ label: "decision", provider: "typesafe", variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: "synthetic" }] });
  const config = systemAiDefaults();
  config.decision.typesafeAccountId = key.id;
  save(settingsDatabase(), "systemAI", JSON.stringify(config));
  const member = randomUUID(), now = new Date().toISOString();
  const db = await clusterV2Database();
  ensureRelaySchema(db);
  db.prepare("INSERT OR REPLACE INTO relay_serving(singleton,enabled,origin,updated_at) VALUES(1,1,'https://relay.example',?)").run(now);
  db.prepare("INSERT INTO relay_machines(node_id,public_key,name,status,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(member, "key", "member", "admitted", now, now);

  // The real route handler, behind a stand-in for the signed machine-protocol check.
  const layer = (app as unknown as { _router: { stack: RouteLayer[] } })._router.stack
    .find((item) => item.route?.path === DECISION_ASK_PATH && item.route.methods.post);
  const route = layer!.route!.stack[0].handle;
  const errors: unknown[] = [];
  let handled!: () => void;
  const finished = new Promise<void>((resolve) => { handled = resolve; });
  const relay = express();
  relay.use(express.json());
  relay.post(DECISION_ASK_PATH, async (request: Request, response: Response, next: NextFunction) => {
    response.locals.machineProtocol = 2;
    response.locals.machineNodeId = member;
    await route(request, response, next);
    handled();
  });
  relay.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => { errors.push(error); response.status(500).end(); });
  const relayServer = createServer(relay);
  const relayUrl = await listen(relayServer);

  try {
    const caller = new AbortController();
    const ask = fetch(`${relayUrl}${DECISION_ASK_PATH}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: '{"state":"x"}' }), signal: caller.signal });
    await asked;
    caller.abort();
    await assert.rejects(ask, { name: "AbortError" });
    await closed;
    await finished;
    assert.deepEqual(errors, [], "the caller's hang-up is not an unhandled route error");
  } finally {
    relayServer.closeAllConnections();
    relayServer.close();
    jev.closeAllConnections();
    jev.close();
  }
});
