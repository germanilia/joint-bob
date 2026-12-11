import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeSessionFilePath } from "../src/claude-service.js";
import { ensureConversationRecord } from "../src/conversation-records.js";
import { HarnessSessionCatalog, clearHarnessSessionCache, defineHarness, listHarnesses, listHarnessSessions, refreshHarnessSessions } from "../src/harnesses.js";
import type { SessionSummary } from "../src/types.js";

test("partial watcher refresh does not cache an atomic fork as a draft", async (t) => {
  const project = { id: randomUUID(), name: "Fork catalog", path: path.join(os.homedir(), randomUUID()) };
  const sourceId = randomUUID(), forkId = randomUUID();
  const sourcePath = claudeSessionFilePath(project.path, sourceId);
  const forkPath = claudeSessionFilePath(project.path, forkId);
  t.after(async () => {
    clearHarnessSessionCache(project.id);
    await rm(path.dirname(sourcePath), { recursive: true, force: true });
  });
  const contents = JSON.stringify({ type: "user", cwd: project.path, message: { role: "user", content: "complete history" } }) + "\n";
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, contents);
  assert.equal((await listHarnessSessions(project)).length, 1);
  // An earlier watcher batch can arrive after atomic fork publication but before
  // the fork endpoint's final listing, without containing the fork's file event.
  await writeFile(`${forkPath}.tmp`, contents);
  await rename(`${forkPath}.tmp`, forkPath);
  await refreshHarnessSessions(project.id, [sourcePath]);
  await ensureConversationRecord(project.id, "claude", forkId, "fixture-node");
  await refreshHarnessSessions(project.id, [forkPath]);
  const cached = (await listHarnessSessions(project)).find((session) => session.id === forkId)!;
  assert.equal(await readFile(forkPath, "utf8"), contents);
  clearHarnessSessionCache(project.id);
  const fresh = (await listHarnessSessions(project)).find((session) => session.id === forkId)!;
  assert.equal(fresh.path, `claude:${forkPath}`);
  assert.equal(cached.path, fresh.path, "Watcher refresh cached fork metadata without its transcript summary");
  assert.notEqual(cached.draft, true);
});

test("recorded shared transcripts join the listing without replacing its cached scan", async (t) => {
  const project = { id: randomUUID(), name: "Recorded share", path: path.join(os.homedir(), randomUUID()) };
  const sessionId = randomUUID();
  // A twin's transcript keeps the cwd it was written under; only the project's record binds it here.
  const piPath = path.join(os.homedir(), ".pi/agent/sessions", `${sessionId}.jsonl`);
  const timestamp = new Date().toISOString();
  await mkdir(path.dirname(piPath), { recursive: true });
  await writeFile(piPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: "/Users/twin/project", timestamp })}\n${JSON.stringify({ type: "message", id: `${sessionId}-message`, parentId: null, timestamp, message: { role: "user", content: [{ type: "text", text: "Shared session" }] } })}\n`);
  await ensureConversationRecord(project.id, "pi", sessionId, "fixture-node");
  t.after(async () => { clearHarnessSessionCache(project.id); await rm(piPath); });
  const pi = listHarnesses().find((adapter) => adapter.id === "pi")!;
  const scans = t.mock.method(pi.sessions, "list");
  for (let listing = 0; listing < 3; listing++) {
    const listed = (await listHarnessSessions(project)).find((session) => session.id === sessionId);
    assert.equal(listed?.path, piPath, "the recorded transcript is listed, not shown as a draft");
  }
  assert.equal(scans.mock.callCount(), 1, "record discovery must not evict the scope it was discovered from");
});

test("a recorded transcript written elsewhere is offered to the kept scopes once, and again when it changes", async (t) => {
  const project = { id: randomUUID(), name: "Recorded elsewhere", path: path.join(os.homedir(), randomUUID()) };
  const sessionId = randomUUID();
  // Its folder is another machine's, so no scope of this project lists it; only the record binds it here.
  const piPath = path.join(os.homedir(), ".pi/agent/sessions", `${sessionId}.jsonl`);
  const message = (text: string, at: string) => JSON.stringify({ type: "message", id: `${sessionId}-${text}`, parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text }], timestamp: Date.parse(at) } });
  const started = new Date(Date.now() - 60_000).toISOString();
  await mkdir(path.dirname(piPath), { recursive: true });
  await writeFile(piPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: "/home/twin/project", timestamp: started })}\n${message("first", started)}\n`);
  await ensureConversationRecord(project.id, "pi", sessionId, "fixture-node");
  t.after(async () => { clearHarnessSessionCache(project.id); await rm(piPath); });
  const pi = listHarnesses().find((adapter) => adapter.id === "pi")!;
  const refreshes = t.mock.method(pi.sessions, "refresh");
  // The kept scopes are offered the transcript without the record's widened scope; the listing's own summary has it.
  const offers = () => refreshes.mock.calls.filter((call) => !(call.arguments[0] as { recordSessionIds?: string[] }).recordSessionIds?.length).length;
  const summaries = () => refreshes.mock.calls.length - offers();
  for (let listing = 0; listing < 3; listing++) assert.equal((await listHarnessSessions(project)).find((session) => session.id === sessionId)?.path, piPath);
  assert.equal(offers(), 1, "a transcript still outside every scope is not offered again on every listing");
  // 2026-12-11: about a thousand such transcripts were summarized again by every listing of a busy project.
  assert.equal(summaries(), 1, "nor summarized again: the listings that follow keep its summary");

  // It grows here (the conversation moved to this machine) and the watcher reports it: the listing shows the new activity.
  const later = new Date().toISOString();
  await writeFile(piPath, `${message("second", later)}\n`, { flag: "a" });
  await refreshHarnessSessions(project.id, [piPath]);
  refreshes.mock.resetCalls();
  for (let listing = 0; listing < 2; listing++) assert.equal((await listHarnessSessions(project)).find((session) => session.id === sessionId)?.updatedAt, later);
  assert.equal(offers(), 1, "after a reported change the next listing offers it again, once");
  assert.equal(summaries(), 1, "and summarizes it again, once");
});

