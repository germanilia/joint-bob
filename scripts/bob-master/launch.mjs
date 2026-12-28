import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const sources = fileURLToPath(new URL(".", import.meta.url));
const swift = ["Bridge.swift", "Desktop.swift", "AppAccess.swift", "BrowserTab.swift", "BrowserPage.swift", "LinkWorkbook.swift", "Learning.swift", "Interaction.swift", "Scroll.swift", "Tour.swift", "Visual.swift", "Moves.swift", "Sight.swift", "Drawing.swift", "Dictation.swift", "MacActions.swift", "MacControls.swift", "MacSettings.swift", "Voice.swift", "Ears.swift", "VoicePanel.swift", "Main.swift"];
const icon = path.resolve(sources, "../../public/icon.svg");
const archive = path.join(sources, "BobMaster.zip");
const execute = promisify(execFile);

export function bundledMasterAvailable() {
  return process.platform === "darwin" && existsSync(archive);
}

function run(command, args, message, timeout = 120_000) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout });
  if (result.status !== 0) {
    const detail = result.stderr?.trim();
    throw new Error([message, detail || result.error?.message].filter(Boolean).join(" "));
  }
}

function buildIcon(temporary, contents) {
  const iconset = path.join(temporary, "BobMaster.iconset");
  const resources = path.join(contents, "Resources");
  mkdirSync(iconset);
  mkdirSync(resources, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const edge = String(size * scale);
      const file = path.join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`);
      run("/usr/bin/sips", ["-s", "format", "png", "-z", edge, edge, icon, "--out", file], "Could not render the Bob Master icon.");
    }
  }
  run("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", path.join(resources, "BobMaster.icns")], "Could not make the Bob Master icon.");
}

export function buildMasterApp(bundle, identity, universal = false) {
  const contents = path.join(bundle, "Contents");
  const binary = path.join(contents, "MacOS", "BobMaster");
  mkdirSync(path.dirname(binary), { recursive: true });
  copyFileSync(path.join(sources, "Info.plist"), path.join(contents, "Info.plist"));
  run("/usr/bin/plutil", ["-insert", "CFBundleShortVersionString", "-string", version, path.join(contents, "Info.plist")], "Could not set the Bob Master version.");
  const architectures = universal ? ["arm64", "x86_64"] : [process.arch === "arm64" ? "arm64" : "x86_64"];
  const temporary = mkdtempSync(path.join(os.tmpdir(), "bob-master-swift-"));
  try {
    buildIcon(temporary, contents);
    const binaries = architectures.map(arch => {
      const output = universal ? path.join(temporary, arch) : binary;
      // The limit is for a compiler that hangs. On a busy Mac a build of one minute takes several.
      run("/usr/bin/xcrun", ["swiftc", "-swift-version", "5", "-target", `${arch}-apple-macos13.0`, "-parse-as-library",
        "-o", output, ...swift.map(name => path.join(sources, name))], "Could not build Bob Master.", 600_000);
      return output;
    });
    if (universal) run("/usr/bin/lipo", ["-create", ...binaries, "-output", binary], "Could not combine the Mac binaries.");
  } finally { rmSync(temporary, { recursive: true, force: true }); }
  run("/usr/bin/codesign", ["--force", "--sign", identity, bundle], "Could not sign Bob Master.");
}

// Preserve the existing signed executable across node-only releases. Changes
// to native code, packaging, architecture or the selected signer must reinstall.
function nativeBuild(architecture, identity) {
  const hash = createHash("sha256").update(architecture).update(identity);
  for (const name of [...swift, "Info.plist", "launch.mjs"]) {
    hash.update(name).update(readFileSync(path.join(sources, name)));
  }
  return hash.update(readFileSync(icon)).digest("hex");
}

function installMasterApp(bundle, build, prepare) {
  const directory = path.dirname(bundle);
  const marker = path.join(directory, ".joint-bob-master-build");
  const legacyMarker = path.join(bundle, "Contents", "Resources", "build");
  if (existsSync(bundle) && existsSync(marker) && readFileSync(marker, "utf8") === build && validBundle(bundle)) return false;
  if (existsSync(bundle) && !existsSync(marker) && !existsSync(legacyMarker)) throw new Error("Another Bob Master.app occupies the installation path.");
  const temporary = mkdtempSync(path.join(directory, ".bob-master-"));
  const app = path.join(temporary, path.basename(bundle)), backup = path.join(temporary, "previous.app");
  try {
    prepare(app, temporary);
    if (!validBundle(app)) throw new Error("Could not verify the Bob Master application.");
    const nextMarker = path.join(temporary, "build");
    writeFileSync(nextMarker, build, { mode: 0o600 });
    if (existsSync(bundle)) renameSync(bundle, backup);
    try {
      renameSync(app, bundle);
      renameSync(nextMarker, marker);
      return true;
    } catch (error) {
      if (existsSync(bundle)) renameSync(bundle, app);
      if (existsSync(backup)) renameSync(backup, bundle);
      throw error;
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

function validBundle(app) {
  const result = spawnSync("/usr/bin/codesign", ["--verify", "--strict", '-R=identifier "com.joint-bob.master"', app], {
    stdio: "ignore", timeout: 10_000,
  });
  return result.status === 0;
}

function signingIdentity(bundle) {
  const file = path.join(path.dirname(bundle), ".joint-bob-master-signing-identity");
  if (!existsSync(file)) return process.env.JOINT_BOB_MASTER_SIGN_IDENTITY || "-";
  const fingerprint = readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9]{40}$/i.test(fingerprint)) throw new Error("Invalid Bob Master signing identity fingerprint.");
  return fingerprint;
}

export function installBundledMaster(bundle, sourceArchive = archive) {
  const identity = signingIdentity(bundle);
  return installMasterApp(bundle, nativeBuild("universal", identity), (app, temporary) => {
    run("/usr/bin/ditto", ["-x", "-k", sourceArchive, temporary], "Could not unpack Bob Master.");
    if (identity !== "-") {
      if (!validBundle(app)) throw new Error("The packaged Bob Master signature is invalid.");
      run("/usr/bin/codesign", ["--force", "--sign", identity, app], "Could not sign Bob Master with the configured identity.");
    }
  });
}

function launchArguments(packageRoot, rawUrl, dataDirectory) {
  const url = new URL(rawUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Enter a Joint Bob HTTP or HTTPS URL without credentials or query parameters.");
  }
  const script = path.join(packageRoot, "dist", "bob-master", "cli.js");
  if (!existsSync(script)) throw new Error("Build Joint Bob before starting Bob Master.");
  return { script, dataDirectory, args: ["--args", process.execPath, script, url.href, dataDirectory, version] };
}

function userBundle() {
  const directory = path.join(os.homedir(), "Applications");
  mkdirSync(directory, { recursive: true });
  return path.join(directory, "Bob Master.app");
}

// What the companion wrote down when it opened, while it runs.
function runningMaster(dataDirectory) {
  try {
    const status = JSON.parse(readFileSync(path.join(dataDirectory, "bob-master-shortcuts.json"), "utf8"));
    if (!Number.isInteger(status.pid) || status.pid <= 0) return;
    process.kill(status.pid, 0);
    return status;
  } catch (error) {
    if (["ENOENT", "ESRCH", "EPERM"].includes(error.code)) return;
    throw error;
  }
}

function masterPid(dataDirectory, script) {
  const status = runningMaster(dataDirectory);
  return status?.release === version && status.script === script && status.pid;
}

export function currentMasterRunning(dataDirectory, script) {
  return Boolean(masterPid(dataDirectory, script));
}

async function openMaster(bundle, { dataDirectory, script, args }, replaced, quiet = false) {
  // Launch Services otherwise reactivates the old executable and ignores the new bridge arguments.
  const previous = masterPid(dataDirectory, script);
  const flags = previous && !replaced ? [] : ["-n"];
  // A quiet start leaves the app the person works in where it is.
  await execute("/usr/bin/open", [...flags, ...(quiet ? ["-g"] : []), "-a", bundle, ...args, ...(quiet ? ["--quiet"] : [])], { timeout: 10_000 }).catch(() => {
    throw new Error("macOS could not open Bob Master. Check that you are signed in on the Mac.");
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    const pid = masterPid(dataDirectory, script);
    if (pid && (!replaced || pid !== previous)) return version;
    await delay(100);
  }
  throw new Error("Bob Master did not confirm startup. Quit Bob Master from the Bob menu and open it again.");
}

export async function openBundledMaster(packageRoot, url, dataDirectory, quiet = false) {
  if (!bundledMasterAvailable()) throw new Error("Bob Master is unavailable in this installation.");
  const launch = launchArguments(packageRoot, url, dataDirectory);
  const bundle = userBundle();
  const replaced = installBundledMaster(bundle);
  return openMaster(bundle, launch, replaced, quiet);
}

// What a Mac tool prints. It ends with 1 when it finds nothing.
async function found(command, args) {
  const { stdout } = await execute(command, args).catch(error => {
    if (error.code === 1) return { stdout: "" };
    throw error;
  });
  return stdout.trim();
}

// The companion that still runs from another release, as it does after an update.
export async function outdatedMaster(packageRoot, dataDirectory) {
  const status = runningMaster(dataDirectory);
  if (!status || (status.release === version && status.script === path.join(packageRoot, "dist", "bob-master", "cli.js"))) return;
  // Its process number may belong to another program by now.
  const name = await found("/bin/ps", ["-o", "comm=", "-p", String(status.pid)]);
  return name.endsWith("/BobMaster") ? status : undefined;
}

// The companion keeps its helper through a call and for two minutes after a request, so without one it has nothing to
// do. A companion whose release is gone can do nothing any more.
export async function masterFree({ pid, script }) {
  return !existsSync(script) || !await found("/usr/bin/pgrep", ["-P", String(pid)]);
}

// Opens the companion again from this release, as soon as it is free, with the address it was opened with. The files of
// its own release go with a later update, and every request fails from then on.
export async function reopenOutdatedMaster(packageRoot, url, dataDirectory) {
  if (!bundledMasterAvailable()) return;
  while (true) {
    const outdated = await outdatedMaster(packageRoot, dataDirectory);
    if (!outdated) return;
    if (await masterFree(outdated)) return openBundledMaster(packageRoot, outdated.url ?? url, dataDirectory, true);
    await delay(15_000, undefined, { ref: false });
  }
}

export async function launchMaster(packageRoot, args) {
  if (process.platform !== "darwin") throw new Error("Bob Master requires macOS.");
  if (args.length > 1) throw new Error("Usage: joint-bob master [Joint Bob URL]");
  const url = args[0] ?? "http://127.0.0.1:8787";
  const dataDirectory = path.resolve(process.env.JOINT_BOB_DATA_DIR ?? process.env.PI_WEB_DATA_DIR ?? path.join(os.homedir(), ".joint-bob"));
  if (bundledMasterAvailable()) return openBundledMaster(packageRoot, url, dataDirectory);
  const launch = launchArguments(packageRoot, url, dataDirectory);
  const bundle = userBundle();
  const identity = signingIdentity(bundle);
  const replaced = installMasterApp(bundle, nativeBuild(process.arch, identity), app => buildMasterApp(app, identity));
  return openMaster(bundle, launch, replaced);
}
