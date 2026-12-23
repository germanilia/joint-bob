import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { masterFree, outdatedMaster } from "../scripts/bob-master/launch.mjs";
import packageJson from "../package.json" with { type: "json" };

// Stands in for a running Bob Master: a process with its name that has a helper until it hears a line.
async function companion() {
  const program = `
    const { spawn } = require("node:child_process");
    const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    helper.on("spawn", () => console.log("helping"));
    helper.on("exit", () => console.log("alone"));
    process.stdin.once("data", () => helper.kill());
    process.stdin.on("end", () => { helper.kill(); process.exit(); });`;
  const child = spawn(process.execPath, ["-e", program], { argv0: "/Applications/Bob Master.app/Contents/MacOS/BobMaster", stdio: ["pipe", "pipe", "inherit"] });
  await once(child.stdout, "data");
  return child;
}

test("Joint Bob opens Bob Master again after an update, once it has nothing to do", { skip: process.platform !== "darwin" && "Bob Master runs on macOS." }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bob-master-launch-"));
  const older = path.join(directory, "older", "dist", "bob-master", "cli.js"), current = path.join(directory, "current");
  const write = (status: object) => writeFile(path.join(directory, "bob-master-shortcuts.json"), JSON.stringify({ show: "ctrl+option+b", failed: [], ...status }));
  const master = await companion();
  try {
    await mkdir(path.dirname(older), { recursive: true });
    await writeFile(older, "");
    assert.equal(await outdatedMaster(current, directory), undefined, "Nothing runs yet.");
    await write({ pid: process.pid, release: "2.0.0", script: older });
    assert.equal(await outdatedMaster(current, directory), undefined, "Another program has the process number of a Bob Master that is gone.");
    await write({ pid: master.pid, release: packageJson.version, script: path.join(current, "dist", "bob-master", "cli.js") });
    assert.equal(await outdatedMaster(current, directory), undefined, "It runs from this release already.");

    await write({ pid: master.pid, release: "2.0.0", script: older, url: "https://bob.example.com/" });
    const outdated = await outdatedMaster(current, directory);
    assert.equal(outdated?.pid, master.pid);
    assert.equal(outdated?.url, "https://bob.example.com/", "The address the person opened it with stays.");
    assert.equal(await masterFree(outdated!), false, "It has its helper, as it does through a call and a request.");
    await rm(older);
    assert.equal(await masterFree(outdated!), true, "Without the files of its release it can do nothing any more.");
    await writeFile(older, "");
    master.stdin.write("stop\n");
    await once(master.stdout, "data");
    assert.equal(await masterFree(outdated!), true);
  } finally {
    master.stdin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