test("one agent's recorded transcript does not remove the other agents' conversations from the listing", async (t) => {
  const project = { id: randomUUID(), name: "Mixed agents", path: path.join(os.homedir(), randomUUID()) };
  const claudeId = randomUUID(), antigravityId = randomUUID();
  const claudePath = claudeSessionFilePath(project.path, claudeId);
  t.after(async () => { clearHarnessSessionCache(project.id); await rm(path.dirname(claudePath), { recursive: true, force: true }); });
  await mkdir(path.dirname(claudePath), { recursive: true });
  await writeFile(claudePath, JSON.stringify({ type: "user", cwd: project.path, message: { role: "user", content: "a started conversation" } }) + "\n");
  // Antigravity's refresh returns its own listing whatever it is handed. A record of its whose transcript the
  // listing leaves out (an unstarted one) sends the whole list through that refresh.
  const antigravity = listHarnesses().find((adapter) => adapter.id === "antigravity")!;
  const { antigravitySessionFilePath } = await import("../src/harnesses/antigravity/storage.js");
  t.mock.method(antigravity.sessions, "files", async () => [antigravitySessionFilePath(antigravityId)]);
  await ensureConversationRecord(project.id, "antigravity", antigravityId, "fixture-node");
  const listed = await listHarnessSessions(project);
  assert.ok(listed.some((session) => session.id === claudeId), "the Claude conversation stays in the list");
});

