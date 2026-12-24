import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { type Page } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";

// Bob works the app from his floating window, by text and by voice: he opens pages, works a settings page, asks before a step
// that cannot be taken back, undoes what he did, and stays in reach over Settings. His agent is a stub that answers from files.

/** A microphone and speakers the test plays: `loud` is what the person says, `spoken` counts what Bob said aloud, each `length` ms long. */
const FAKE_SOUND = `
  window.sound = { loud: 0, spoken: 0, length: 3000 };
  MediaDevices.prototype.getUserMedia = async () => { const track = { stop() {}, enabled: true }; return { getTracks: () => [track], getAudioTracks: () => [track] }; };
  window.MediaRecorder = class extends EventTarget {
    constructor() { super(); this.mimeType = "audio/webm"; this.state = "inactive"; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["sound"], { type: "audio/webm" }) }));
      this.dispatchEvent(new Event("stop"));
    }
  };
  window.AudioContext = class {
    destination = {};
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createAnalyser() { return { getFloatTimeDomainData: (samples) => samples.fill(window.sound.loud) }; }
    createMediaStreamSource() { return { connect() {} }; }
    decodeAudioData() { return Promise.resolve({}); }
    createBufferSource() {
      const source = { connect() {}, start() { window.sound.spoken += 1; source.timer = setTimeout(() => source.onended(), window.sound.length); }, stop() { clearTimeout(source.timer); source.onended(); } };
      return source;
    }
  };`;

async function signedIn(t: Parameters<typeof nativeUiFixture>[0]) {
  let stubs = "";
  const fixture = await nativeUiFixture(t, (root) => { stubs = path.join(root, "stubs"); return { JOINT_BOB_TEST_AUTOMATION_DIR: stubs }; });
  await mkdir(stubs, { recursive: true });
  const { page, node, environment } = fixture;
  await page.addInitScript({ content: FAKE_SOUND });
  await page.addInitScript(() => localStorage.removeItem("joint-bob-start-view")); // open as the app does, on his page
  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await page.locator("body.bob-chat-page").waitFor(); // the app opens on his page
  const answers = (organize: unknown, app: unknown[] = []) => Promise.all([
    writeFile(path.join(stubs, "organize.json"), JSON.stringify(organize)), writeFile(path.join(stubs, "app.json"), JSON.stringify(app)),
  ]);
  return { ...fixture, answers };
}
async function tell(page: Page, text: string) {
  await page.getByTestId("control-chat-input").fill(text);
  await page.getByTestId("control-chat-input").press("Enter");
}
const chat = (page: Page) => page.getByTestId("control-chat-messages");

test("Bob opens pages, works a settings page, asks before a risky step and takes back what he did", { timeout: 180_000 }, async (t) => {
  const { page, answers, node } = await signedIn(t);

  // A page by name opens at once, with nothing sent to an agent.
  await tell(page, "open the costs page");
  await page.locator("body.costs-page").waitFor();
  await page.locator("body.bob-floating").waitFor(); // he left his page along with the person

  // Settings covers the page, and Bob comes with it.
  await tell(page, "show me voice settings");
  await page.locator("#settingsDialog[open]").waitFor();
  await page.getByTestId("control-chat-input").waitFor();
  assert.equal(await page.getByTestId("control-chat").evaluate((window) => Boolean(window.closest("#settingsDialog"))), true, "his window is in the dialog, so it can be used");

  // He works the page: chooses, reads it again, and says what he did. Undo puts the value back.
  const reply = page.getByTestId("voice-reply");
  const before = await reply.inputValue();
  const label = "Voice engine";
  const option = await reply.evaluate((node: HTMLSelectElement) => [...node.options].find((entry) => entry.value === "openai")!.textContent!.replace(/\s+/g, " ").trim());
  await answers({ intent: "use-app", goal: "read replies aloud with OpenAI" }, [{ steps: [{ do: "choose", control: label, option }], finished: false }, { steps: [], finished: true, say: "Replies are read by OpenAI now." }]);
  await tell(page, "set the reply voice to OpenAI");
  await chat(page).getByText("Replies are read by OpenAI now.").waitFor();
  assert.equal(await reply.inputValue(), "openai");
  await tell(page, "undo");
  await page.waitForFunction((value) => (document.querySelector('[data-testid="voice-reply"]') as HTMLSelectElement).value === value, before);

  // A step that cannot be taken back waits for a yes. "No" leaves everything as it is.
  await page.getByTestId("settings-tab-voice").click();
  await page.keyboard.press("Escape");
  await page.locator("#settingsDialog[open]").waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("control-chat").evaluate((window) => Boolean(window.closest("#settingsDialog"))), false, "he is back over the page");
  await page.evaluate(`{
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: "Delete everything" });
    button.addEventListener("click", () => { document.body.dataset.deleted = String(Number(document.body.dataset.deleted ?? 0) + 1); });
    button.style.cssText = "position:fixed;top:80px;left:420px;z-index:30";
    document.body.append(button);
  }`);
  const risky = { steps: [{ do: "press", control: "Delete everything" }], finished: false };
  await answers({ intent: "use-app", goal: "press delete everything" }, [risky]);
  await tell(page, "press delete everything");
  await page.getByTestId("bob-hands").getByText("Press “Delete everything”?").waitFor();
  await tell(page, "no");
  await page.getByTestId("bob-hands").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.body.dataset.deleted), undefined);
  await answers({ intent: "use-app", goal: "press delete everything" }, [risky, { steps: [], finished: true, say: "It is deleted." }]);
  await tell(page, "press delete everything");
  await page.getByTestId("bob-hands-yes").click();
  await chat(page).getByText("It is deleted.").waitFor();
  assert.equal(await page.evaluate(() => document.body.dataset.deleted), "1");

  // A change by name happens at once, and "undo" takes it back.
  const workspaces = () => page.evaluate(async () => ((await (await fetch("/api/workspaces")).json()) as { workspaces: Array<{ label: string }> }).workspaces.map((entry) => entry.label));
  await answers({ intent: "create-workspace", name: "Clients" });
  await tell(page, "create a workspace called Clients");
  await chat(page).getByText('Created the workspace "Clients".').waitFor();
  assert.ok((await workspaces()).includes("Clients"));
  await tell(page, "undo that");
  await chat(page).getByText('Deleted the workspace "Clients".').waitFor();
  assert.equal((await workspaces()).includes("Clients"), false);

  // He opens a project the person names.
  const [project] = node.projects;
  await answers({ intent: "open-project", projectId: project.id });
  await tell(page, `open the ${project.name} project`);
  await page.locator(".project-card.active").first().waitFor({ state: "attached" });
});

