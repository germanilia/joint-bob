import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

const minute = 60_000;
const start = Date.parse("2026-12-30T12:00:00Z");

for (const hours of [null, 24, -1]) {
  test(hours === null ? "an unanswered automatic update starts after one minute" : hours === -1 ? "a delayed release receives a fresh warning" : "a postponed update stays paused across restart and a newer release, then starts", async (t) => {
    process.env.JOINT_BOB_DATA_DIR = `${process.env.PI_WEB_DATA_DIR}/prompt-${hours}`;
    process.env.JOINT_BOB_RELEASE = "a".repeat(40);
    process.env.JOINT_BOB_RELEASE_API = "http://127.0.0.1:1";
    delete process.env.JOINT_BOB_INSTALL_ROOT;
    delete process.env.JOINT_BOB_RELEASE_CHANNEL;
    const child = Object.assign(new EventEmitter(), { unref() {} });
    t.mock.method(childProcess, "spawn", () => child as unknown as childProcess.ChildProcess);
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    t.mock.timers.enable({ apis: ["Date"], now: start });
    let version = "99.0.0";
    let publishedAt = "2026-12-30T10:00:00Z";
    t.mock.method(globalThis, "fetch", async () => Response.json({
      tag_name: `v${version}`,
      published_at: publishedAt,
      assets: [
        { name: "joint-bob.tar.gz", browser_download_url: "https://example.invalid/archive" },
        { name: "joint-bob.tar.gz.sha256", browser_download_url: "https://example.invalid/checksum" },
      ],
    }));
    let updater: typeof import("../src/updater.js") = await import(`../src/updater.ts?prompt=${hours}`);
    updater.setAutoUpdate(true);
    await updater.scheduledTick();
    assert.equal(updater.activeUpdateJob(), null, "the first check must give the user time to respond");
    const prompt = updater.automaticUpdatePrompt();
    assert.ok(prompt);
    assert.equal(prompt.remainingMs, minute);

    let deadline = start + minute;
    if (hours === 24) {
      updater.answerAutomaticUpdatePrompt(prompt.id, hours);
      assert.throws(() => updater.answerAutomaticUpdatePrompt(prompt.id, hours), /no longer pending/i);
      updater = await import("../src/updater.ts?prompt=restarted");
      assert.equal(updater.automaticUpdatePrompt(), null);
      version = "99.0.1";
      deadline = start + 24 * 60 * minute;
    }

    t.mock.timers.setTime(deadline - 1);
    await updater.scheduledTick();
    assert.equal(updater.activeUpdateJob(), null);
    t.mock.timers.setTime(deadline);
    if (hours === -1) {
      version = "99.0.1";
      publishedAt = new Date(deadline).toISOString();
      await updater.scheduledTick();
      assert.equal(updater.activeUpdateJob(), null);
      t.mock.timers.setTime(deadline + 15 * minute);
      await updater.scheduledTick();
      assert.equal(updater.activeUpdateJob(), null);
      assert.equal(updater.automaticUpdatePrompt()?.remainingMs, minute);
      t.mock.timers.setTime(deadline + 16 * minute);
    }
    await updater.scheduledTick();
    assert.equal(updater.activeUpdateJob()?.targetVersion, version);
    assert.equal(updater.automaticUpdatePrompt(), null);
  });
}
