import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { callCodexShell } from "../src/harnesses/codex/shell.js";

test("Codex managed Bash uses the scoped shell shim and does not run denied or cancelled calls", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "jb-codex-shell-"));
  const shim = path.join(cwd, "fixture-shell");
  const controller = new AbortController();
  try {
    await writeFile(shim, `#!${process.execPath}\nrequire('node:fs').appendFileSync('calls',process.argv[3]+'\\n'); console.log(process.env.JB_FIXTURE_SCOPE);\n`, { mode: 0o700 });
    const invoke = (check: Parameters<typeof callCodexShell>[3]) => callCodexShell({ command: "original" }, cwd,
      { ...process.env, JOINT_BOB_TASK_SHELL: shim, JB_FIXTURE_SCOPE: "scoped synthetic shell" }, check, controller.signal);
    const denied = await invoke(async () => ({ action: "block", reason: "not allowed" }));
    assert.equal(denied.success, false);
    await assert.rejects(readFile(path.join(cwd, "calls")), { code: "ENOENT" });
    const allowed = await invoke(async (request) => request.kind === "tool" ? { action: "replace", input: { command: "approved" } } : { action: "continue" });
    assert.equal(allowed.success, true);
    assert.match(allowed.contentItems[0].text, /scoped synthetic shell/);
    controller.abort();
    assert.equal((await invoke(async () => ({ action: "continue" }))).success, false);
    assert.equal(await readFile(path.join(cwd, "calls"), "utf8"), "approved\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
