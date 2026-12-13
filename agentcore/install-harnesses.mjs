// Installs one harness CLI at run start (the executor spawns this), the same packages Joint Bob's own installers use:
// Claude and Codex from npm (src/claude.harness.ts, src/codex-install.ts), Kiro and Antigravity from the vendors'
// official packages checked against their published sha256 (src/kiro-install.ts, src/antigravity-install.ts).
// Usage: node install-harnesses.mjs claude | codex <version> | kiro | antigravity
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const [name, version] = process.argv.slice(2);
const arch = process.arch === "arm64" ? "arm64" : "x64";
const work = mkdtempSync(path.join(os.tmpdir(), "harness-"));
const FETCH_TIMEOUT_MS = 120_000;
const FETCH_ATTEMPTS = 3;
// One fetch attempt against the network; the retries ride out a lost request or a stalled connection. Written to
// stderr synchronously, so the attempts are visible even when the process dies mid-write.
async function timedFetch(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (error) {
      if (attempt >= FETCH_ATTEMPTS) throw error;
      writeSync(2, `${url}: ${error.message}; attempt ${attempt} of ${FETCH_ATTEMPTS} failed\n`);
      await new Promise((resolve) => setTimeout(resolve, 5_000 * attempt));
    }
  }
}

const onPath = (file) => {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (existsSync(path.join(dir, file))) return true;
  return false;
};

async function download(url, sha256, file) {
  const response = await timedFetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${url}: checksum mismatch`);
  writeFileSync(file, bytes);
}

if (name === "claude") {
  if (!onPath("claude")) execFileSync("npm", ["install", "-g", "@anthropic-ai/claude-code"], { stdio: "inherit" });
  console.log(`claude ${execFileSync("claude", ["--version"], { encoding: "utf8" }).trim()}`);
} else if (name === "codex") {
  if (!version) throw new Error("Codex needs the owner's pinned version");
  // Codex refuses to start when its home folder is missing, and wants bubblewrap for its sandbox, which the image carries.
  if (!onPath("codex")) execFileSync("npm", ["install", "-g", `@openai/codex@${version}`], { stdio: "inherit" });
  mkdirSync(path.join(os.homedir(), ".codex"), { recursive: true });
  console.log(`codex ${version}`);
} else if (name === "kiro") {
  if (onPath("kiro-cli")) { console.log("kiro already installed"); rmSync(work, { recursive: true, force: true }); process.exit(0); }
  // Kiro: static musl package named by the vendor's manifest.
  const kiroBase = "https://prod.download.cli.kiro.dev/stable/";
  const kiro = await (await timedFetch(new URL("latest/manifest.json", kiroBase))).json();
  const kiroFile = `kirocli-${arch === "arm64" ? "aarch64" : "x86_64"}-linux-musl.tar.gz`;
  const kiroPackage = kiro.packages.find((item) => item.download === `${kiro.version}/${kiroFile}`);
  if (!kiroPackage) throw new Error("Kiro has no package for this architecture");
  await download(new URL(kiroPackage.download, kiroBase), kiroPackage.sha256, path.join(work, "kiro.tar.gz"));
  execFileSync("tar", ["-xzf", path.join(work, "kiro.tar.gz"), "-C", work, "kirocli/bin"]);
  for (const bin of ["kiro-cli", "kiro-cli-chat", "kiro-cli-term"]) {
    try { copyFileSync(path.join(work, "kirocli/bin", bin), path.join("/usr/local/bin", bin)); chmodSync(path.join("/usr/local/bin", bin), 0o755); } catch (error) { if (bin === "kiro-cli") throw error; }
  }
  console.log(`kiro ${kiro.version}`);
} else if (name === "antigravity") {
  if (onPath("agy")) { console.log("antigravity already installed"); rmSync(work, { recursive: true, force: true }); process.exit(0); }
  // Antigravity: GitHub release asset with its published digest.
  const release = await (await timedFetch("https://api.github.com/repos/google-antigravity/antigravity-cli/releases/latest")).json();
  const assetName = `agy_cli_linux_${arch}.tar.gz`;
  const asset = release.assets.find((item) => item.name === assetName);
  if (!asset?.digest?.startsWith("sha256:")) throw new Error("Antigravity has no verified package for this architecture");
  await download(asset.browser_download_url, asset.digest.slice(7), path.join(work, "agy.tar.gz"));
  execFileSync("tar", ["-xzf", path.join(work, "agy.tar.gz"), "-C", work, "antigravity"]);
  copyFileSync(path.join(work, "antigravity"), "/usr/local/bin/agy");
  chmodSync("/usr/local/bin/agy", 0o755);
  console.log(`antigravity ${release.tag_name}`);
} else {
  throw new Error(`Unknown harness ${name}`);
}
rmSync(work, { recursive: true, force: true });
