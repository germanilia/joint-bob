import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildAidlcConversationPrompt, parseAidlcLaunch, suggestAidlcSetup } from "../src/aidlc/launch.js";
import { AidlcProgressError, chooseAidlcStages, readAidlcProgress, reportAidlcStage, setAidlcTrack, startAidlcProgress } from "../src/aidlc/progress.js";
import { recommendedAidlcConfig } from "../src/aidlc/schema.js";
import { AidlcStageChoiceError, catalog, chosenStages, stageChoices } from "../src/aidlc/stages.js";
import { writeAidlcCatalog, writeAwsState } from "./aidlc-catalog.js";

const config = recommendedAidlcConfig();
const launchMessage = (roles: "auto" | ["tech_lead", "product_pm"]) => {
  const launch = { workType: "feature" as const, roles, initialSpecs: "Add CSV export.\nWork type: poc (not really)" };
  return buildAidlcConversationPrompt(launch, config, suggestAidlcSetup(launch.initialSpecs, config));
};

function folder(t: { after: (work: () => void) => void }): string {
  const created = mkdtempSync(path.join(os.tmpdir(), "jb-aidlc-progress-"));
  t.after(() => rmSync(created, { recursive: true, force: true }));
  writeAidlcCatalog(created);
  return created;
}

const inTrack = (conversation: string) => readAidlcProgress("project", conversation)!.stages.filter((stage) => stage.inTrack).map((stage) => `${stage.slug}:${stage.status}`);

test("the launch message is read back into the track, depth and people it chose", () => {
  assert.deepEqual(parseAidlcLaunch(launchMessage(["tech_lead", "product_pm"])), { workType: "feature", depth: config.defaultDepth, roles: ["Tech Lead / Dev", "Product / PM"], stages: null });
  assert.deepEqual(parseAidlcLaunch(launchMessage("auto"))?.roles, []);
  assert.equal(parseAidlcLaunch("Please add CSV export"), null);
});

test("the launch message names the stages AWS's matrix marks for the track, and no others", (t) => {
  const stages = catalog(folder(t));
  const message = (workType: "bugfix" | "hotfix" | "feature", from = stages) => buildAidlcConversationPrompt({ workType, roles: "auto", initialSpecs: "x" }, config, suggestAidlcSetup("x", config), [], false, from);
  const listed = (text: string) => [...text.matchAll(/^   - ([a-z]+): (.*)$/gm)].map((match) => `${match[1]}: ${match[2]}`);
  assert.deepEqual(listed(message("bugfix")), ["initialization: `state-init`", "inception: `requirements-analysis`*", "construction: `code-generation`"]);
  assert.match(message("bugfix"), /`--scope bugfix`/);
  assert.deepEqual(listed(message("hotfix")), ["initialization: `state-init`", "construction: `code-generation`"]);
  assert.match(message("hotfix"), /`--scope express`/);
  assert.equal(listed(message("feature")).length, 4);
  assert.match(message("bugfix", null), /Run only the stages it marks for this scope/);
  assert.equal(parseAidlcLaunch(message("hotfix"))?.workType, "hotfix", "the bar still reads the message");
});

test("a launched conversation lists its track's stages, and reports move them", (t) => {
  const project = folder(t);
  startAidlcProgress("project", "ordinary", project, "Please add CSV export");
  assert.equal(readAidlcProgress("project", "ordinary"), null, "an ordinary conversation has no progress bar");

  startAidlcProgress("project", "launched", project, launchMessage("auto"));
  const started = readAidlcProgress("project", "launched")!;
  assert.equal(started.label, "Feature");
  assert.equal(started.description, "Full lifecycle for new features");
  assert.deepEqual(inTrack("launched"), ["state-init:pending", "intent-capture:pending", "requirements-analysis:pending", "code-generation:pending"]);

  reportAidlcStage("project", "launched", project, "requirements-analysis", "waiting", "two questions");
  assert.deepEqual(inTrack("launched"), ["state-init:done", "intent-capture:pending", "requirements-analysis:waiting", "code-generation:pending"]);
  assert.equal(readAidlcProgress("project", "launched")!.history.at(-1)!.text, "Requirements Analysis: waiting for you (two questions)");
  assert.throws(() => reportAidlcStage("project", "launched", project, "nonsense", "done"), AidlcProgressError);
});

test("changing the track changes which stages run and keeps what happened", (t) => {
  const project = folder(t);
  startAidlcProgress("project", "changed", project, launchMessage("auto"));
  reportAidlcStage("project", "changed", project, "intent-capture", "done");
  setAidlcTrack("project", "changed", project, "hotfix");
  const progress = readAidlcProgress("project", "changed")!;
  assert.equal(progress.label, "Hotfix");
  // What was done stays shown; the rest is what AWS's express scope runs.
  assert.deepEqual(inTrack("changed"), ["state-init:done", "intent-capture:done", "code-generation:pending"]);
  assert.equal(progress.history.at(-1)!.text, "Track changed from feature to hotfix");
  assert.throws(() => setAidlcTrack("project", "changed", project, "waterfall"), AidlcProgressError);
});

