import { waitForAppStarted } from "./wait-in-page.js";
import { openControlCenter } from "./open-control-center.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("Master Bob in Inbox groups local CLI turns, shows the failure, and deletes only that call", { timeout: 90_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const sessionId = randomUUID();
  function record(sessionId: string, request: string, error?: string) {
    const turn = { sessionId, request, id: randomUUID(), error, result: "Opened Chrome", planner: "fixture model", actions: ["Opening browser"],
      startedAt: new Date().toISOString(), durationMs: 765, status: error ? "failed" : "completed" };
    const result = execFileSync(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts"],
      { encoding: "utf8", env: { ...process.env, HOME: environment.home, JOINT_BOB_DATA_DIR: node.dataDir }, input: JSON.stringify({ op: "record", turn }) });
    assert.deepEqual(JSON.parse(result), {});
  }
  record(randomUUID(), "Other conversation");
  record(sessionId, "Open a website");
  record(sessionId, "Export the links", "Insufficient matches");
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitForAppStarted(page);
  await openControlCenter(page);
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("master-inbox-open").click({ timeout: 5000 });
  const dialog = page.getByTestId("master-history");
  await dialog.getByText("Open a website", { exact: true }).click();
  await dialog.getByText("Insufficient matches", { exact: true }).waitFor();
  assert.equal(await dialog.locator("article").count(), 2);
  assert.match(await dialog.innerText(), /fixture model/);
  await page.setViewportSize({ width: 390, height: 780 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await dialog.getByRole("button", { name: "Delete call" }).click();
  await dialog.getByRole("button", { name: "Confirm delete" }).click();
  await dialog.getByText("Other conversation", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("Open a website", { exact: true }).count(), 0);
});

