import assert from "node:assert/strict";
import test from "node:test";
import type { AuthSession } from "../src/auth.js";
import { bobSpokenText } from "../src/server/bob-speech.js";
import { checkedSteps, needsYes, nextAppSteps, parseAppAnswer, setAppDecider, type AppControl } from "../src/server/control-center-app.js";

const control = (id: string, kind: AppControl["kind"], label: string, section = "", extra: Partial<AppControl> = {}): AppControl => ({ id, kind, label, section, ...extra });
const controls = [
  control("c1", "button", "Save"), control("c2", "button", "Delete project"), control("c3", "choice", "Language", "Voice", { options: ["English", "Hebrew"] }),
  control("c4", "switch", "Run conversations", "Member access"), control("c5", "text", "Name"), control("c6", "tab", "Updates"), control("c7", "switch", "Sounds", "Notifications"),
];
const places = ["Costs", "Mark done"];

test("a step that deletes, sends or gives access waits for a yes; the rest does not", () => {
  const press = (id: string) => needsYes({ do: "press", control: id }, controls.find((entry) => entry.id === id));
  assert.equal(press("c1"), false);
  assert.equal(press("c2"), true);
  assert.equal(press("c4"), true, "a switch that gives access");
  assert.equal(press("c6"), false, "a tab only shows something");
  assert.equal(press("c7"), false);
  for (const label of ["Send", "Share with cluster", "Sign out", "Merge pull request", "Close cluster", "Yes"]) assert.equal(needsYes({ do: "press", control: "x" }, control("x", "button", label)), true, label);
  assert.equal(needsYes({ do: "press", control: "x" }, control("x", "button", "Close")), false, "closing a panel");
  assert.equal(needsYes({ do: "open", place: "Costs" }, undefined), false);
});

test("only controls, options and places the page listed are used, and nothing follows a step that waits", () => {
  const steps = (list: Parameters<typeof checkedSteps>[0]) => checkedSteps(list, { controls, places });
  assert.deepEqual(steps([{ do: "open", place: "Costs" }, { do: "press", control: "c99" }, { do: "press", control: "c1" }]), [{ do: "open", place: "Costs" }]);
  assert.deepEqual(steps([{ do: "choose", control: "c3", option: "Klingon" }]), []);
  assert.deepEqual(steps([{ do: "type", control: "c5", text: "Billing" }, { do: "press", control: "c2" }, { do: "press", control: "c1" }]), [
    { do: "type", control: "c5", text: "Billing" }, { do: "press", control: "c2", ask: "Press “Delete project”?" },
  ]);
});

test("the agent's answer counts only when it has the asked shape", () => {
  assert.deepEqual(parseAppAnswer('Here:\n{"steps":[{"do":"press","control":"c1"}],"finished":false}'), { steps: [{ do: "press", control: "c1" }], finished: false, say: "" });
  assert.equal(parseAppAnswer('{"steps":[{"do":"run","code":"alert(1)"}],"finished":false}'), null);
  assert.equal(parseAppAnswer("done"), null);
});

test("Bob says his words without markdown, addresses or link tokens", () => {
  assert.equal(bobSpokenText("**Two** are running: [[conversation:3]]\n- `build`\n- [docs](https://example.com/a)"), "Two are running: \nbuild\ndocs");
});

test("a UI model that does not answer in time is told in the chat and ends the run", async () => {
  setAppDecider(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
  const session = { accountId: "acc-1", userId: "acc-1", username: "acc-1", role: "admin" } as AuthSession;
  const answer = await nextAppSteps(session, { goal: "Open the costs", screen: "Home", text: "", places, controls, done: [], undoable: false });
  assert.deepEqual(answer.steps, []);
  assert.equal(answer.finished, true);
  assert.match(answer.reply!.text, /took too long to answer\. Try again/);
  assert.equal(answer.reply!.actions?.[0]?.id, "bob.open-settings");
});
