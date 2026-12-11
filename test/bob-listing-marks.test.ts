import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// 2026-12-11: each message Bob settled marked every project's conversation list changed, once or twice a minute on the
// Mac, and each time about 40 lists were built again. Bob's timeline is no part of a list; what can change a list is marked
// where it changes.
test("Bob's messages mark no conversation list; a pressed button marks every list once; auto respond marks its project", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-bob-marks-"));
  const previous = process.env.PI_WEB_DATA_DIR;
  process.env.PI_WEB_DATA_DIR = path.join(root, "data");
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const { onSessionListingChange } = await import("../src/session-listing-revisions.js");
  const { appendBobMessage, ensureBobSchema, resolveBobMessage } = await import("../src/control-center/bob-store.js");
  const { registerBobAction, runBobAction } = await import("../src/control-center/bob-actions.js");
  const { startControlCenterWatch } = await import("../src/server/control-center-watch.js");
  const { disableAutoRespond, enableAutoRespond } = await import("../src/conversation-auto-respond.js");
  const heard: Array<string | undefined> = [];
  t.after(onSessionListingChange((projectId) => heard.push(projectId)));
  startControlCenterWatch();
  const db = new DatabaseSync(":memory:");
  ensureBobSchema(db);

  const said = appendBobMessage(db, "ilia", { role: "bob", text: "Two things need you.", projectId: "dak", projectName: "DAK" });
  resolveBobMessage(db, "ilia", said.id, "Settled.");
  assert.deepEqual(heard, [], "Bob's messages and their settling mark no list");

  registerBobAction("test.marks", async () => []);
  registerBobAction("test.fails", async () => { throw new Error("nope"); });
  const pressed = appendBobMessage(db, "ilia", { role: "system", text: "item", importance: "needs-you", actions: [{ id: "test.marks", label: "Do" }, { id: "test.fails", label: "Fail" }] });
  await assert.rejects(runBobAction(db, { accountId: "ilia" } as never, pressed.id, "test.fails"), /nope/);
  assert.deepEqual(heard, [undefined], "a button that failed may have changed something: every list, once");
  heard.length = 0;
  await runBobAction(db, { accountId: "ilia" } as never, pressed.id, "test.marks");
  assert.deepEqual(heard, [undefined], "a button marks every list once, and the messages it leaves mark none");

  heard.length = 0;
  const config = { harnessId: "kiro", provider: "kiro", modelId: "default", thinkingLevel: "medium", instructions: "Keep going.", stopInstructions: "- Stop when finished.", maxResponses: 2, useTools: false } as never;
  await enableAutoRespond("p-auto", "c-auto", config, null, null);
  await disableAutoRespond("p-auto", "c-auto");
  assert.deepEqual(heard, ["p-auto", "p-auto"], "lists show auto respond, so its changes mark its project");
});
