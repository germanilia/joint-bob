import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMasterApp, installBundledMaster, currentMasterRunning } from "./launch.mjs";

const [destination] = process.argv.slice(2);
if (!destination) throw new Error("Provide the path for the Bob Master archive.");
const archive = path.resolve(destination);
const temporary = mkdtempSync(path.join(os.tmpdir(), "bob-master-package-"));
try {
  const build = path.join(temporary, "Bob Master.app");
  buildMasterApp(build, "-", true);
  mkdirSync(path.dirname(archive), { recursive: true });
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", build, archive]);
  const installed = path.join(temporary, "Applications");
  mkdirSync(installed);
  const app = path.join(installed, "Bob Master.app");
  const binary = path.join(app, "Contents", "MacOS", "BobMaster");
  installBundledMaster(app, archive);
  // A node-only release changes the plist and archive but not native inputs.
  const before = statSync(binary).ino;
  const signer = path.join(installed, ".joint-bob-master-signing-identity");
  writeFileSync(signer, "invalid identity");
  assert.throws(() => installBundledMaster(app, archive), /signing identity/);
  assert.equal(statSync(binary).ino, before);
  rmSync(signer);
  const repack = path.join(temporary, "next.zip");
  execFileSync("/usr/bin/plutil", ["-replace", "CFBundleShortVersionString", "-string", "999.1.1", path.join(build, "Contents", "Info.plist")]);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", build]);
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", build, repack]);
  installBundledMaster(app, repack);
  assert.equal(statSync(binary).ino, before, "A server-only update replaced the signed Mac app");
  writeFileSync(binary, "corrupt");
  installBundledMaster(app, archive);
  assert(statSync(path.join(app, "Contents", "Resources", "BobMaster.icns")).size > 0);
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  const plist = path.join(app, "Contents", "Info.plist");
  assert.equal(execFileSync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", plist], { encoding: "utf8" }).trim(), version);
  const receipt = path.join(temporary, "bob-master-shortcuts.json");
  const active = { pid: process.pid, show: "ctrl+option+b", failed: [] };
  assert.equal(currentMasterRunning(temporary, "cli.js"), false);
  writeFileSync(receipt, JSON.stringify(active));
  assert.equal(currentMasterRunning(temporary, "cli.js"), false);
  writeFileSync(receipt, JSON.stringify({ ...active, release: version, script: "cli.js" }));
  assert.equal(currentMasterRunning(temporary, "older/cli.js"), false);
  assert.equal(currentMasterRunning(temporary, "cli.js"), true);
  const architectures = execFileSync("/usr/bin/lipo", ["-archs", binary], { encoding: "utf8" }).trim().split(/\s+/);
  assert.deepEqual(architectures.sort(), ["arm64", "x86_64"]);
  execFileSync(binary, ["--self-test"], { stdio: "inherit" });
  // The limit is for a test that hangs. A busy build machine takes several times longer than a desk Mac.
  execFileSync(binary, ["--panel-test"], { stdio: "inherit", timeout: 180_000 });
} finally { rmSync(temporary, { recursive: true, force: true }); }
