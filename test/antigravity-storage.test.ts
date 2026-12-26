import assert from "node:assert/strict";
import fsPromises, { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { forgetListingFacts } from "../src/listing-facts.js";
import { getSettings, updateSettings } from "../src/settings.js";
import { addProject } from "../src/store.js";
import { appendAntigravityRecord, initializeAntigravitySession, listAntigravitySessions, loadAntigravityMessages, readAntigravityCwd, readAntigravitySession, antigravitySessionFilePath } from "../src/harnesses/antigravity/storage.js";

const timestamp = "2026-11-10T12:00:00.000Z";

test("Google Antigravity transcript restores native session, settings, messages and history summary", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "antigravity-storage-")), previous = getSettings();
  try {
    updateSettings({ runtimes: { ...previous.runtimes, antigravity: { ...previous.runtimes.antigravity, sessionPath: path.join(root, "sessions") } } });
    const project = await addProject("Antigravity storage fixture", root, { writeInstructions: false });
    const options = { projectId: project.id, cwd: root, sessionId: "antigravity-storage-1" };
    const file = await initializeAntigravitySession(options, { provider: "antigravity", modelId: "default", reasoning: "medium" });
    await appendAntigravityRecord(file, { type: "native-session", id: "native-session-1", profileId: "profile-antigravity-1", handoffPending: true, timestamp });
    await appendAntigravityRecord(file, { type: "message", role: "user", text: "Inspect Antigravity storage", timestamp });
    await appendAntigravityRecord(file, { type: "settings", modelId: "gemini-3.1-pro", reasoning: "high", enabledTools: ["commands"], timestamp });
    await appendAntigravityRecord(file, { type: "message", role: "assistant", text: "Transcript restored", modelId: "gemini-3.1-pro", reasoning: "high", timestamp });
    await appendAntigravityRecord(file, { type: "tool", toolName: "read_file", text: "file contents", durationMs: 12, timestamp });

    const restored = await readAntigravitySession(file);
    assert.equal(restored.nativeSessionId, "native-session-1");
    assert.equal(restored.nativeProfileId, "profile-antigravity-1");
    assert.equal(restored.handoffPending, true);
    assert.deepEqual({ modelId: restored.modelId, reasoning: restored.reasoning, enabledTools: restored.enabledTools }, {
      modelId: "gemini-3.1-pro", reasoning: "high", enabledTools: ["commands"],
    });
    assert.deepEqual(restored.messages.map(({ role, text }) => ({ role, text })), [
      { role: "user", text: "Inspect Antigravity storage" },
      { role: "assistant", text: "Transcript restored" },
      { role: "toolResult", text: "file contents" },
    ]);
    assert.equal((await loadAntigravityMessages(project, `antigravity:${file}`)).length, 3);
    assert.deepEqual((await listAntigravitySessions(project)).map(({ id, title, firstMessage }) => ({ id, title, firstMessage })), [
      { id: options.sessionId, title: "Inspect Antigravity storage", firstMessage: "Inspect Antigravity storage" },
    ]);
    assert.throws(() => antigravitySessionFilePath("../outside"), /session ID must be safe/);
  } finally {
    updateSettings({ runtimes: previous.runtimes });
    await rm(root, { recursive: true, force: true });
  }
});

test("a deleted Antigravity transcript has no owner folder instead of failing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "antigravity-owner-")), previous = getSettings();
  try {
    updateSettings({ runtimes: { ...previous.runtimes, antigravity: { ...previous.runtimes.antigravity, sessionPath: path.join(root, "sessions") } } });
    const file = await initializeAntigravitySession({ projectId: "owner-fixture", cwd: root, sessionId: "antigravity-owner-1" }, { provider: "antigravity", modelId: "default", reasoning: "medium" });
    assert.equal(await readAntigravityCwd(file), root);
    await rm(file);
    assert.equal(await readAntigravityCwd(file), null);
  } finally {
    updateSettings({ runtimes: previous.runtimes });
    await rm(root, { recursive: true, force: true });
  }
});

