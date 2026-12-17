import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sources = fileURLToPath(new URL(".", import.meta.url));
const swift = ["Bridge.swift", "Desktop.swift", "Main.swift"];

function run(command, args, help) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(result.error?.message ?? help ?? `${command} failed`);
}

export function buildMasterApp(bundle, identity) {
  const contents = path.join(bundle, "Contents");
  const binary = path.join(contents, "MacOS", "BobMaster");
  mkdirSync(path.dirname(binary), { recursive: true });
  copyFileSync(path.join(sources, "Info.plist"), path.join(contents, "Info.plist"));
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  run("/usr/bin/xcrun", ["swiftc", "-swift-version", "5", "-target", `${arch}-apple-macos13.0`, "-parse-as-library",
    "-o", binary, ...swift.map(name => path.join(sources, name))], "Could not build Bob Master. Check Xcode Command Line Tools and the compiler output.");
  run("/usr/bin/codesign", ["--force", "--sign", identity, bundle]);
}

function installMasterApp(bundle, identity) {
  const hash = createHash("sha256").update(identity).update(process.arch);
  for (const name of [...swift, "Info.plist"]) hash.update(readFileSync(path.join(sources, name)));
  const build = hash.digest("hex"), marker = path.join(bundle, "Contents", "Resources", "build");
  if (existsSync(marker) && readFileSync(marker, "utf8") === build) return;
  if (existsSync(bundle) && !existsSync(marker)) throw new Error("Another Bob Master.app occupies the installation path.");
  const temporary = mkdtempSync(path.join(path.dirname(bundle), ".bob-master-"));
  const app = path.join(temporary, path.basename(bundle)), backup = path.join(temporary, "previous.app");
  try {
    const resources = path.join(app, "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(path.join(resources, "build"), build);
    buildMasterApp(app, identity);
    if (existsSync(bundle)) renameSync(bundle, backup);
    try { renameSync(app, bundle); }
    catch (error) {
      if (existsSync(backup)) renameSync(backup, bundle);
      throw error;
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

export function launchMaster(packageRoot, args) {
  if (process.platform !== "darwin") throw new Error("Bob Master requires macOS.");
  if (args.length > 1) throw new Error("Usage: joint-bob master [Joint Bob URL]");
  const url = new URL(args[0] ?? "http://127.0.0.1:8787");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Enter a Joint Bob HTTP or HTTPS URL without credentials or query parameters.");
  }
  const script = path.join(packageRoot, "dist", "bob-master", "cli.js");
  if (!existsSync(script)) throw new Error("Build Joint Bob before starting Bob Master.");
  const dataDirectory = path.resolve(process.env.JOINT_BOB_DATA_DIR ?? process.env.PI_WEB_DATA_DIR ?? path.join(os.homedir(), ".joint-bob"));
  const directory = path.join(os.homedir(), "Applications");
  mkdirSync(directory, { recursive: true });
  const bundle = path.join(directory, "Bob Master.app");
  installMasterApp(bundle, process.env.JOINT_BOB_MASTER_SIGN_IDENTITY || "-");
  run("/usr/bin/open", ["-a", bundle, "--args", process.execPath, script, url.href, dataDirectory]);
}
