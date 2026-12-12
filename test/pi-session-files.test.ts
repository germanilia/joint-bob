import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { piSessionFiles } from "../src/pi-service.js";
import { updateSettings } from "../src/settings.js";
import { countingAsync } from "./perf-statement-counter.js";

// 2026-12-12: each listing read the Pi session folder setting once per working folder of the project, and each read
// built every setting afresh. With a working folder per worktree, that was 0.5 s of every 30 s on the Mac.
test("a project's Pi transcripts are found with one read of the settings, however many worktrees it has", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-pi-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessions = path.join(root, "sessions");
  updateSettings({ pi: { executable: "", configPath: path.join(root, "pi"), sessionPath: sessions } });
  const project = { path: path.join(root, "project"), additionalPaths: Array.from({ length: 60 }, (_, index) => path.join(root, "worktrees", `wt-${index}`)) };
  const ownFolder = path.join(sessions, `--${project.additionalPaths[7].replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
  await mkdir(ownFolder, { recursive: true });
  await writeFile(path.join(sessions, "2026-12-12T10-00-00-000Z_flat.jsonl"), "{}\n");
  await writeFile(path.join(sessions, "2026-12-12T10-00-00-000Z_flat.sync-conflict-20261212-100000-ABCDEFG.jsonl"), "{}\n");
  await writeFile(path.join(sessions, "notes.txt"), "not a transcript\n");
  await writeFile(path.join(ownFolder, "2026-12-12T11-00-00-000Z_nested.jsonl"), "{}\n");

  const listed = await countingAsync(() => piSessionFiles(project));
  assert.deepEqual(listed.result.sort(), [path.join(sessions, "2026-12-12T10-00-00-000Z_flat.jsonl"), path.join(ownFolder, "2026-12-12T11-00-00-000Z_nested.jsonl")].sort());
  // Every read of the settings asks whether they changed since they were kept, which reads the database's change counter.
  const settingsReads = listed.statements.filter((sql) => sql.includes("data_version")).length;
  assert.ok(settingsReads <= 2, `the settings were read ${settingsReads} times for ${project.additionalPaths.length + 1} working folders`);
});
