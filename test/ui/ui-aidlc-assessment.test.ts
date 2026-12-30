import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

const INTAKE = {
  about: "We import kitchen equipment and lose track of stock.",
  personas: [{ title: "CEO", asks: "priorities" }, { title: "Logistics", asks: "stock" }, { title: "Purchasing", asks: "what to buy" }],
  flows: [{ name: "Receiving goods", description: "A truck arrives and someone counts.", personas: ["Logistics", "Purchasing"] }],
  notes: "Three people and one flow.",
};
const QUESTIONS = { questions: [{ to: "Logistics", question: "Who counts the goods when they arrive?", why: "no owner named" }] };
const SPOKEN = "We order the pans from the supplier every second week, and when the truck arrives somebody in the warehouse counts the boxes on paper, then the paper goes to the office and it is typed into a spreadsheet a few days later, so nobody knows the stock.";

test("AI-DLC assessment: set up from a description, run a session, and record the room", { timeout: 300_000 }, async (t) => {
  const heard: string[] = [];
  const speech = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      heard.push(request.url!);
      const body = request.url === "/v1/speech-to-text"
        ? { words: [{ text: "We", type: "word", speaker_id: "speaker_0" }, { text: " ", type: "spacing", speaker_id: "speaker_0" }, { text: "buy.", type: "word", speaker_id: "speaker_0" }, { text: "We", type: "word", speaker_id: "speaker_1" }, { text: " ", type: "spacing", speaker_id: "speaker_1" }, { text: "count.", type: "word", speaker_id: "speaker_1" }] }
        : { text: SPOKEN };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => speech.listen(0, "127.0.0.1", resolve));
  t.after(() => { speech.close(); });
  const speechUrl = `http://127.0.0.1:${(speech.address() as AddressInfo).port}`;

  let generator = "";
  const { page, environment, node } = await nativeUiFixture(t, (root) => {
    generator = path.join(root, "model.mjs");
    return { JOINT_BOB_AIDLC_INTAKE_GENERATOR: generator, JOINT_BOB_OPENAI_API: speechUrl, JOINT_BOB_ELEVENLABS_API: speechUrl };
  });
  await writeFile(generator, `export default async ({ instructions }) => instructions.includes("You listen to a meeting") ? ${JSON.stringify(JSON.stringify(QUESTIONS))} : ${JSON.stringify(JSON.stringify(INTAKE))};`);

  const project = node.projects[0];
  const git = async (...args: string[]) => (await promisify(execFile)("git", args, { cwd: project.path })).stdout.trim();
  await git("init");
  await git("config", "user.email", "test@example.com");
  await git("config", "user.name", "Test");
  const auth = await signIn(environment, node);
  for (const [provider, name] of [["openai", "OPENAI_API_KEY"], ["elevenlabs", "ELEVENLABS_API_KEY"]]) {
    const created = await api(node, auth, "POST", "/secrets/accounts", { label: `Meeting ${provider}`, projectId: project.id, provider, variables: [{ name, kind: "value", value: "synthetic" }] });
    assert.equal(created.status, 201);
  }

  // A microphone that speaks for a second and a half, then pauses. Passed as text so the test compiler leaves it alone.
  await page.addInitScript(`navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext();
    await context.resume();
    const tone = context.createOscillator(), gain = context.createGain(), out = context.createMediaStreamDestination();
    tone.connect(gain).connect(out);
    tone.start();
    let speaking = true;
    gain.gain.value = 0.5;
    const toggle = () => {
      speaking = !speaking;
      gain.gain.value = speaking ? 0.5 : 0;
      setTimeout(toggle, speaking ? 1500 : 2000);
    };
    setTimeout(toggle, 1500);
    return out.stream;
  };`);

  const pageErrors: string[] = [];
  const failedApiCalls: string[] = [];
  const sentPrompts: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => { if (response.url().includes("/api/") && response.status() >= 400) failedApiCalls.push(`${response.status()} ${response.url()}`); });
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const text = String(payload);
    if (text.startsWith("{") && JSON.parse(text).type === "prompt") sentPrompts.push(JSON.parse(text).message);
  }));
  const waitForPrompts = async (count: number) => {
    const deadline = Date.now() + 30_000;
    while (sentPrompts.length < count && Date.now() < deadline) await page.waitForTimeout(100);
    await page.waitForTimeout(500);
    assert.equal(sentPrompts.length, count);
  };
  const shot = async (name: string) => { if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/${name}.png` }); };

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card").first().waitFor({ state: "visible" });
  await page.waitForFunction("import('/app/state.js').then(({ state }) => state.preferencesLoaded)");

  // The software wizard offers the other kind, and back.
  await page.locator(`[data-project-id="${project.id}"] [data-testid="project-menu-button"]`).click();
  await page.getByTestId("project-aidlc-button").click();
  await page.getByTestId("aidlc-kind-assessment").click();
  const dialog = page.getByTestId("assessment-dialog");
  await dialog.waitFor({ state: "visible" });
  await page.getByTestId("assessment-kind-software").click();
  // Windows fade out: wait until this one is gone before looking for the next.
  await dialog.waitFor({ state: "hidden" });
  await page.getByTestId("aidlc-kind-assessment").click();
  await dialog.waitFor({ state: "visible" });

  const next = page.getByTestId("assessment-next");
  assert.equal(await next.innerText(), "Skip");
  await page.getByTestId("assessment-about-text").fill("We import kitchen equipment. I am the CEO.");
  assert.equal(await next.innerText(), "Read and fill in");
  await next.click();
  await page.getByTestId("assessment-intake-notes").filter({ hasText: "Three people and one flow." }).waitFor();
  await shot("assessment-about");
  await next.click();
  assert.equal(await page.getByTestId("assessment-person").count(), 3);
  await page.getByTestId("assessment-person-add").click();
  await page.getByTestId("assessment-person-title").nth(3).fill("Sales");
  await shot("assessment-people");
  await next.click();
  assert.equal(await page.getByTestId("assessment-flow-name").inputValue(), "Receiving goods");
  await page.getByTestId("assessment-flow-example").filter({ hasText: "Month-end closing" }).click();
  assert.equal(await page.getByTestId("assessment-flow").count(), 2);
  await shot("assessment-flows");
  await next.click();
  assert.equal(await page.getByTestId("assessment-company").inputValue(), INTAKE.about);
  await next.click();
  assert.match(await page.getByTestId("assessment-summary").innerText(), /4 people, 2 flows/);
  assert.equal(await page.getByTestId("assessment-commit").isChecked(), false);
  await shot("assessment-review");
  await page.getByTestId("assessment-save").click();
  await dialog.waitFor({ state: "hidden" });
  const config = JSON.parse(await readFile(path.join(project.path, ".aidlc/assessment.json"), "utf8"));
  assert.deepEqual(config.personas.map((persona: { title: string }) => persona.title), ["CEO", "Logistics", "Purchasing", "Sales"]);
  assert.match(await readFile(path.join(project.path, ".aidlc/assessment-guide.md"), "utf8"), /Receiving goods\*\* \(Logistics, Purchasing\)/);
  assert.doesNotMatch(await git("status", "--porcelain", "--untracked-files=all"), /assessment/);

  // A new conversation asks who is in the room, and runs in the project folder.
  await page.locator(`[data-project-id="${project.id}"].list-row, .project-card[data-project-id="${project.id}"]`).first().click();
  await page.waitForFunction(() => !(document.querySelector('[data-testid="session-create-button"]') as HTMLButtonElement | null)?.disabled);
  await page.getByTestId("session-create-button").click();
  await page.getByTestId("new-session-assessment").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("new-session-assessment-checkbox").isChecked(), true);
  assert.equal(await page.getByTestId("new-session-new-worktree-checkbox").isVisible(), false);
  await page.getByTestId("new-session-assessment-person-logistics").check();
  await page.getByTestId("new-session-assessment-name-logistics").fill("Noa");
  await page.getByTestId(`new-session-assessment-flow-${config.flows[0].id}`).check();
  await page.getByTestId("new-session-name-input").fill("Warehouse session");
  await shot("assessment-new-session");
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });
  await waitForPrompts(1);
  assert.match(sentPrompts[0], /AI-DLC Session — assessment/);
  assert.match(sentPrompts[0], /In the room: Logistics \(Noa\)\./);
  assert.match(sentPrompts[0], /Flows to cover: Receiving goods\./);

  // Listening is off until asked for. Speech becomes text at each pause, and a question is offered.
  const status = page.getByTestId("assessment-listen-status");
  await page.getByTestId("assessment-listen").waitFor({ state: "visible" });
  assert.equal(await status.innerText(), "Recording is off");
  assert.equal(heard.length, 0);
  await page.getByTestId("assessment-separate").uncheck();
  await page.getByTestId("assessment-listen-start").click();
  await page.getByTestId("assessment-speaker").filter({ hasText: "Logistics" }).click();
  await page.getByTestId("assessment-question").filter({ hasText: "Who counts the goods when they arrive?" }).waitFor();
  await page.getByTestId("assessment-heard").filter({ hasText: "Logistics: We order the pans" }).waitFor();
  assert.equal(await status.innerText(), "Listening");
  await shot("assessment-listening");
  await page.getByTestId("assessment-question-asked").click();
  assert.equal(await page.getByTestId("assessment-question").count(), 0);
  await page.getByTestId("assessment-listen-stop").click();
  await waitForPrompts(2);
  const sessions = path.join(project.path, "assessment/sessions");
  const [first] = await readdir(sessions);
  assert.match(sentPrompts[1], new RegExp(`transcript is in \`assessment/sessions/${first}\``));
  assert.match(await readFile(path.join(sessions, first), "utf8"), /Logistics: We order the pans/);
  assert.equal(await status.innerText(), "Recording is off");

  // Voices are told apart afterwards, and the person says who is who.
  await page.getByTestId("assessment-separate").check();
  await page.getByTestId("assessment-listen-start").click();
  await page.getByTestId("assessment-heard").filter({ hasText: "We order the pans" }).waitFor();
  await page.getByTestId("assessment-listen-stop").click();
  await page.getByTestId("assessment-voices").waitFor({ state: "visible" });
  const who = page.getByTestId("assessment-voice-who");
  assert.equal(await who.count(), 2);
  await who.nth(0).selectOption("Purchasing");
  await who.nth(1).selectOption("Logistics");
  await shot("assessment-voices");
  await page.getByTestId("assessment-voices-send").click();
  await waitForPrompts(3);
  const files = await readdir(sessions);
  assert.equal(files.length, 2);
  assert.match(await readFile(path.join(sessions, files.find((file) => file !== first)!), "utf8"), /Purchasing: We buy\.\nLogistics: We count\./);

  // A discarded recording leaves nothing behind. On a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("assessment-listen-start").click();
  await page.getByTestId("assessment-question").first().waitFor();
  await shot("assessment-phone");
  await page.getByTestId("assessment-listen-discard").click();
  await page.getByTestId("assessment-listen-start").waitFor({ state: "visible" });
  assert.equal((await readdir(sessions)).length, 2);
  assert.equal(sentPrompts.length, 3);

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(failedApiCalls, []);
});
