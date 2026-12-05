import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import type { Server } from "node:http";
import type WebSocket from "ws";
import type { SessionSummary } from "../src/types.js";
import { configure, environment, gatedClaude, openChat, startServer, stopServer, temporaryRoot, waitFor, type Fixture } from "./queued-prompt-harness.js";

let root: string, previous: NodeJS.ProcessEnv, server: Server, baseUrl: string, fixture: Fixture;
const sockets: WebSocket[] = [];
before(async () => {
  root = await temporaryRoot("joint-bob-transfer-open-draft-");
  previous = { ...process.env };
  Object.assign(process.env, environment(root), { PI_CODING_AGENT_DIR: path.join(root, "pi") });
  await mkdir(path.join(root, "pi"));
  const { updateSettings } = await import("../src/settings.js");
  updateSettings({ pi: { executable: "", configPath: path.join(root, "pi"), sessionPath: path.join(root, "pi", "sessions") }, claude: { executable: "", configPath: path.join(root, "claude"), sessionPath: path.join(root, "claude", "projects") } });
  ({ server, baseUrl } = await startServer());
  fixture = await configure(baseUrl, root, await gatedClaude(root));
});
after(async () => {
  for (const socket of sockets) socket.terminate();
  await stopServer(server);
  process.env = previous;
  await rm(root, { recursive: true, force: true });
});

const list = async (projectId: string) => ((await (await fetch(`${baseUrl}/api/projects/${projectId}/sessions`, { headers: fixture.headers })).json()) as { sessions: SessionSummary[] }).sessions;

// A new conversation is open (its Claude session is live) before anything is written to it.
// The copy read the draft's placeholder path as a transcript file and failed with ENOENT.
test("an open new Claude conversation moves to another project as a draft", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const destinationPath = path.join(root, "destination");
  await mkdir(destinationPath, { recursive: true });
  const created = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers: fixture.headers, body: JSON.stringify({ name: "Destination", path: destinationPath }) });
  const { project: destination } = await created.json() as { project: { id: string } };
  const response = await fetch(`${baseUrl}/api/projects/${fixture.projectId}/sessions/transfer`, {
    method: "POST", headers: fixture.headers, body: JSON.stringify({ engine: "claude", sessionId, destinationProjectId: destination.id, mode: "move" }),
  });
  const body = await response.json() as { session: SessionSummary; error?: string };
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.session.draft, true);
  assert.ok((await list(destination.id)).some((session) => session.id === body.session.id && session.draft));
  assert.ok(!(await list(fixture.projectId)).some((session) => session.id === sessionId));
});
