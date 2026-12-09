import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const REFUSAL = "Wait for the current turn to finish before deleting";
const CONFLICTED = "Two machines claim this conversation: open it and choose Take ownership, then delete it";
const load = async (file: string) => (await readFile(file, "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const apiSource = await load("public/app/api.js");
const marksSource = await load("public/app/control-marks.js");

type Answer = { status: number; error: string };

/** The real api() and the Inbox's delete over it; each DELETE gets the answer named for its conversation. */
function client(answers: Record<string, Answer>) {
  const reported: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const window = new EventTarget();
  window.addEventListener("joint-bob-client-error", (event) => reported.push((event as CustomEvent).detail.message));
  const globals = { Error, TypeError, URLSearchParams, window, CustomEvent, Event, clearTimeout, setTimeout };
  const { api } = runInNewContext(`${apiSource}\n({ api })`, {
    ...globals, console: { warn: () => {} }, state: { csrfToken: "x" }, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
    fetch: async (url: string) => {
      const answer = answers[new URL(url, "http://node").searchParams.get("sessionId") ?? "other"];
      return answer ? Response.json({ error: answer.error }, { status: answer.status }) : new Response(null, { status: 204 });
    },
  });
  const toast = Object.assign((message: string, _duration: number, severity: string) => { if (severity === "warning") warnings.push(message); },
    { error: (message: string) => errors.push(message) });
  const { deleteConversations } = runInNewContext(`${marksSource}\n({ deleteConversations })`, { ...globals, api, toast, state: {} });
  const remove = (...ids: string[]) => deleteConversations(
    ids.map((id) => ({ projectId: "p1", conversationId: id, sessionId: id, harnessId: "claude", title: id })),
    { redraw: () => {}, refresh: async () => {} });
  return { api, remove, reported, errors, warnings };
}

test("a delete refused because the turn is running is a warning, with no error report", async () => {
  const one = client({ busy: { status: 409, error: REFUSAL } });
  await one.remove("busy");
  assert.deepEqual(one.reported, []);
  assert.deepEqual(one.errors, []);
  assert.deepEqual(one.warnings, ["“busy” was not deleted. Wait for its current turn to finish."]);
});

test("a delete refused because two machines claim the conversation is a warning, with no error report", async () => {
  const one = client({ claimed: { status: 409, error: CONFLICTED } });
  await one.remove("claimed");
  assert.deepEqual(one.reported, []);
  assert.deepEqual(one.errors, []);
  assert.deepEqual(one.warnings, ["“claimed” was not deleted. Two machines claim it: open it and choose Take ownership, then delete it."]);
  const bulk = client({ claimed: { status: 409, error: CONFLICTED }, busy: { status: 409, error: REFUSAL } });
  await bulk.remove("claimed", "busy", "fine");
  assert.deepEqual(bulk.reported, []);
  assert.deepEqual(bulk.warnings, ["Not deleted: 1 of 3. Wait for the current turn to finish.", "Not deleted: 1 of 3. Two machines claim them: open each one and choose Take ownership, then delete it."]);
});

test("other delete failures are still reported", async () => {
  for (const answer of [{ status: 409, error: "Conversation owner is unavailable" }, { status: 500, error: "Disk full" }, { status: 500, error: REFUSAL }, { status: 500, error: CONFLICTED }]) {
    const failing = client({ broken: answer });
    await failing.remove("broken");
    assert.equal(failing.reported.length, 1, answer.error);
    assert.equal(failing.errors.length, 1, answer.error);
    assert.match(failing.errors[0], new RegExp(`Could not delete “broken”: .*${answer.error}`));
    assert.deepEqual(failing.warnings, []);
  }
});

test("a bulk delete keeps a real failure reported beside a running conversation", async () => {
  const mixed = client({ busy: { status: 409, error: REFUSAL }, broken: { status: 500, error: "Disk full" } });
  await mixed.remove("busy", "broken", "fine");
  assert.equal(mixed.reported.length, 1);
  assert.match(mixed.reported[0], /Disk full/);
  assert.equal(mixed.errors.length, 1);
  assert.match(mixed.errors[0], /^Could not delete 1 of 3: .*Disk full/);
  assert.deepEqual(mixed.warnings, ["Not deleted: 1 of 3. Wait for the current turn to finish."]);
});

test("the same refusal from any other request stays an error", async () => {
  const elsewhere = client({ other: { status: 409, error: REFUSAL } });
  await assert.rejects(elsewhere.api("/api/projects/p1/tasks/t1", { method: "DELETE" }), (failure: any) => failure.turnRunning === false);
  assert.equal(elsewhere.reported.length, 1);
});