test("the flow of each request shows what Bob heard, how it read the request and where it broke", { timeout: 90_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const sessionId = randomUUID();
  const turns = [
    { request: "Speech Bob did not act on", status: "ignored", durationMs: 31_000, trace: [
      { at: -4_000, kind: "heard", text: "Microphone open", detail: "Echo cancellation on" },
      { at: 0, kind: "heard", text: "Sound without words", detail: "About 1.6 s of sound and the recognizer returned no words", failed: true },
      { at: 31_000, kind: "heard", text: "Sound without words", detail: "About 2.2 s of sound and the recognizer returned no words", failed: true }] },
    { request: "Open the calculator", status: "completed", durationMs: 240, result: "Opened Calculator.", actions: ["Opening Calculator…"], trace: [
      { at: -1_900, kind: "heard", text: "First words", detail: "Open" },
      { at: -700, kind: "heard", text: "Phrase", detail: "Open the calculator." },
      { at: -400, kind: "route", text: "An app, by its name", detail: "An app, by its name\nStep: open · Calculator", ms: 420 },
      { at: -10, kind: "heard", text: "End of the request", detail: "These words already make a complete request, so Bob did not wait for a longer pause." },
      { at: 25, kind: "status", text: "Opening Calculator…" },
      { at: 30, kind: "step", text: "Opening Calculator…", detail: "Opened Calculator.", ms: 180 },
      { at: 215, kind: "reply", text: "Opened Calculator.", detail: "Spoken aloud" }] },
    { request: "Send the report to Dana", status: "failed", durationMs: 14_800, error: "Mail did not show a Send button.",
      actions: ["Running action in com.apple.mail…"], trace: [
        { at: -8_500, kind: "heard", text: "Sound without words", detail: "About 1.2 s of sound and the recognizer returned no words", failed: true },
        { at: -4_200, kind: "heard", text: "First words", detail: "Send" },
        { at: -1_400, kind: "heard", text: "Phrase", detail: "Send the report to Dana." },
        { at: -10, kind: "heard", text: "End of the request", detail: "Quiet for 1.3 s after the last phrase. Bob waits 1.3 s." },
        { at: 0, kind: "route", text: "The planning model, fixture model", ms: 5_700,
          detail: "Work inside an app\nThe planning model, fixture model\nStep: operate · com.apple.mail · Send the report to Dana" },
        { at: 5_720, kind: "step", text: "Running action in com.apple.mail…", detail: "Mail did not show a Send button.", ms: 9_000, failed: true },
        { at: 6_200, kind: "ask", text: "Type “Dana” into “To” in Mail?", detail: "Allowed", ms: 4_100 },
        { at: 14_730, kind: "reply", text: "Mail did not show a Send button.", detail: "Shown in the panel", failed: true }] },
    { request: "Open the project", status: "interrupted", durationMs: 900, trace: [
      { at: -1_500, kind: "heard", text: "First words", detail: "Open" },
      { at: -10, kind: "heard", text: "End of the request", detail: "Quiet for 1.3 s after the last phrase. Bob waits 1.3 s." },
      { at: 0, kind: "route", text: "Reading the request", detail: "Stopped before it finished", ms: 890, failed: true },
      { at: 880, kind: "heard", text: "More words came, so the request starts again", detail: "Stamp" }] },
    { request: "Put this on the left half of the screen", status: "completed", durationMs: 560, result: "Moved the Notes window.", actions: ["Moving the window…"], trace: [
      { at: -900, kind: "heard", text: "First words", detail: "Put" },
      { at: 0, kind: "route", text: "Standard actions, chosen by Jev", detail: "Standard actions, chosen by Jev\nStep: window · front · left", ms: 410 },
      { at: 415, kind: "step", text: "Moving the window…", detail: "Moved the Notes window.", ms: 120 },
      { at: 540, kind: "reply", text: "Moved the Notes window.", detail: "Shown in the panel" }] },
  ];
  for (const [index, turn] of turns.entries()) {
    const stored = { id: randomUUID(), sessionId, result: "", planner: "fixture model", actions: [],
      startedAt: new Date(Date.now() - (turns.length - index) * 60_000).toISOString(), ...turn };
    const result = execFileSync(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts"],
      { encoding: "utf8", env: { ...process.env, HOME: environment.home, JOINT_BOB_DATA_DIR: node.dataDir }, input: JSON.stringify({ op: "record", turn: stored }) });
    assert.deepEqual(JSON.parse(result), {});
  }
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitForAppStarted(page);
  await openControlCenter(page);
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("master-inbox-open").click({ timeout: 15_000 });
  const dialog = page.getByTestId("master-history");
  // The call is named after its first request, not after the speech Bob missed before it.
  await dialog.getByText("Open the calculator", { exact: true }).click();
  await dialog.getByText("Send the report to Dana", { exact: true }).waitFor();
  assert.match(await dialog.getByRole("status").innerText(),
    /5 turns · 2 done · 1 failed · 1 interrupted · 1 not acted on · 1 read by built-in rules in 0\.4 s on average · 1 read by Jev in 0\.4 s on average · 1 read by the model in 5\.7 s on average/);
  assert.deepEqual(await dialog.locator(".master-flow-broke").allInnerTexts(), [
    "Missed at hearing: Sound without words — About 1.6 s of sound and the recognizer returned no words (and 1 more like it)",
    "Broke at acting: Running action in com.apple.mail… — Mail did not show a Send button.",
    "Stopped at understanding: Reading the request — Stopped before it finished"]);
  const [missed, clean, failed] = [0, 1, 2].map(index => dialog.locator("article").nth(index));
  // Nothing was sent for missed speech, so it has no time bar. A request has one mark for each timed part.
  assert.equal(await missed.locator(".master-flow-bar").count(), 0);
  assert.deepEqual(await failed.locator(".master-flow-bar span").evaluateAll(marks => marks.map(mark => mark.dataset.stage)), ["heard", "route", "step", "wait"]);
  assert.deepEqual(await failed.locator(".master-flow-stages button").allInnerTexts(),
    ["✕ Heard 4.2 s", "Understood 5.7 s", "✕ Acted 4.9 s", "Waited for you 4.1 s", "✕ Answered"]);
  // A stage shows only its own events. Status lines stay out of the way until asked for.
  const shown = (turn: typeof failed) => turn.locator(".master-flow-event:not([hidden])");
  assert.equal(await shown(failed).count(), 8);
  await failed.getByRole("button", { name: "Understood 5.7 s" }).click();
  assert.deepEqual(await shown(failed).allInnerTexts(), ["0.0 s\nUnderstood\nThe planning model, fixture model\n5.7 s"]);
  await shown(failed).locator("summary").click();
  await failed.getByText("Step: operate · com.apple.mail · Send the report to Dana").waitFor();
  await failed.locator(".master-flow-bar [data-stage=wait]").click();
  assert.match(await shown(failed).innerText(), /Asked you\nType “Dana” into “To” in Mail\?\n4\.1 s/);
  assert.equal(await shown(clean).count(), 6);
  await clean.getByRole("button", { name: "Status lines" }).click();
  assert.deepEqual(await shown(clean).allInnerTexts(), ["0.0 s\nStatus\nOpening Calculator…"]);
  await dialog.getByRole("button", { name: "Problems only" }).click();
  assert.deepEqual(await dialog.locator("article:not([hidden]) .master-request").allInnerTexts(),
    ["Speech Bob did not act on", "Send the report to Dana", "Open the project"]);
  // No planner read the speech Bob did not act on, and only a failed turn is marked in red.
  assert.equal(await missed.getByText("Planner ·").count(), 0);
  assert.equal(await failed.getByText("Planner · fixture model").count(), 1);
  const colour = (turn: typeof failed, part: string) => turn.locator(part).first().evaluate(el => getComputedStyle(el).color);
  assert.notEqual(await colour(failed, ".master-turn-info b"), await colour(missed, ".master-turn-info b"));
  assert.equal(await colour(failed, ".master-flow-event:not(.failed) b"), await colour(clean, ".master-flow-event b"));
  await page.setViewportSize({ width: 390, height: 780 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await dialog.locator(".master-flow").evaluateAll(views => views.every(view => view.scrollWidth <= view.clientWidth)), true);
});
