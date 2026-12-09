/* A conversation opened by its id (Bob's prompts, waits, auto reply and pages open by a draft path) is found without
   listing its project: through the kept index of the project's transcript files, or from its record as a draft when the
   transcript is not on this machine yet. It must be the conversation the list shows. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("a conversation is found by its id as a recorded draft, then as its transcript, as the list shows it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-find-by-id-"));
  const previous = process.env.JOINT_BOB_DATA_DIR;
  process.env.JOINT_BOB_DATA_DIR = path.join(root, "data");
  const id = randomUUID(), other = randomUUID(), unstarted = randomUUID();
  const project = { id: "project", name: "Project", path: path.join(root, "project"), createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  try {
    await mkdir(process.env.JOINT_BOB_DATA_DIR, { recursive: true });
    const records = await import("../src/conversation-records.js");
    const { getSettings, updateSettings } = await import("../src/settings.js");
    const sessionPath = path.join(root, "sessions");
    const startPrompt = "Check main before doing any work.";
    updateSettings({ ...getSettings(), pi: { executable: "", configPath: path.join(root, "pi"), sessionPath }, claude: { executable: "", configPath: path.join(root, "claude"), sessionPath: path.join(root, "claude", "projects") }, projects: { homePath: path.join(root, "home") }, conversationCommands: { start: { enabled: true, prompt: startPrompt }, end: { enabled: false, prompt: "" } } });
    const { findSessionById, listHarnessSessions, refreshHarnessSessions } = await import("../src/harnesses.js");
    const origin = randomUUID();

    assert.equal(await findSessionById(project, "pi", id), undefined, "nothing is made up for an id this machine has never seen");
    await records.ensureConversationRecord(project.id, "pi", id, origin);
    const draft = await findSessionById(project, "pi", id);
    assert.equal(draft?.path, `draft:pi:${id}`);
    assert.equal(draft?.draft, true);
    assert.deepEqual({ path: draft?.path, draft: draft?.draft }, (({ path, draft }) => ({ path, draft }))((await listHarnessSessions(project)).find((session) => session.id === id)!));

    await mkdir(sessionPath, { recursive: true });
    const write = async (sessionId: string, texts: string[]) => {
      const lines = [{ type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd: project.path },
        ...texts.map((text, index) => ({ type: "message", id: `${sessionId}-${index}`, parentId: index ? `${sessionId}-${index - 1}` : null, timestamp: `2026-01-01T00:00:0${index + 1}.000Z`, message: { role: "user", content: [{ type: "text", text }], timestamp: index + 1 } }))];
      const file = path.join(sessionPath, `${sessionId}.jsonl`);
      await writeFile(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      await refreshHarnessSessions(project.id, [file]);
      return file;
    };
    const transcript = await write(id, [startPrompt, "hello"]);
    await write(other, [startPrompt, "another conversation"]);
    const found = await findSessionById(project, "pi", id);
    const listed = (await listHarnessSessions(project)).find((session) => session.id === id)!;
    assert.equal(found?.path, transcript, "the transcript replaces the draft");
    assert.equal(found?.draft, undefined);
    assert.equal(found?.path, listed.path);
    assert.equal(found?.firstMessage, listed.firstMessage);

    // Lists leave out a transcript holding only the automatic start command; an open by id still finds it, or the
    // conversation could not be reached before its first prompt.
    await records.ensureConversationRecord(project.id, "pi", unstarted, origin);
    const unstartedFile = await write(unstarted, [startPrompt]);
    assert.equal((await listHarnessSessions(project)).some((session) => session.id === unstarted), false);
    assert.equal((await findSessionById(project, "pi", unstarted))?.path, unstartedFile);
  } finally {
    if (previous === undefined) delete process.env.JOINT_BOB_DATA_DIR; else process.env.JOINT_BOB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});
