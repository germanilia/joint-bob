import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = path.resolve("scripts/smoke-release-package.mjs");
const commit = "0123456789abcdef0123456789abcdef01234567";

async function fixture(t: TestContext, version = "1.2.3") {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-packaged-smoke-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "dist"));
  await writeFile(path.join(root, "dist/server.js"), `
    const { createServer } = require('node:http');
    if (process.env.JOINT_BOB_RELEASE) throw Error('Installed-node harness updates must stay off during smoke');
    let attempts = 0;
    const server = createServer((request, response) => {
      if (request.url !== '/api/health') return response.writeHead(404).end();
      if (attempts++ === 0) return response.writeHead(503).end();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', version: ${JSON.stringify(version)}, release: process.env.MASTER_BOB_RELEASE }));
    });
    server.listen(Number(process.env.PORT), process.env.JOINT_BOB_BIND_HOST, () => {
      console.log('Joint Bob listening on http://127.0.0.1:' + server.address().port);
    });
  `);
  return () => exec(process.execPath, [script, "1.2.3", commit], { cwd: root, timeout: 10_000 });
}

test("packaged smoke waits for ready health and checks the release identity", async (t) => {
  const run = await fixture(t);
  await run();
});

test("packaged smoke fails on the wrong version", async (t) => {
  const run = await fixture(t, "1.2.2");
  await assert.rejects(run, /Expected packaged health/);
});

test("packaged smoke fails if the entry point cannot start", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-packaged-missing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(exec(process.execPath, [script, "1.2.3", commit], { cwd: root, timeout: 10_000 }), /Packaged server exited/);
});
