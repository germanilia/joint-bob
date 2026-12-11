import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { HarnessSessionCatalog, OUTSIDE_SUMMARIES_KEPT_MS, defineHarness } from "../src/harnesses.js";
import type { SessionSummary } from "../src/types.js";

// 2026-12-11: every listing summarized again each transcript a project's records named outside its scopes (a twin's
// folder, Pi's flat folder), about a thousand per listing of a busy project and most of the Mac's file calls.
test("transcripts outside a project's scopes are summarized again only when reported, new, cleared or expired", async (t) => {
  const root = path.join(os.tmpdir(), `joint-bob-outside-${randomUUID()}`);
  const file = (id: string) => path.join(root, `${id}.jsonl`);
  const summary = (id: string, title = id): SessionSummary => ({ id, path: file(id), harnessId: "pi", agentId: "pi", agentLabel: "Pi", title });
  const calls: Array<{ previous: string[]; files: string[] }> = [];
  let failNext = false;
  let extra = false;
  const adapter = defineHarness({
    id: "pi", label: "Pi",
    paths: { newSession: "new", ownsSession: () => true, ownsTranscript: (filePath) => filePath.startsWith(root) },
    sessions: {
      files: async () => [],
      list: async () => [],
      refresh: async (_project, previous, files) => {
        calls.push({ previous: previous.map((session) => session.id).sort(), files: files.map((filePath) => path.basename(filePath, ".jsonl")).sort() });
        if (failNext) { failNext = false; throw new Error("unreadable"); }
        // Like Antigravity's, a refresh may answer with conversations it was not asked about.
        const changed = new Set(files.map((filePath) => path.basename(filePath, ".jsonl")));
        return [...previous.filter((session) => !changed.has(session.id)), ...[...changed].map((id) => summary(id, `${id} ${calls.length}`)), ...(extra ? [summary("unasked")] : [])];
      },
      loadMessages: async () => [],
    },
  });
  const catalog = new HarnessSessionCatalog([adapter]);
  const project = { id: randomUUID(), name: "Outside", path: path.join(root, "project"), historyDays: 30 };
  const scope = (ids: string[]) => ({ ...project, includedSessionIds: ids.map((id) => `pi:${id}`), recordSessionIds: ids.map((id) => `pi:${id}`) });
  const ask = async (ids: string[], viewerIds: string[] = []) =>
    (await catalog.outside(adapter, { ...scope(ids), includedSessionIds: [...scope(ids).includedSessionIds, ...viewerIds] }, ids.map((id) => ({ id, file: file(id) })))).map((session) => session.title).sort();

  assert.deepEqual(await ask(["a", "b"]), ["a 1", "b 1"]);
  assert.deepEqual(calls.at(-1), { previous: [], files: ["a", "b"] });
  assert.deepEqual(await ask(["a", "b"], ["pi:pinned"]), ["a 1", "b 1"], "a listing that names nothing new reads nothing, whoever's scope it is");
  assert.equal(calls.length, 1);

  await catalog.refresh(project.id, [file("a")]);
  assert.deepEqual(await ask(["a", "b"]), ["a 2", "b 1"], "a reported transcript is summarized again");
  assert.deepEqual(calls.at(-1), { previous: ["b"], files: ["a"] });
  await catalog.refresh(randomUUID(), [file("b")]);
  assert.deepEqual(await ask(["a", "b"]), ["a 2", "b 1"], "another project's report changes nothing here");
  assert.equal(calls.length, 2);

  assert.deepEqual(await ask(["a", "b", "c"]), ["a 2", "b 1", "c 3"], "a newly named transcript is summarized alone");
  assert.deepEqual(calls.at(-1), { previous: ["a", "b"], files: ["c"] });
  assert.deepEqual(await ask(["a", "c"]), ["a 2", "c 3"], "a transcript no record names any more leaves without a read");
  assert.equal(calls.length, 3);

  extra = true;
  await catalog.refresh(project.id, [file("c")]);
  assert.deepEqual(await ask(["a", "c"]), ["a 2", "c 4"], "only the conversations asked about are answered");
  extra = false;

  failNext = true;
  await catalog.refresh(project.id, [file("a")]);
  await assert.rejects(ask(["a", "c"]), /unreadable/);
  assert.deepEqual(await ask(["a", "c"]), ["a 6", "c 6"], "a failed summary is not kept: everything is read again");
  assert.deepEqual(calls.at(-1), { previous: [], files: ["a", "c"] });

  catalog.clear(project.id);
  assert.deepEqual(await ask(["a", "c"]), ["a 7", "c 7"], "clearing the project's catalog reads them again");
  await catalog.refresh(project.id, []);
  assert.deepEqual(await ask(["a", "c"]), ["a 8", "c 8"], "a refresh naming no file reads them again");

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(OUTSIDE_SUMMARIES_KEPT_MS - 1_000);
  assert.deepEqual(await ask(["a", "c"]), ["a 8", "c 8"]);
  t.mock.timers.tick(1_000);
  assert.deepEqual(await ask(["a", "c"]), ["a 9", "c 9"], "kept summaries expire, so a change nobody reported is seen in time");
});
