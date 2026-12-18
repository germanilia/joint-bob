import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

// Settings → Voice chooses how this computer listens and speaks; the message box records with the same microphone.

const FAKE_MIC = `
  navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
  window.MediaRecorder = class extends EventTarget {
    constructor() { super(); this.mimeType = "audio/webm"; }
    start() {}
    stop() {
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["sound"], { type: "audio/webm" }) }));
      this.dispatchEvent(new Event("stop"));
    }
  };`;

test("Settings → Voice saves the engines and installs the local one; the message box mic adds the words", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.addInitScript({ content: FAKE_MIC });
  let settings = { listen: "auto", openaiListenModel: "gpt-4o-transcribe", language: "auto", reply: "auto", openaiVoice: "coral" };
  let local = { allowed: true, installed: false, installing: false, installError: null, reason: null };
  const puts: unknown[] = [];
  const view = () => ({ settings, local, choices: { openaiVoices: ["alloy", "coral", "nova"] } });
  await page.route("**/api/voice-settings**", route => {
    if (route.request().method() === "PUT") {
      settings = route.request().postDataJSON();
      puts.push(settings);
      if (settings.listen === "local") local = { ...local, installing: true };
    }
    return route.fulfill({ json: view() });
  });
  const heard: Array<{ mimeType: string; audio: string }> = [];
  await page.route("**/api/voice/transcribe", route => {
    heard.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: "שלום מהמיקרופון" } });
  });

  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await page.getByTestId("settings-open-button").click();
  await page.locator("#settingsDialog[open]").waitFor();
  await page.getByTestId("settings-tab-voice").click();
  await page.getByText("Whisper and Kokoro are not installed on this computer.").waitFor();
  assert.equal(await page.getByTestId("voice-local-install").isVisible(), true);
  assert.equal(await page.getByTestId("voice-openai-voice").inputValue(), "coral");

  await page.getByTestId("voice-reply").selectOption("openai");
  await page.getByTestId("voice-openai-voice").selectOption("nova");
  await page.getByTestId("voice-language").selectOption("he");
  await page.getByTestId("voice-listen").selectOption("local");
  await page.getByText(/Installing Whisper and Kokoro on this computer/).waitFor();
  assert.deepEqual(puts.at(-1), { listen: "local", openaiListenModel: "gpt-4o-transcribe", language: "he", reply: "openai", openaiVoice: "nova" });
  assert.equal(await page.getByTestId("voice-openai-listen-model").isVisible(), false, "the OpenAI model is hidden when OpenAI does not listen");
  assert.equal(await page.getByTestId("voice-local-install").isVisible(), false);
  await page.keyboard.press("Escape");
  await page.locator("#settingsDialog[open]").waitFor({ state: "hidden" });

  // The microphone follows the message box: usable exactly when the box is.
  const mic = page.getByTestId("chat-voice-record");
  const box = page.getByTestId("chat-message-input");
  assert.equal(await mic.isDisabled(), await box.isDisabled());
  await page.evaluate(() => { (document.getElementById("messageInput") as HTMLTextAreaElement).disabled = false; });
  await page.waitForFunction(() => !(document.getElementById("composerMic") as HTMLButtonElement).disabled);
  await box.fill("Please say:");
  await page.evaluate(() => { document.documentElement.dataset.motion = "calm"; });
  await mic.click();
  await page.getByTestId("chat-voice-recording").waitFor({ state: "visible" });
  const recording = await mic.evaluate((button) => {
    const style = getComputedStyle(button);
    return { border: style.borderTopWidth, shadow: style.boxShadow, animation: style.animationName };
  });
  assert.deepEqual(recording, { border: "0px", shadow: "none", animation: "none" });
  assert.equal(await box.isVisible(), false, "the recording line takes the box's place");
  await mic.click();
  await page.waitForFunction(() => (document.getElementById("messageInput") as HTMLTextAreaElement).value.includes("שלום"));
  assert.equal(await box.inputValue(), "Please say: שלום מהמיקרופון");
  assert.equal(heard.length, 1);
  assert.equal(heard[0].mimeType, "audio/webm");
  assert.equal(Buffer.from(heard[0].audio, "base64").toString(), "sound");
});