test("records without a transcript here do not walk the transcript folders on every listing", async (t) => {
  const project = { id: randomUUID(), name: "Records elsewhere", path: path.join(os.homedir(), randomUUID()) };
  const sessionId = randomUUID();
  // Recorded here, its transcript elsewhere: it lists as a draft until a transcript arrives.
  const piPath = path.join(os.homedir(), ".pi/agent/sessions", `${sessionId}.jsonl`);
  await ensureConversationRecord(project.id, "pi", sessionId, "fixture-node");
  t.after(async () => { clearHarnessSessionCache(project.id); await rm(piPath, { force: true }); });
  const pi = listHarnesses().find((adapter) => adapter.id === "pi")!;
  const walks = t.mock.method(pi.sessions, "files");
  for (let listing = 0; listing < 3; listing++) {
    assert.equal((await listHarnessSessions(project)).find((session) => session.id === sessionId)?.draft, true);
  }
  assert.equal(walks.mock.callCount(), 1, "the folders are read once while nothing new is reported");

  // The transcript arrives and the watcher reports it: the next listing reads the folders again and finds it.
  const timestamp = new Date().toISOString();
  await mkdir(path.dirname(piPath), { recursive: true });
  await writeFile(piPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: "/Users/twin/project", timestamp })}\n${JSON.stringify({ type: "message", id: `${sessionId}-message`, parentId: null, timestamp, message: { role: "user", content: [{ type: "text", text: "Arrived" }] } })}\n`);
  await refreshHarnessSessions(project.id, [piPath]);
  const listed = (await listHarnessSessions(project)).find((session) => session.id === sessionId);
  assert.equal(listed?.path, piPath, "the reported transcript replaces the draft");
  assert.equal(walks.mock.callCount(), 2);
});

test("direct lookup reads only the selected transcript", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "joint-bob-direct-session-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = { id: randomUUID(), name: "Direct session", path: directory };
  const selectedPath = path.join(directory, "selected.jsonl");
  let listCount = 0, refreshCount = 0;
  const selected: SessionSummary = {
    id: "selected", path: selectedPath, harnessId: "pi", agentId: "pi", agentLabel: "Pi", title: "Selected",
  };
  const adapter = defineHarness({
    id: "pi", label: "Pi",
    paths: { newSession: "new", ownsSession: () => true, ownsTranscript: (filePath) => filePath === selectedPath },
    sessions: {
      files: async () => [selectedPath],
      list: async () => { listCount += 1; return [selected]; },
      refresh: async (_project, previous, files) => { refreshCount += 1; assert.deepEqual(previous, []); assert.deepEqual(files, [selectedPath]); return [selected]; },

      loadMessages: async () => [],
    },
  });
  const catalog = new HarnessSessionCatalog([adapter]);
  assert.equal((await catalog.find(project, "pi", selectedPath, "selected"))?.id, "selected");
  assert.equal(await catalog.find(project, "pi", selectedPath, "other"), undefined);
  assert.equal(refreshCount, 2);
  assert.equal(listCount, 0, "direct lookup must not scan the transcript catalog");
});

test("direct lookup resolves stale foreign paths without scanning either harness", async (t) => {
  const project = { id: randomUUID(), name: "Foreign path", path: path.join(os.homedir(), randomUUID()) };
  const sessionId = randomUUID();
  const piPath = path.join(os.homedir(), ".pi/agent/sessions", `${sessionId}.jsonl`);
  const claudePath = claudeSessionFilePath(project.path, sessionId);
  await mkdir(path.dirname(piPath), { recursive: true });
  await mkdir(path.dirname(claudePath), { recursive: true });
  const piTimestamp = new Date().toISOString();
  await writeFile(piPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: project.path, timestamp: piTimestamp })}\n${JSON.stringify({ type: "message", id: `${sessionId}-message`, parentId: null, timestamp: piTimestamp, message: { role: "user", content: [{ type: "text", text: "Selected session" }] } })}\n`);
  await writeFile(claudePath, JSON.stringify({ type: "user", sessionId, cwd: project.path, timestamp: new Date().toISOString(), message: { role: "user", content: "selected" } }) + "\n");
  t.after(async () => { await rm(piPath); await rm(path.dirname(claudePath), { recursive: true, force: true }); });
  const adapters = listHarnesses();
  for (const adapter of adapters) t.mock.method(adapter.sessions, "list", async () => { assert.fail("opening one conversation must not list the catalog"); });
  const catalog = new HarnessSessionCatalog(adapters);
  for (const [engine, filePath] of [["pi", piPath], ["claude", claudePath]] as const) {
    const foreignPath = filePath.replace(os.homedir(), "/home/retired-node");
    const found = await catalog.find(project, engine, engine === "claude" ? `claude:${foreignPath}` : foreignPath, sessionId);
    assert.equal(found?.path, engine === "claude" ? `claude:${filePath}` : filePath, `${engine} must replace the stale home with the local path`);
    assert.equal(await catalog.find(project, engine, foreignPath, randomUUID()), undefined, "file identity must match the requested conversation");
  }
  assert.equal(await catalog.find(project, "pi", "/home/other/private.jsonl", sessionId), undefined);
  assert.equal(await catalog.find({ ...project, path: "/another-project" }, "pi", piPath, sessionId), undefined, "path mapping must not bypass project membership");
});

