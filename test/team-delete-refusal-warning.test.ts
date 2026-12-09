import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const REFUSAL = "Disconnect this team from Telegram before deleting it";
const apiSource = (await readFile("public/app/api.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const teamSource = await readFile("public/app/control-team.js", "utf8");
const deleteButtonSource = teamSource.match(/^const deleteButton = [\s\S]*?^};$/m)?.[0];
assert.ok(deleteButtonSource, "control-team.js defines deleteButton");

/** The real api() and the team page's Delete button over it; the DELETE gets `answer`. */
async function clickDelete(answer: { status: number; error: string }) {
  const reported: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const done: string[] = [];
  const window = new EventTarget();
  window.addEventListener("joint-bob-client-error", (event) => reported.push((event as CustomEvent).detail.message));
  const globals = { Error, TypeError, URLSearchParams, window, CustomEvent, Event, clearTimeout, setTimeout };
  const { api } = runInNewContext(`${apiSource}\n({ api })`, {
    ...globals, console: { warn: () => {} }, state: { csrfToken: "token" }, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
    fetch: async () => Response.json({ error: answer.error }, { status: answer.status }),
  });
  const toast = (message: string, _duration: number, severity: string) => (severity === "warning" ? warnings : done).push(message);
  let click: () => Promise<void> = async () => {};
  const button = (_text: string, _id: string, fn: () => Promise<void>) => {
    click = () => Promise.resolve().then(fn).catch((error: Error) => { errors.push(error.message); });
    return {};
  };
  const deleteButton = runInNewContext(`${deleteButtonSource}\ndeleteButton`, {
    ...globals, api, toast, button, confirmAction: async () => true, exitTeamContext: () => done.push("left"), loadTeams: async () => {},
  });
  deleteButton("t1", "Research");
  await click();
  return { reported, errors, warnings, done };
}

test("a team delete refused while on Telegram is a warning, with no error report", async () => {
  const result = await clickDelete({ status: 409, error: REFUSAL });
  assert.deepEqual(result.reported, []);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, [`"Research" was not deleted. ${REFUSAL}`]);
  assert.deepEqual(result.done, []);
});

test("other team delete failures are still reported", async () => {
  const result = await clickDelete({ status: 500, error: "Disk full" });
  assert.equal(result.reported.length, 1);
  assert.match(result.reported[0], /Disk full/);
  assert.equal(result.errors.length, 1);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.done, []);
});
