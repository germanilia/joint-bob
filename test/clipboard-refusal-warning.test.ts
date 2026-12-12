import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const relaySource = (await readFile("public/app/relay-ui.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

/** The real copyText in a browser whose clipboard write fails with `failure`. */
async function copyWith(failure: Error) {
  const warnings: string[] = [];
  const reports: string[] = [];
  const toast = Object.assign(
    (message: string, _duration: number, severity: string) => { if (severity === "warning") warnings.push(message); },
    { error: (message: string) => reports.push(message) },
  );
  const { copyText } = runInNewContext(`${relaySource}\n({ copyText })`, {
    toast, scrollerOf() {}, document: {},
    navigator: { clipboard: { writeText: async () => { throw failure; } } },
  });
  await copyText("value", "Copied");
  return { warnings, reports };
}

test("a clipboard write Safari refuses is a warning, with no error report", async () => {
  const refused = new DOMException("The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.", "NotAllowedError");
  assert.deepEqual(await copyWith(refused), { warnings: ["The browser blocked the clipboard. Select the text and copy it."], reports: [] });
});

test("any other clipboard failure is still reported", async () => {
  assert.deepEqual(await copyWith(new DOMException("Document is not focused.", "SecurityError")), { warnings: [], reports: ["Document is not focused."] });
});

test("transcript copies never report a clipboard the browser refused", async () => {
  const transcript = await readFile("public/app/chat-transcript.js", "utf8");
  assert.equal((transcript.match(/error\.name (?:===|!==) "NotAllowedError"/g) ?? []).length, 2);
});
