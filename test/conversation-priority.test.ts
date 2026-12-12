import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { belowTheApp } from "../scripts/conversation-priority.mjs";
import { defaultConversationLimits } from "../src/conversation-limit-defaults.js";

const everywhere = () => true;

// 2026-12-12: an agent's copy of the data folder ran at nice 19 and still made the Mac crawl: nice does not govern the disk
// on macOS. Conversations' agents and commands run in macOS's utility class, or at the lowest disk priority on Linux.
test("a conversation's programs run below the app: utility class on macOS, lowest disk priority (and nice when asked) on Linux", () => {
  assert.deepEqual(belowTheApp("/bin/bash", ["-c", "make"], { platform: "darwin", exists: everywhere }), { command: "/usr/sbin/taskpolicy", args: ["-c", "utility", "/bin/bash", "-c", "make"] });
  assert.deepEqual(belowTheApp("/bin/bash", ["-c", "make"], { platform: "linux", exists: everywhere }), { command: "/usr/bin/ionice", args: ["-c", "2", "-n", "7", "-t", "/bin/bash", "-c", "make"] });
  assert.deepEqual(belowTheApp("claude", ["-p"], { platform: "linux", exists: everywhere, nice: 10 }), { command: "/usr/bin/nice", args: ["-n", "10", "/usr/bin/ionice", "-c", "2", "-n", "7", "-t", "claude", "-p"] });
  assert.deepEqual(belowTheApp("claude", ["-p"], { platform: "darwin", exists: () => false }), { command: "claude", args: ["-p"] }, "no wrapper, no change");
  assert.deepEqual(belowTheApp("claude.exe", ["-p"], { platform: "win32", exists: everywhere }), { command: "claude.exe", args: ["-p"] });
});

test("the wrapper becomes the command: the process id callers hold and signal is the command's", { skip: !["darwin", "linux"].includes(process.platform) }, async () => {
  const lowered = belowTheApp("/bin/sh", ["-c", "echo $$"]);
  const child = spawn(lowered.command, lowered.args);
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.once("close", resolve));
  assert.equal(code, 0);
  assert.equal(Number(output.trim()), child.pid);
});

test("a conversation may use half the machine's cores and half its memory unless someone chose otherwise", () => {
  assert.deepEqual(defaultConversationLimits(10, 64 * 2 ** 30), { cpuCores: 5, memoryGb: 32 });
  assert.deepEqual(defaultConversationLimits(4, 15.5 * 2 ** 30), { cpuCores: 2, memoryGb: 7.7 });
  assert.deepEqual(defaultConversationLimits(1, 1 * 2 ** 30), { cpuCores: 1, memoryGb: 1 }, "never below one core and one GB");
});
