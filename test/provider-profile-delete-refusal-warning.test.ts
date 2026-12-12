import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const apiSource = (await readFile("public/app/api.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const profilesSource = await readFile("public/app/provider-profiles.js", "utf8");
const deleteSource = profilesSource.match(/^async function deleteProfile\(id\) \{[\s\S]*?^\}$/m)?.[0];
assert.ok(deleteSource, "provider-profiles.js defines deleteProfile");

/** The real api() and the profile card's delete request over it; the DELETE gets `answer`. */
async function deleteWith(answer: { status: number; error: string }) {
  const reported: string[] = [];
  const warnings: string[] = [];
  const window = new EventTarget();
  window.addEventListener("joint-bob-client-error", (event) => reported.push((event as CustomEvent).detail.message));
  const globals = { Error, TypeError, URLSearchParams, window, CustomEvent, Event, clearTimeout, setTimeout };
  const { api } = runInNewContext(`${apiSource}\n({ api })`, {
    ...globals, console: { warn: () => {} }, state: { csrfToken: "x" }, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
    fetch: async () => Response.json({ error: answer.error }, { status: answer.status }),
  });
  const toast = (message: string, _duration: number, severity: string) => { if (severity === "warning") warnings.push(message); };
  const deleteProfile = runInNewContext(`${deleteSource}\ndeleteProfile`, { ...globals, api, toast });
  const outcome = await deleteProfile("p1").then((deleted: boolean) => ({ deleted }), (error: Error) => ({ error: error.message }));
  return { reported, warnings, outcome };
}

test("a profile delete refused during a sign-in is a warning, with no error report", async () => {
  const result = await deleteWith({ status: 409, error: "A login is in progress" });
  assert.deepEqual(result.reported, []);
  assert.deepEqual(result.warnings, ["Cancel the sign-in in progress, then delete the profile."]);
  assert.deepEqual(result.outcome, { deleted: false });
});

test("other 409 refusals show the node's reason as a warning", async () => {
  const result = await deleteWith({ status: 409, error: "This profile is busy. Wait for its current turn to finish." });
  assert.deepEqual(result.reported, []);
  assert.deepEqual(result.warnings, ["This profile is busy. Wait for its current turn to finish."]);
  assert.deepEqual(result.outcome, { deleted: false });
});

test("other profile delete failures are still reported", async () => {
  const result = await deleteWith({ status: 500, error: "Disk full" });
  assert.equal(result.reported.length, 1);
  assert.match(result.reported[0], /Disk full/);
  assert.deepEqual(result.warnings, []);
  assert.ok("error" in result.outcome);
});
