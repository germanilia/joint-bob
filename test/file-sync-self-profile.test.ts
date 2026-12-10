import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { profileIfRequested, WORKER_PROFILE_FILE, WORKER_PROFILE_REQUEST } from "../src/file-sync/self-profile.js";

test("the file-sync worker profiles itself when a request file is there, and only then", async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "jb-fs-profile-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(await profileIfRequested(directory), false, "no request, no profile");
  assert.equal(existsSync(path.join(directory, WORKER_PROFILE_FILE)), false);

  writeFileSync(path.join(directory, WORKER_PROFILE_REQUEST), "1");
  let spins = 0;
  const busy = setInterval(() => { for (let index = 0; index < 1e5; index++) spins += index % 7; }, 5);
  try {
    assert.equal(await profileIfRequested(directory), true);
  } finally { clearInterval(busy); }
  assert.ok(spins > 0);
  assert.equal(existsSync(path.join(directory, WORKER_PROFILE_REQUEST)), false, "the request is taken up once");
  const profile = JSON.parse(readFileSync(path.join(directory, WORKER_PROFILE_FILE), "utf8")) as { nodes: unknown[]; samples: unknown[] };
  assert.ok(profile.nodes.length > 0 && profile.samples.length > 0, "a CPU profile with samples");
  assert.equal(await profileIfRequested(directory), false, "a taken request is not taken again");
});
