import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { frameworkStatus, keepFrameworkCurrent, latestFramework, pinFramework } from "../src/server/aidlc-framework.js";
import { addProject } from "../src/store.js";
import { installFakeAidlc } from "./fake-aidlc.js";

test("the version of AWS's AI-DLC is shown and pinned", async (t) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "aidlc-fake-"));
  const PATH = process.env.PATH;
  const real = globalThis.fetch;
  t.after(() => { process.env.PATH = PATH; globalThis.fetch = real; });
  globalThis.fetch = (async () => new Response(JSON.stringify({ version: "2.12.0" }))) as typeof fetch;
  const project = await addProject("Framework", await mkdtemp(path.join(os.tmpdir(), "aidlc-framework-")), { writeInstructions: false });
  const calls = async () => (await readFile(path.join(bin, "calls"), "utf8")).trim().split("\n");

  // Not on this machine: the newest version is still known, and a pin says what is missing.
  assert.deepEqual(await frameworkStatus(project), { installed: null, latest: "2.12.0", updateAvailable: false, problem: null, pinned: null, files: [], outcome: null });
  await assert.rejects(pinFramework(project, "2.12.0"), /not installed on this machine/);

  await installFakeAidlc(bin);
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  for (const [folder, distribution] of [[".claude", "claude"], [".kiro", "kiro-ide"]]) {
    await mkdir(path.join(project.path, folder, "tools", "data"), { recursive: true });
    await writeFile(path.join(project.path, folder, "tools", "data", "aidlc-stamp.json"), JSON.stringify({ distribution, frameworkVersion: "2.11.5" }));
  }
  const behind = await frameworkStatus(project);
  assert.deepEqual([behind.installed, behind.latest, behind.updateAvailable], ["2.11.5", "2.12.0", true]);
  assert.deepEqual(behind.files, [{ harness: "claude", version: "2.11.5" }, { harness: "kiro", version: "2.11.5" }]);

  // A pin brings the files of every agent along, and AWS's refusal is said in words.
  await pinFramework(project, "2.9.0");
  assert.equal((await frameworkStatus(project)).pinned, "2.9.0");
  assert.deepEqual((await calls()).filter((call) => call.startsWith("config --harness")), ["claude", "kiro"].map((harness) => `config --harness ${harness} --project-dir ${project.path} --yes --json`));
  await assert.rejects(pinFramework(project, "9.9.9"), /AWS has no release 9\.9\.9/);
  assert.deepEqual((await frameworkStatus(project)).outcome, { ok: false, message: "AWS has no release 9.9.9 that can be installed" });

  await pinFramework(project, null);
  assert.equal(existsSync(path.join(project.path, ".aidlc-version")), false);
});

test("AI-DLC is kept at AWS's newest release like the other agent tools", async (t) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "aidlc-fake-"));
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  // No project here uses AI-DLC and the tool is not installed, so nothing is installed for it.
  assert.equal(await keepFrameworkCurrent(), null);

  await installFakeAidlc(bin);
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const calls = async () => (await readFile(path.join(bin, "calls"), "utf8")).trim().split("\n");
  assert.equal(await keepFrameworkCurrent(), "2.12.0");
  assert.ok((await calls()).includes("update --json"));

  // A check made just now is not repeated by the next conversation.
  const before = (await calls()).length;
  await latestFramework();
  assert.equal((await calls()).length, before);

  await writeFile(path.join(bin, "installed"), "2.11.5\n");
  await writeFile(path.join(bin, "broken"), "");
  await assert.rejects(latestFramework(true), /no space left/);
  await rm(path.join(bin, "broken"));
  await latestFramework(true);
  assert.equal((await readFile(path.join(bin, "installed"), "utf8")).trim(), "2.12.0");
});
