import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveMasterRequest, masterSettingsSchema } from "../src/bob-master/core.js";

const run = promisify(execFile);

test("generated speech retains the project name and both halves of a search and export",
  { skip: process.platform !== "darwin" || parseInt(release()) < 25, timeout: 90_000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "bob-speech-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const binary = join(dir, "replay");
    await run("swiftc", ["-parse-as-library", "scripts/bob-master/Voice.swift", "test/bob-master-speech.swift", "-o", binary]);
    const files = [join(dir, "project.aiff"), join(dir, "export.aiff"), join(dir, "compound.aiff")];
    // Match the time before speech begins and the single-command quiet period.
    const say = (path: string, rate: string, text: string) => run("say",
      ["-v", "Samantha", "-r", rate, "-o", path, "[[slnc 500]] " + text + " [[slnc 1350]]"]);
    await say(files[0], "160", "I want you to show me the project Orchard in Joint Bob.");
    await say(files[1], "150", "Could you look for videos about dogs, and put the newest ones into an Excel spreadsheet?");
    await say(files[2], "158", "I need you to open my Chrome browser and I want you to open YouTube and search for videos about mountain trails and put the top ten in my Excel.");
    const replay = await run(binary, files, { timeout: 45_000 }).catch(error => {
      if (error.code === 2 && error.stdout.includes("installed US English")) return;
      throw error;
    });
    if (!replay) return t.skip("US English dictation assets not installed");
    const apps = [{ name: "Microsoft Excel", id: "com.microsoft.Excel", active: false }];
    const plans = await Promise.all(replay.stdout.trim().split("\n").map(line =>
      resolveMasterRequest(line.slice(line.indexOf(" ") + 1), masterSettingsSchema.parse({}), [], undefined, undefined, undefined, apps)));
    assert.equal(plans.length, 3);
    const project = plans[0].steps?.[0];
    assert.ok(project?.kind === "bob" && project.target === "navigate", replay.stdout);
    assert.equal(project.value.toLowerCase(), "project orchard", replay.stdout);
    const [search, exportStep] = plans[1].steps ?? [];
    assert.ok(search?.kind === "browser" && exportStep?.kind === "exportLinks", replay.stdout);
    assert.equal(new URL(search.target).searchParams.get("search_query")?.toLowerCase(), "dogs", replay.stdout);
    assert.ok(exportStep.rankByDate && exportStep.target === apps[0].id, replay.stdout);
    const [page, sheet] = plans[2].steps ?? [];
    assert.ok(page?.kind === "browser" && page.browser === "chrome" && sheet?.kind === "exportLinks", replay.stdout);
    assert.equal(new URL(page.target).searchParams.get("search_query")?.toLowerCase(), "mountain trails", replay.stdout);
    assert.ok(sheet.pageOrder && sheet.limit === 10 && sheet.target === apps[0].id, replay.stdout);
  });
