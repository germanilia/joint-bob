import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMasterApp, installBundledMaster } from "./launch.mjs";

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
  writeFileSync(binary, "corrupt");
  installBundledMaster(app, archive);
  assert(statSync(path.join(app, "Contents", "Resources", "BobMaster.icns")).size > 0);
  const architectures = execFileSync("/usr/bin/lipo", ["-archs", binary], { encoding: "utf8" }).trim().split(/\s+/);
  assert.deepEqual(architectures.sort(), ["arm64", "x86_64"]);
  execFileSync(binary, ["--self-test"], { stdio: "inherit" });
} finally { rmSync(temporary, { recursive: true, force: true }); }
