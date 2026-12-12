import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { defaultConversationLimits } from "../src/conversation-limit-defaults.js";

/** Opens the settings store in a fresh process for `dataDir`, as a node starting on a new release does. */
function startNode(dataDir: string): void {
  execFileSync(process.execPath, ["--import", "tsx", "-e", "const { settingsDatabase } = await import('./src/settings-store.ts'); settingsDatabase();"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, JOINT_BOB_DATA_DIR: dataDir, JOINT_BOB_SECRET_KEY: Buffer.alloc(32, 7).toString("base64") },
    stdio: "pipe",
  });
}
function stored(dataDir: string): Record<string, string> {
  const db = new DatabaseSync(path.join(dataDir, "node.db"), { readOnly: true });
  try {
    return Object.fromEntries((db.prepare("SELECT key, value FROM node_settings WHERE key IN ('conversationCpuLimitCores', 'conversationMemoryLimitGb')").all() as Array<{ key: string; value: string }>).map((row) => [row.key, row.value]));
  } finally { db.close(); }
}
function seed(dataDir: string, values: Record<string, string>): void {
  const db = new DatabaseSync(path.join(dataDir, "node.db"));
  db.exec("CREATE TABLE node_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)");
  for (const [key, value] of Object.entries(values)) db.prepare("INSERT INTO node_settings VALUES (?, ?, 0, '2026-12-01T00:00:00.000Z')").run(key, value);
  db.close();
}

// Every Settings save wrote "unlimited" for both limits without anyone choosing it, so existing nodes had none.
test("existing nodes get the default limits once; a limit someone set stays, and one switched off later stays off", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-limits-migration-"));
  try {
    const defaults = defaultConversationLimits();
    const upgraded = path.join(root, "upgraded");
    const chosen = path.join(root, "chosen");
    for (const dir of [upgraded, chosen]) execFileSync("mkdir", ["-p", dir]);
    seed(upgraded, { conversationCpuLimitCores: "unlimited", conversationMemoryLimitGb: "unlimited" });
    seed(chosen, { conversationCpuLimitCores: "2", conversationMemoryLimitGb: "6" });
    startNode(upgraded);
    startNode(chosen);
    assert.deepEqual(stored(upgraded), { conversationCpuLimitCores: String(defaults.cpuCores), conversationMemoryLimitGb: String(defaults.memoryGb) });
    assert.deepEqual(stored(chosen), { conversationCpuLimitCores: "2", conversationMemoryLimitGb: "6" }, "the homeserver's 2 cores and 6 GB stay");

    const db = new DatabaseSync(path.join(upgraded, "node.db"));
    db.prepare("UPDATE node_settings SET value = 'unlimited' WHERE key = 'conversationMemoryLimitGb'").run();
    db.close();
    startNode(upgraded);
    assert.equal(stored(upgraded).conversationMemoryLimitGb, "unlimited", "switching a limit off after the upgrade is kept");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