test("direct lookup recovers a transcript by session id when its saved path is unusable", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "joint-bob-recover-session-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sessionId = randomUUID();
  const recoveredPath = path.join(directory, "old-node-project", `created_${sessionId}.jsonl`);
  await mkdir(path.dirname(recoveredPath), { recursive: true });
  await writeFile(recoveredPath, "session");
  const recovered: SessionSummary = { id: sessionId, path: `claude:${recoveredPath}`, harnessId: "claude", agentId: "claude", agentLabel: "Claude", title: "Recovered" };
  const adapter = defineHarness({
    id: "claude", label: "Claude",
    paths: {
      newSession: "claude:new", ownsSession: (sessionPath) => sessionPath.startsWith("claude:"),
      ownsTranscript: (filePath) => filePath.startsWith(`${directory}${path.sep}`),
      sessionId: (sessionPath) => sessionPath.startsWith("claude:") ? path.basename(sessionPath, ".jsonl").split("_").at(-1) : undefined,
      localize: () => path.join(directory, "missing.jsonl"),
    },
    sync: { transcriptRoot: () => directory },
    sessions: {
      files: async () => [], list: async () => [],
      refresh: async (_project, _previous, files) => files.includes(recoveredPath) ? [recovered] : [],
      loadMessages: async () => [],
    },
  });
  const catalog = new HarnessSessionCatalog([adapter]);
  const found = await catalog.find({ id: randomUUID(), name: "Recovered", path: "/new/project" }, "claude", "claude:/retired/home/.claude/session.jsonl", sessionId);
  assert.equal(found?.path, `claude:${recoveredPath}`);
});

test("opening finds a transcript the list hides because only the start command ran", async (t) => {
  const settings = await import("../src/settings.js");
  const before = settings.getSettings();
  const startPrompt = "Check main before doing any work.";
  settings.updateSettings({ ...before, conversationCommands: { ...before.conversationCommands, start: { enabled: false, prompt: startPrompt } } });
  const project = { id: randomUUID(), name: "Unstarted", path: path.join(os.homedir(), randomUUID()) };
  const sessionId = randomUUID();
  const piPath = path.join(os.homedir(), ".pi/agent/sessions", `${sessionId}.jsonl`);
  const claudePath = claudeSessionFilePath(project.path, sessionId);
  const timestamp = new Date().toISOString();
  await mkdir(path.dirname(piPath), { recursive: true });
  await mkdir(path.dirname(claudePath), { recursive: true });
  await writeFile(piPath, `${JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: project.path, timestamp })}\n${JSON.stringify({ type: "message", id: `${sessionId}-setup`, parentId: null, timestamp, message: { role: "user", content: [{ type: "text", text: startPrompt }] } })}\n`);
  await writeFile(claudePath, JSON.stringify({ type: "user", sessionId, cwd: project.path, timestamp, message: { role: "user", content: startPrompt } }) + "\n");
  t.after(async () => {
    settings.updateSettings(before);
    clearHarnessSessionCache(project.id);
    await rm(piPath);
    await rm(path.dirname(claudePath), { recursive: true, force: true });
  });
  assert.deepEqual((await listHarnessSessions(project)).filter((session) => session.id === sessionId), [], "the list still hides an unstarted conversation");
  const catalog = new HarnessSessionCatalog(listHarnesses());
  for (const [engine, filePath] of [["pi", piPath], ["claude", claudePath]] as const) {
    const sessionPath = engine === "claude" ? `claude:${filePath}` : filePath;
    assert.equal((await catalog.find(project, engine, sessionPath, sessionId))?.path, sessionPath, `${engine} reconnects by transcript path before the first prompt`);
    // A node that has the record but not the transcript lists a draft and opens it by that path.
    assert.equal((await catalog.find(project, engine, `draft:${engine}:${sessionId}`, sessionId))?.path, sessionPath, `${engine} resolves a peer's draft path to the transcript`);
    assert.equal(await catalog.find({ ...project, path: "/another-project" }, engine, `draft:${engine}:${sessionId}`, sessionId), undefined, "a draft path must not bypass project membership");
    assert.equal(await catalog.find(project, engine, `draft:${engine}:${randomUUID()}`, randomUUID()), undefined, "a draft without a transcript stays a draft");
  }
});

test("cached lists and known-file refreshes do not rescan transcript roots", async () => {
  const project = { id: randomUUID(), name: "Cached catalog", path: "/tmp/cached-catalog" };
  let scans = 0;
  const adapter = defineHarness({
    id: "pi", label: "Pi",
    paths: { newSession: "new", ownsSession: () => true, ownsTranscript: () => true },
    sessions: {
      files: async () => { scans += 1; return ["/tmp/session.jsonl"]; },
      list: async () => [{ id: "session", path: "/tmp/session.jsonl", harnessId: "pi", agentId: "pi", agentLabel: "Pi", title: "Session" }],
      refresh: async (_project, previous) => previous,
      loadMessages: async () => [],
    },
  });
  const catalog = new HarnessSessionCatalog([adapter]);

  await catalog.list(project);
  await catalog.list(project);
  await catalog.refresh(project.id, ["/tmp/session.jsonl"]);
  await catalog.list(project);

  assert.equal(scans, 0, "catalog reads never rescan transcript roots");
});

