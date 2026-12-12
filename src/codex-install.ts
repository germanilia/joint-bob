import { accessSync, constants, existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveDataDirectory } from "./data-directory.js";
import { connectCodex } from "./harnesses/codex/transport.js";
import { execFile, spawn } from "./subprocess.js";

export const CODEX_VERSION = "0.177.1";
export const codexAppServerArgs = ["app-server", "--listen", "stdio://", "--disable", "apps", "--disable", "hooks", "--disable", "plugins", "--disable", "remote_plugin"];
const execute = promisify(execFile);
const bin = path.join("node_modules", ".bin", "codex");
function installRoot() { return path.join(resolveDataDirectory(), "harnesses", "codex"); }
export function managedCodexExecutable() { return path.join(installRoot(), bin); }
export const codexNotInstalled = "Joint Bob’s managed Codex is not installed on this node. Open Settings → Connections → OpenAI Codex to install it and sign in.";

export function managedCodexInstalled() {
  const root = installRoot();
  try {
    accessSync(path.join(root, `verified-${CODEX_VERSION}`), constants.R_OK);
    accessSync(path.join(root, bin), constants.X_OK);
    return true;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

async function verifyInstallation(executable: string, home: string) {
  const config = path.join(home, ".codex");
  await mkdir(config, { recursive: true, mode: 0o700 });
  const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: config };
  const { stdout } = await execute(executable, ["--version"], { cwd: home, env, timeout: 15_000, killSignal: "SIGKILL" });
  if (stdout.trim() !== `codex-cli ${CODEX_VERSION}`) throw new Error("Unexpected managed Codex version.");
  const { stopProcessGroup } = await import("./harnesses/process-lifecycle.js");
  const child = spawn(executable, codexAppServerArgs, { cwd: home, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  const rpc = connectCodex(child, () => {}, async () => { throw new Error("Unexpected request while verifying Codex installation."); });
  try {
    await rpc.initialize();
    const result = await rpc.request<{ requiresOpenaiAuth?: boolean }>("account/read", { refreshToken: false });
    if (typeof result?.requiresOpenaiAuth !== "boolean") throw new Error("Managed Codex did not answer its account status check.");
  } finally {
    child.stdin.end();
    if (child.pid) await stopProcessGroup(child, "Managed Codex verification");
    await rpc.closed;
  }
}

async function install() {
  const root = installRoot();
  await mkdir(path.dirname(root), { recursive: true });
  const staging = await mkdtemp(`${root}-staging-`);
  const backup = `${staging}-previous`;
  try {
    // npm checks registry integrity and selects the official platform package. No install scripts or external CLI are needed.
    await execute("npm", ["install", "--no-save", "--package-lock=false", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org", "--prefix", staging, `@openai/codex@${CODEX_VERSION}`], {
      cwd: staging, env: { PATH: process.env.PATH, HOME: staging }, timeout: 10 * 60_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
    });
    const home = path.join(staging, "verification-home");
    await verifyInstallation(path.join(staging, bin), home);
    await rm(home, { recursive: true });
    await rm(path.join(staging, ".npm"), { recursive: true, force: true });
    await mkdir(path.join(staging, `verified-${CODEX_VERSION}`));
    await chmod(staging, 0o755);
    const previous = existsSync(root);
    if (previous) await rename(root, backup);
    try { await rename(staging, root); }
    catch (error) { if (previous) await rename(backup, root); throw error; }
    if (previous) await rm(backup, { recursive: true, force: true });
  } finally { await rm(staging, { recursive: true, force: true }); }
}

let installing: Promise<void> | undefined;
export function installManagedCodex(): Promise<void> {
  installing ??= install().finally(() => { installing = undefined; });
  return installing;
}
