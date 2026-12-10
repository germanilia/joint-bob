import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile("public/app/team-voice.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

/** A stand-in element that keeps its listeners, enough for the recorder's button and recording line. */
function element() {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    listeners, dataset: {}, classList: { toggle() {} },
    setAttribute() {}, append() {},
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
}

/** The real recorder in a browser whose microphone request fails with `failure`; a keyboard press on the button starts it. */
async function pressMic(failure: Error) {
  const warnings: string[] = [];
  const failures: string[] = [];
  const { createVoiceRecorder } = runInNewContext(`${source}\n({ createVoiceRecorder })`, {
    Error, Set, Date, setInterval, clearInterval,
    window: { addEventListener() {} },
    navigator: { mediaDevices: { getUserMedia: async () => { throw failure; } } },
    makeNode: element,
    makeButton: element,
    toast: (message: string, _duration: number, severity: string) => { if (severity === "warning") warnings.push(message); },
  });
  const recorder = createVoiceRecorder(element(), { onRecorded() {}, fail: (error: Error) => failures.push(error.message) });
  recorder.mic.listeners.get("click")({ detail: 0 });
  await new Promise(resolve => setImmediate(resolve));
  return { warnings, failures };
}

test("dismissing or refusing the microphone prompt is a warning, with no error report", async () => {
  for (const failure of [new DOMException("Permission dismissed", "NotAllowedError"), new DOMException("Permission denied", "NotAllowedError")]) {
    assert.deepEqual(await pressMic(failure), { warnings: [`The microphone could not be used: ${failure.message}`], failures: [] });
  }
});

test("a device with no microphone is a warning, with no error report", async () => {
  assert.deepEqual(await pressMic(new DOMException("Requested device not found", "NotFoundError")),
    { warnings: ["The microphone could not be used: Requested device not found"], failures: [] });
});

test("any other microphone failure is still reported", async () => {
  assert.deepEqual(await pressMic(new DOMException("Could not start audio source", "NotReadableError")),
    { warnings: [], failures: ["The microphone could not be used: Could not start audio source"] });
});