test("talking with Bob: he listens, answers aloud and listens again, stops when talked over, and says yes and goodbye", { timeout: 180_000 }, async (t) => {
  const { page, answers } = await signedIn(t);
  const words = ["create a workspace called Clients", "undo", "open costs", "goodbye"];
  const said: string[] = [];
  await page.route("**/api/control-center/bob/listen", (route) => route.fulfill({ json: { text: words.shift() } }));
  await page.route("**/api/control-center/bob/speak", (route) => { said.push(route.request().postDataJSON().text); return route.fulfill({ contentType: "audio/mpeg", body: "mp3" }); });
  await page.getByTestId("bob-voice-start").click();
  const state = page.getByTestId("bob-voice-state");
  await state.getByText("Listening").waitFor();
  const speak = async () => {
    await page.locator('.bob-voice[data-state="listening"]').waitFor();
    await page.evaluate(() => { (window as unknown as { sound: { loud: number } }).sound.loud = 0.4; });
    await page.locator('.bob-voice[data-state="hearing"]').waitFor();
    await page.evaluate(() => { (window as unknown as { sound: { loud: number } }).sound.loud = 0; });
  };
  await answers({ intent: "create-workspace", name: "Clients" });
  await speak();
  await page.getByTestId("bob-voice-heard").getByText("create a workspace called Clients").waitFor();
  await chat(page).getByText('Created the workspace "Clients".').waitFor();
  // He is talked over: he stops at once and listens.
  await page.locator('.bob-voice[data-state="speaking"]').waitFor();
  await page.evaluate(() => { (window as unknown as { sound: { loud: number } }).sound.loud = 0.4; });
  await page.locator('.bob-voice[data-state="hearing"]').waitFor();
  await page.evaluate(() => { (window as unknown as { sound: { loud: number } }).sound.loud = 0; });
  await chat(page).getByText('Deleted the workspace "Clients".').waitFor();
  await page.evaluate(() => { (window as unknown as { sound: { length: number } }).sound.length = 100; });
  // The conversation goes on over another page.
  await speak();
  await page.locator("body.costs-page").waitFor();
  assert.equal(await page.getByTestId("bob-voice").isVisible(), true);
  await speak();
  assert.deepEqual(said, ['Created the workspace "Clients".', 'Deleted the workspace "Clients".', "Costs"], "he says each answer aloud");
  await page.getByTestId("bob-voice").waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), true, "typing is there again");
});

test("floating Bob window exposes in-window model settings, memory, and learned UI flows", { timeout: 180_000 }, async (t) => {
  const { page } = await signedIn(t);

  // Move off Bob's full page so Bob floats over the app.
  await tell(page, "open the costs page");
  await page.locator("body.costs-page").waitFor();
  await page.locator("body.bob-floating").waitFor();

  // Header action buttons (Clear, Memory, Settings) are visible and aligned in the floating Bob header.
  await page.getByTestId("control-chat-clear").waitFor({ state: "visible" });
  await page.getByTestId("control-chat-settings-button").waitFor({ state: "visible" });
  await page.getByTestId("bob-memory-button").waitFor({ state: "visible" });

  // Open in-window Settings and verify all four simplified model cards render.
  await page.getByTestId("control-chat-settings-button").click();
  await page.getByTestId("control-chat-settings").waitFor({ state: "visible" });
  for (const role of ["decision", "ui", "assistant", "memory"]) {
    await page.getByTestId(`bob-model-card-${role}`).waitFor({ state: "visible" });
  }

  // Save node-local model choices inside the floating window and verify persistence.
  await page.getByTestId("bob-model-provider-decision").selectOption("local");
  await page.getByTestId("bob-model-provider-memory").selectOption("off");
  await page.waitForFunction(async () => {
    const res = await (await fetch("/api/control-center/bob/model-settings")).json();
    return res.models?.decisionModel?.provider === "local" && res.models?.memoryModel === "off";
  });

  // Switch to Behavior tab and verify existing controls still live there.
  await page.getByTestId("bob-settings-tab-behavior").click();
  await page.getByTestId("control-bob-threshold").waitFor({ state: "visible" });

  // Clicking Memory button while floating opens the inline Memory & Flows tab without leaving the Costs page.
  await page.getByTestId("bob-memory-button").click();
  await page.getByTestId("bob-settings-pane-memory").waitFor({ state: "visible" });
  assert.equal(await page.locator("body.costs-page").count(), 1, "clicking Memory in floating mode stays on current page");
  await page.getByTestId("bob-inline-memory-add").waitFor({ state: "visible" });
  await page.getByText(/UI Flows \(\d+ learned · \d+ built-in\)/).waitFor({ state: "visible" });

  // Close settings, verify Clear button clears the chat.
  await page.getByTestId("control-chat-settings-button").click();
  await page.getByTestId("control-chat-clear").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="control-chat-entry"]').length === 0);
});
