import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CODEX_VERSION } from "../src/codex-install.js";

export async function writeManagedCodexFixture(dataDirectory: string, source: string) {
  const root = path.join(dataDirectory, "harnesses", "codex");
  const executable = path.join(root, "node_modules", ".bin", "codex");
  await mkdir(path.dirname(executable), { recursive: true });
  await mkdir(path.join(root, `verified-${CODEX_VERSION}`), { recursive: true });
  await writeFile(executable, source, { mode: 0o700 });
  return root;
}
