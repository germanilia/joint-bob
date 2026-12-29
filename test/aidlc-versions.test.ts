import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentCapabilityInstructionFiles } from "../src/agent-capabilities.js";
import { AIDLC_SESSION_HEADER } from "../src/aidlc/launch.js";
import { recommendedAidlcConfig } from "../src/aidlc/schema.js";
import type { HarnessRuntime } from "../src/harnesses/runtime.js";
import { answerOffer, followAidlc, versionNotice } from "../src/server/aidlc-versions.js";
import { addProject } from "../src/store.js";
import type { HarnessId } from "../src/types.js";
import { installFakeAidlc } from "./fake-aidlc.js";

test("new conversations start on the newest AI-DLC and existing ones are asked before it moves", async (t) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "aidlc-fake-"));
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  await installFakeAidlc(bin);
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const project = await addProject("Versions", await mkdtemp(path.join(os.tmpdir(), "aidlc-versions-")), { writeInstructions: false });
  const folder = project.path;
  const told = () => agentCapabilityInstructionFiles(project.id).some((file) => file.path === "/virtual/JOINT_BOB_AIDLC.md");
  assert.equal(told(), false);
  await mkdir(path.join(folder, ".aidlc"), { recursive: true });
  await writeFile(path.join(folder, ".aidlc", "config.json"), JSON.stringify(recommendedAidlcConfig()));
  assert.equal(told(), true, "every conversation of a set-up project is told about it");
  await mkdir(path.join(folder, ".git", "info"), { recursive: true });
  await writeFile(path.join(folder, ".git", "info", "exclude"), "*.log\n");

  let turns = 0;
  const send = async (engine: HarnessId, sessionId: string, messages: number, text = "Continue") => {
    const runtime = followAidlc({
      open: async () => ({
        messages: new Array(messages).fill({}),
        prompt: async (input: { beforeStart?: () => Promise<void> }) => { await input.beforeStart?.(); turns += 1; },
      }),
    } as unknown as HarnessRuntime, engine);
    const session = await runtime.open({ cwd: folder, projectId: project.id, sessionId } as Parameters<HarnessRuntime["open"]>[0]);
    await session.prompt({ text });
  };
  const stamp = path.join(folder, ".claude", "tools", "data", "aidlc-stamp.json");
  const version = async () => (JSON.parse(await readFile(stamp, "utf8")) as { frameworkVersion: string }).frameworkVersion;
  const age = () => writeFile(stamp, JSON.stringify({ distribution: "claude", frameworkVersion: "2.11.5" }));
  const pin = path.join(folder, ".aidlc-version");
  const excluded = () => readFile(path.join(folder, ".git", "info", "exclude"), "utf8");

  // A conversation without AI-DLC adds no files; one started with it gets the newest release.
  await send("claude", "plain", 0);
  assert.equal(existsSync(stamp), false);
  await send("claude", "first", 0, `${AIDLC_SESSION_HEADER}: feature]`);
  assert.equal((await readFile(path.join(bin, "installed"), "utf8")).trim(), "2.12.0");
  assert.equal(await version(), "2.12.0");
  assert.deepEqual(await versionNotice(folder), { offer: null, problem: null });

  // Typing the command asks for AI-DLC as well, first or later in a conversation.
  await rm(path.join(folder, ".claude"), { recursive: true });
  await send("claude", "typed", 0, "/aidlc poc a status page");
  assert.equal(await version(), "2.12.0");
  await rm(path.join(folder, ".claude"), { recursive: true });
  await send("claude", "typed", 2, "/aidlc-feature a status page");
  assert.equal(await version(), "2.12.0");

  // The machine moved on: an existing conversation holds its folder and asks.
  await age();
  await send("claude", "first", 2);
  assert.equal((await readFile(pin, "utf8")).trim(), "2.11.5");
  assert.equal(await excluded(), "*.log\n.aidlc-version\n");
  assert.deepEqual(await versionNotice(folder), { offer: { from: "2.11.5", to: "2.12.0" }, problem: null });

  await answerOffer(folder, false);
  assert.equal((await versionNotice(folder)).offer, null, "not asked again about the same version");
  assert.equal(await version(), "2.11.5");

  // Files the person edited are left alone, and the folder stays held.
  await writeFile(path.join(folder, ".claude", "edited"), "");
  await assert.rejects(answerOffer(folder, true), /edited files in conflict/);
  assert.equal((await readFile(pin, "utf8")).trim(), "2.11.5");
  await rm(path.join(folder, ".claude", "edited"));

  await answerOffer(folder, true);
  assert.equal(await version(), "2.12.0");
  assert.equal(existsSync(pin), false);
  assert.equal(await excluded(), "*.log\n");

  // A new conversation upgrades a held folder without asking.
  await age();
  await send("claude", "first", 4);
  await send("claude", "second", 0);
  assert.equal(await version(), "2.12.0");
  assert.equal(existsSync(pin), false);

  // A pin the team made is never moved.
  await age();
  await writeFile(pin, "2.11.5\n");
  await send("claude", "third", 0);
  assert.equal(await version(), "2.11.5");
  assert.equal((await readFile(pin, "utf8")).trim(), "2.11.5");
  assert.equal((await versionNotice(folder)).offer, null);

  // A failure is shown and the turn still runs.
  await rm(pin);
  await writeFile(path.join(folder, ".claude", "edited"), "");
  const before = turns;
  await send("claude", "fourth", 0);
  assert.equal(turns, before + 1);
  assert.equal((await versionNotice(folder)).problem, "edited files in conflict");
});