test("listing an unchanged Antigravity transcript does not read it again, and a changed one is read at once", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "antigravity-listing-cache-")), previous = getSettings();
  try {
    updateSettings({ runtimes: { ...previous.runtimes, antigravity: { ...previous.runtimes.antigravity, sessionPath: path.join(root, "sessions") } } });
    const project = await addProject("Antigravity listing cache fixture", root, { writeInstructions: false });
    const file = await initializeAntigravitySession({ projectId: project.id, cwd: root, sessionId: "antigravity-cache-1" }, { provider: "antigravity", modelId: "default", reasoning: "medium" });
    await appendAntigravityRecord(file, { type: "message", role: "user", text: "First title", timestamp });
    const titles = async () => (await listAntigravitySessions(project)).map((session) => session.title);
    const wholeSecond = new Date(Math.floor(Date.now() / 1000) * 1000);
    await utimes(file, wholeSecond, wholeSecond);
    assert.deepEqual(await titles(), ["First title"]);

    // Same size and modification time, different words: only a re-read would notice.
    await writeFile(file, (await readFile(file, "utf8")).replace("First title", "Other title"));
    await utimes(file, wholeSecond, wholeSecond);
    // The watcher reports the change (refreshHarnessSessions); listings otherwise share file facts for a few seconds.
    forgetListingFacts([file]);
    assert.deepEqual(await titles(), ["First title"]);

    await appendAntigravityRecord(file, { type: "title", title: "Renamed", timestamp });
    forgetListingFacts([file]);
    assert.deepEqual(await titles(), ["Renamed"]);
  } finally {
    updateSettings({ runtimes: previous.runtimes });
    await rm(root, { recursive: true, force: true });
  }
});

test("listings that start together read each Antigravity transcript once, and a failed read is tried again", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "antigravity-listing-shared-")), previous = getSettings();
  const originalReadFile = fsPromises.readFile, reads = new Map<string, number>();
  let failNext: string | undefined;
  try {
    updateSettings({ runtimes: { ...previous.runtimes, antigravity: { ...previous.runtimes.antigravity, sessionPath: path.join(root, "sessions") } } });
    const project = await addProject("Antigravity shared listing fixture", root, { writeInstructions: false });
    const files = [];
    for (let index = 0; index < 5; index++) {
      const file = await initializeAntigravitySession({ projectId: project.id, cwd: root, sessionId: `antigravity-shared-${index}` }, { provider: "antigravity", modelId: "default", reasoning: "medium" });
      await appendAntigravityRecord(file, { type: "message", role: "user", text: `Title ${index}`, timestamp });
      files.push(file);
    }
    fsPromises.readFile = (async (file: Parameters<typeof originalReadFile>[0], options?: Parameters<typeof originalReadFile>[1]) => {
      const name = String(file);
      if (files.includes(name)) {
        reads.set(name, (reads.get(name) ?? 0) + 1);
        if (failNext === name) { failNext = undefined; throw new Error("simulated read failure"); }
      }
      return originalReadFile(file, options);
    }) as typeof originalReadFile;
    syncBuiltinESMExports();

    const listings = await Promise.all(Array.from({ length: 20 }, () => listAntigravitySessions(project)));
    for (const listing of listings) assert.equal(listing.length, 5);
    assert.deepEqual(files.map((file) => reads.get(file)), [1, 1, 1, 1, 1]);

    // A read that failed is not kept: the next listing reads the unchanged file again.
    await appendAntigravityRecord(files[0], { type: "title", title: "Renamed", timestamp });
    forgetListingFacts([files[0]]);
    failNext = files[0];
    await assert.rejects(listAntigravitySessions(project), /simulated read failure/);
    const titles = (await listAntigravitySessions(project)).map((session) => session.title).sort();
    assert.deepEqual(titles, ["Renamed", "Title 1", "Title 2", "Title 3", "Title 4"]);
    assert.equal(reads.get(files[0]), 3);
  } finally {
    fsPromises.readFile = originalReadFile;
    syncBuiltinESMExports();
    updateSettings({ runtimes: previous.runtimes });
    await rm(root, { recursive: true, force: true });
  }
});