test("a watcher event published during refresh is applied incrementally", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "joint-bob-catalog-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = { id: randomUUID(), name: "Catalog overlap", path: directory };
  const sourcePath = path.join(directory, "source.jsonl"), forkPath = path.join(directory, "fork.jsonl");
  await writeFile(sourcePath, "source");
  const summary = (filePath: string): SessionSummary => ({
    id: path.basename(filePath), path: filePath, harnessId: "pi", agentId: "pi", agentLabel: "Pi", title: filePath,
  });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let refreshCount = 0, listCount = 0;
  const adapter = defineHarness({
    id: "pi", label: "Pi",
    paths: { newSession: "new", ownsSession: () => true, ownsTranscript: (filePath) => filePath.startsWith(`${directory}/`) },
    sessions: {
      files: async () => readdirSync(directory).map((file) => path.join(directory, file)),
      list: async () => { listCount += 1; return [summary(sourcePath)]; },
      refresh: async (_project, previous, files) => {
        const changed = new Set(files);
        const sessions = [...previous.filter((session) => !changed.has(session.path)), ...files.map(summary)];
        if (++refreshCount === 1) {
          // Publish during summary refresh, after its input files were chosen.
          // Synchronous publication makes the old post-refresh snapshot observe it.
          writeFileSync(forkPath, "fork");
          started.resolve();
          await release.promise;
        }
        return sessions;
      },
      loadMessages: async () => [],
    },
  });
  const catalog = new HarnessSessionCatalog([adapter]);
  assert.deepEqual((await catalog.list(project)).map((session) => session.path), [sourcePath]);
  const refreshing = catalog.refresh(project.id, [sourcePath]);
  await started.promise;
  const listing = catalog.list(project);
  release.resolve();
  await refreshing;
  assert.deepEqual((await listing).map((session) => session.path), [sourcePath]);
  assert.deepEqual((await catalog.list(project)).map((session) => session.path), [sourcePath]);
  assert.equal(listCount, 1, "cached reads do not scan again");
  await catalog.refresh(project.id, [forkPath]);
  assert.deepEqual((await catalog.list(project)).map((session) => session.path).sort(), [sourcePath, forkPath].sort());
});

test("opens looking for a conversation by id share one walk of the transcript root", async () => {
  const { RECOVERY_WALK_KEPT_MS } = await import("../src/harnesses.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-recover-walk-"));
  await mkdir(path.join(root, "folder"));
  const [known, missing, late, later] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const file = (id: string) => path.join(root, "folder", `${id}.jsonl`);
  await writeFile(file(known), "{}\n");
  let walks = 0;
  const adapter = {
    id: "walk",
    paths: {
      ownsSession: (sessionPath: string) => sessionPath.startsWith("walk:"),
      // Each walk asks this once about the transcript that is there from the start.
      ownsTranscript: (candidate: string) => { if (candidate === file(known)) walks += 1; return candidate.endsWith(".jsonl") && candidate.startsWith(root); },
      sessionId: (sessionPath: string) => path.basename(sessionPath, ".jsonl"),
    },
    sync: { transcriptRoot: () => root },
    sessions: { refresh: async (_project: unknown, _previous: unknown, files: string[]) => files.map((found) => ({ id: path.basename(found, ".jsonl"), path: `walk:${found}` })) },
  };
  const catalog = new HarnessSessionCatalog([adapter] as never);
  const find = (id: string) => catalog.find({ id: "p", name: "p", path: root } as never, "walk" as never, `draft:walk:${id}`, id);
  const realNow = Date.now;
  try {
    const found = await Promise.all([find(known), find(missing), find(known)]);
    assert.deepEqual(found.map((session) => session?.id), [known, undefined, known]);
    assert.equal(walks, 1, "three opens at once walk the root once");

    await writeFile(file(late), "{}\n");
    assert.equal(await find(late), undefined, "an answer just made serves the opens right after it");
    await catalog.refresh("p", [file(late)]);
    assert.equal((await find(late))?.id, late, "a transcript the watcher reports is looked for again");

    await writeFile(file(later), "{}\n");
    Date.now = () => realNow() + RECOVERY_WALK_KEPT_MS + 1;
    assert.equal((await find(later))?.id, later, "and the answer is made again once its time is over");
  } finally { Date.now = realNow; await rm(root, { recursive: true, force: true }); }
});
