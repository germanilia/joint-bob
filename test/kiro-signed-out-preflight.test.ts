import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getSettings, updateSettings } from "../src/settings.js";
import runtime from "../src/harnesses/kiro/runtime.js";
import { ProfileSignInRejected } from "../src/provider-profiles/service.js";
import { addProject } from "../src/store.js";

// fix: "Prompt queue failed in kiro:… Command failed: …/kiro-cli whoami" (ilia-mac-2.local, 2026-12-09).
test("a signed-out machine Kiro login fails preflight as a sign-in warning, other whoami failures stay faults", async (t) => {
  const previous = getSettings();
  const previousCase = process.env.KIRO_WHOAMI_CASE;
  const root = await mkdtemp(path.join(os.tmpdir(), "kiro-signed-out-"));
  t.after(async () => {
    updateSettings({ kiroEnabled: previous.kiroEnabled, runtimes: previous.runtimes });
    if (previousCase === undefined) delete process.env.KIRO_WHOAMI_CASE; else process.env.KIRO_WHOAMI_CASE = previousCase;
    await rm(root, { recursive: true, force: true });
  });
  const executable = path.join(root, "kiro");
  const cwd = path.join(root, "project");
  await mkdir(cwd);
  // Outputs of kiro-cli 3.1.0: signed out prints "Not logged in" to stdout and exits 1; a KIRO_HOME under a
  // file is a settings error that also exits 1 but prints "Not a directory" to stderr and nothing to stdout.
  await writeFile(executable, `#!/bin/sh
case "$1" in
  --version) echo "kiro-cli 3.1.0";;
  whoami) case "$KIRO_WHOAMI_CASE" in
    settings-error) echo "error: Not a directory (os error 20)" >&2; exit 1;;
    other-exit) echo "Not logged in"; exit 7;;
    *) echo "Not logged in"; exit 1;;
  esac;;
  *) exit 19;;
esac
`, { mode: 0o755 });
  updateSettings({ kiroEnabled: true, runtimes: { ...previous.runtimes, kiro: { executable, configPath: root, sessionPath: path.join(root, "sessions") } } });
  const project = await addProject("Kiro signed out", cwd, { writeInstructions: false });
  const session = await runtime.open({ projectId: project.id, cwd, sessionId: "signed-out-kiro-session" });
  t.after(() => session.dispose());

  await assert.rejects(session.preflight(), (error: unknown) => {
    assert.ok(error instanceof ProfileSignInRejected);
    assert.match(error.message, /Kiro is not signed in on this node/);
    return true;
  });
  process.env.KIRO_WHOAMI_CASE = "settings-error";
  await assert.rejects(session.preflight(), (error: unknown) => {
    assert.ok(!(error instanceof ProfileSignInRejected), "an exit-1 settings error is not a sign-out");
    assert.equal((error as { code?: unknown }).code, 1);
    assert.match(String(error), /Command failed[\s\S]*Not a directory/);
    return true;
  });
  process.env.KIRO_WHOAMI_CASE = "other-exit";
  await assert.rejects(session.preflight(), (error: unknown) => {
    assert.ok(!(error instanceof ProfileSignInRejected), "only exit 1 is a sign-out");
    assert.match(String(error), /Command failed/);
    return true;
  });
});
