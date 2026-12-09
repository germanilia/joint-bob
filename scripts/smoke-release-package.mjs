import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const [version, release] = process.argv.slice(2);
assert.match(version ?? "", /^\d+\.\d+\.\d+$/);
assert.match(release ?? "", /^[0-9a-f]{40}$/);
const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-package-smoke-"));
const child = spawn(process.execPath, ["dist/server.js"], {
  env: {
    PATH: process.env.PATH,
    HOME: root,
    PI_WEB_DATA_DIR: path.join(root, "data"),
    JOINT_BOB_BIND_HOST: "127.0.0.1",
    JOINT_BOB_FILE_SYNC: "0",
    // Report the candidate SHA without triggering first-boot installs of managed harnesses.
    MASTER_BOB_RELEASE: release,
    PORT: "0",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
const closed = once(child, "close");
const signal = AbortSignal.timeout(30_000);
const deadline = setTimeout(() => child.kill("SIGKILL"), 30_000);
const lines = createInterface({ input: child.stdout });
const listening = new Promise((resolve, reject) => {
  lines.on("line", (line) => {
    console.log(line);
    const match = /^Joint Bob listening on http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
    if (match) resolve(`http://127.0.0.1:${match[1]}/api/health`);
  });
  closed.then(([code, killedBy]) => reject(new Error(`Packaged server exited (${killedBy ?? code}) before listening`)), reject);
});

try {
  const health = await listening;
  for (;;) {
    const response = await fetch(health, { signal });
    if (response.status === 503) {
      await response.body.cancel();
      await delay(250, undefined, { signal });
      continue;
    }
    assert.equal(response.status, 200, "Packaged health HTTP status");
    assert.deepEqual(await response.json(), { status: "ok", version, release }, "Expected packaged health to report the candidate version and commit");
    console.log(`Packaged Joint Bob ${version} (${release}) is healthy.`);
    break;
  }
} finally {
  child.kill("SIGTERM");
  try { await closed; }
  finally {
    clearTimeout(deadline);
    await rm(root, { recursive: true, force: true });
  }
}