test("what AWS's engine writes in the folder moves the bar", (t) => {
  const project = folder(t);
  startAidlcProgress("project", "engine", project, "/aidlc add CSV export");
  assert.equal(readAidlcProgress("project", "engine")!.track, null);
  writeAwsState(project, "bugfix", { "state-init": "x", "requirements-analysis": "-", "code-generation": " " });
  const progress = readAidlcProgress("project", "engine")!;
  assert.equal(progress.track, "bugfix");
  assert.equal(progress.depth, "minimal");
  assert.deepEqual(inTrack("engine"), ["state-init:done", "requirements-analysis:active", "code-generation:pending"]);
  assert.ok(progress.history.some((entry) => entry.text === "Requirements Analysis: started"));

  // A report made after it wins until the engine writes again.
  reportAidlcStage("project", "engine", project, "requirements-analysis", "waiting", "one question");
  writeAwsState(project, "bugfix", { "requirements-analysis": "x" });
  utimesSync(path.join(project, "aidlc", "spaces", "default", "intents", "260101-work", "aidlc-state.md"), new Date(), new Date(Date.now() + 5_000));
  assert.equal(readAidlcProgress("project", "engine")!.stages.find((stage) => stage.slug === "requirements-analysis")!.note, null, "a note does not outlive its status");
  reportAidlcStage("project", "engine", project, "requirements-analysis", "done");
  assert.equal(inTrack("engine")[1], "requirements-analysis:done");
});

test("without AWS's stage data the bar says why it lists no stages", (t) => {
  const bare = mkdtempSync(path.join(os.tmpdir(), "jb-aidlc-bare-"));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  startAidlcProgress("project", "bare", bare, launchMessage("auto"));
  const progress = readAidlcProgress("project", "bare")!;
  assert.deepEqual(progress.stages, []);
  assert.match(progress.problem!, /not installed on this machine/);
});

test("a person's own stages replace the track's in the launch message and on the bar", (t) => {
  const project = folder(t);
  const data = catalog(project)!;
  assert.deepEqual(stageChoices(data).tracks.hotfix, ["state-init", "code-generation"]);
  assert.equal(chosenStages(data, "bugfix", ["code-generation", "requirements-analysis"]), null, "the track's own stages are no choice");
  assert.throws(() => chosenStages(data, "bugfix", ["nonsense"]), AidlcStageChoiceError);
  assert.throws(() => chosenStages(data, "bugfix", ["state-init"]), AidlcStageChoiceError);

  // Setup always runs, ticked or not.
  const chosen = chosenStages(data, "bugfix", ["code-generation", "intent-capture"])!;
  assert.deepEqual(chosen, ["state-init", "intent-capture", "code-generation"]);
  const message = buildAidlcConversationPrompt({ workType: "bugfix", roles: "auto", initialSpecs: "- ideation: `user-said-this`" }, config, suggestAidlcSetup("x", config), [], false, data, chosen);
  assert.match(message, /The user chose the stages themselves, starting from AWS's `bugfix` scope/);
  assert.match(message, /Added to the scope: `intent-capture`\. Left out of it: `requirements-analysis`\./);
  assert.deepEqual(parseAidlcLaunch(message)?.stages, chosen);
  assert.equal(parseAidlcLaunch(launchMessage("auto"))?.stages, null);

  startAidlcProgress("project", "own", project, message);
  assert.equal(readAidlcProgress("project", "own")!.custom, true);
  assert.deepEqual(inTrack("own"), ["state-init:pending", "intent-capture:pending", "code-generation:pending"]);
});

test("stages changed while the work runs keep what already started", (t) => {
  const project = folder(t);
  startAidlcProgress("project", "live", project, launchMessage("auto"));
  reportAidlcStage("project", "live", project, "intent-capture", "active");

  // The started stage stays although it was unticked.
  assert.deepEqual(chooseAidlcStages("project", "live", ["code-generation"]), { added: [], removed: ["requirements-analysis"] });
  assert.deepEqual(inTrack("live"), ["state-init:done", "intent-capture:active", "code-generation:pending"]);
  assert.equal(readAidlcProgress("project", "live")!.history.at(-1)!.text, "You changed the stages: left out Requirements Analysis");
  assert.equal(chooseAidlcStages("project", "live", ["intent-capture", "code-generation"]), null);

  // A skipped stage that is ticked again is waiting to run.
  reportAidlcStage("project", "live", project, "code-generation", "skipped");
  assert.deepEqual(chooseAidlcStages("project", "live", ["code-generation", "requirements-analysis"]), { added: ["requirements-analysis", "code-generation"], removed: [] });
  assert.deepEqual(inTrack("live"), ["state-init:done", "intent-capture:active", "requirements-analysis:pending", "code-generation:pending"]);
  assert.equal(readAidlcProgress("project", "live")!.custom, false, "back on the track's stages");

  chooseAidlcStages("project", "live", ["code-generation"]);
  setAidlcTrack("project", "live", project, "bugfix");
  assert.equal(readAidlcProgress("project", "live")!.custom, false, "a new track brings its own stages");
  assert.ok(inTrack("live").includes("requirements-analysis:pending"));

  startAidlcProgress("project", "trackless", project, "/aidlc add CSV export");
  assert.throws(() => chooseAidlcStages("project", "trackless", ["code-generation"]), AidlcProgressError);
});
