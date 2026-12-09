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
  const previousExit = process.env.KIRO_WHOAMI_EXIT;
  const root = await mkdtemp(path.join(os.tmpdir(), "kiro-signed-out-"));
  t.after(async () => {
    updateSettings({ kiroEnabled: previous.kiroEnabled, runtimes: previous.runtimes });
    if (previousExit === undefined) delete process.env.KIRO_WHOAMI_EXIT; else process.env.KIRO_WHOAMI_EXIT = previousExit;
    await rm(root, { recursive: true, force: true });
  });
  const executable = path.join(root, "kiro");
  const cwd = path.join(root, "project");
  await mkdir(cwd);
  // The real CLI prints "Not logged in" to stdout and exits 1 when no account is signed in.
  await writeFile(executable, '#!/bin/sh\ncase "$1" in --version) echo "kiro-cli 3.1.0";; whoami) echo "Not logged in"; exit "${KIRO_WHOAMI_EXIT:-1}";; *) exit 19;; esac\n', { mode: 0o755 });
  updateSettings({ kiroEnabled: true, runtimes: { ...previous.runtimes, kiro: { executable, configPath: root, sessionPath: path.join(root, "sessions") } } });
  const project = await addProject("Kiro signed out", cwd, { writeInstructions: false });
  const session = await runtime.open({ projectId: project.id, cwd, sessionId: "signed-out-kiro-session" });
  t.after(() => session.dispose());

  await assert.rejects(session.preflight(), (error: unknown) => {
    assert.ok(error instanceof ProfileSignInRejected);
    assert.match(error.message, /Kiro is not signed in on this node/);
    return true;
  });
  process.env.KIRO_WHOAMI_EXIT = "7";
  await assert.rejects(session.preflight(), (error: unknown) => {
    assert.ok(!(error instanceof ProfileSignInRejected));
    assert.match(String(error), /Command failed/);
    return true;
  });
});
