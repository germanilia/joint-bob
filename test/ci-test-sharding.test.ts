import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const runner = path.resolve("scripts/ci-test.mjs");

function listShard(index?: string, count?: string): string[] {
  const env = { ...process.env };
  delete env.TEST_SHARD_INDEX;
  delete env.TEST_SHARD_COUNT;
  if (index !== undefined) env.TEST_SHARD_INDEX = index;
  if (count !== undefined) env.TEST_SHARD_COUNT = count;
  return execFileSync(process.execPath, [runner, "--list"], { encoding: "utf8", env }).trim().split("\n");
}

test("test shards deterministically cover every file exactly once", () => {
  const all = listShard();
  const shards = Array.from({ length: 4 }, (_, index) => listShard(String(index + 1), "4"));
  assert.ok(shards.every((files) => files.length > 0));
  assert.equal(new Set(shards.flat()).size, all.length);
  assert.deepEqual(shards.flat().sort(), all);
  assert.deepEqual(shards, Array.from({ length: 4 }, (_, index) => listShard(String(index + 1), "4")));
});

test("test sharding rejects incomplete and out-of-range settings", () => {
  for (const [index, count] of [["1", undefined], [undefined, "4"], ["0", "4"], ["5", "4"], ["x", "4"]]) {
    const env = { ...process.env, ...(index === undefined ? {} : { TEST_SHARD_INDEX: index }), ...(count === undefined ? {} : { TEST_SHARD_COUNT: count }) };
    if (index === undefined) delete env.TEST_SHARD_INDEX;
    if (count === undefined) delete env.TEST_SHARD_COUNT;
    const result = spawnSync(process.execPath, [runner, "--list"], { encoding: "utf8", env });
    assert.notEqual(result.status, 0, `accepted shard index ${index} of ${count}`);
    assert.match(result.stderr, /TEST_SHARD_INDEX and TEST_SHARD_COUNT/);
  }
});

test("a test file that leaves something open still ends the run", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-ci-open-handle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "open-handle.test.mjs");
  writeFileSync(file, 'import test from "node:test";\ntest("leaves a timer running", () => { setInterval(() => {}, 1000); });\n');
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "TEST_SHARD_INDEX", "TEST_SHARD_COUNT"]) delete env[key];
  const result = spawnSync(process.execPath, [runner, file], { encoding: "utf8", env, timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ok 1 - leaves a timer running$/m);
});
