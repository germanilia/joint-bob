import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

const ANSWER = {
  roles: ["tech_lead", "product_pm"],
  scopes: ["feature", "bugfix"],
  defaultDepth: "comprehensive",
  modules: { releases: true },
  merge: { autoMergeCategories: [], requireHumanSignoffForUserFacing: true },
  tools: { tasks: { provider: "jira", location: "PAY", pickup: { by: "status", value: "Ready for AI" } } },
  notifications: { channel: "slack", destination: "#releases" },
  jobsOff: ["self_healing.stale_pr_cleanup"],
  existing: [{ ref: "A1", job: "core.pr_reviewer", note: "Reviews open pull requests every morning." }],
  notes: "A small team with a live product.",
};
const TEXT = "We are three people and the product is live. I am tech lead and product. Tasks are in Jira, project PAY. Post releases to #releases.";

test("AI-DLC intake: what the person writes fills the wizard instead of the recommended answers", { timeout: 180_000 }, async (t) => {
  let generator = "";
  const { page, environment, node } = await nativeUiFixture(t, (root) => {
    generator = path.join(root, "intake.mjs");
    return { JOINT_BOB_AIDLC_INTAKE_GENERATOR: generator };
  });
  // Text that says "garbled" gets an answer that is no JSON.
  await writeFile(generator, `import { writeFileSync } from "node:fs";
export default async ({ material, model }) => {
  writeFileSync(${JSON.stringify(path.join(path.dirname(generator), "model.json"))}, JSON.stringify(model ?? null));
  return material.includes("garbled") ? "I cannot say" : ${JSON.stringify(JSON.stringify(ANSWER))};
};`);
  const readBy = async () => JSON.parse(await readFile(path.join(path.dirname(generator), "model.json"), "utf8"));
  await page.setViewportSize({ width: 1740, height: 1200 });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const shot = async (name: string) => { if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/${name}.png` }); };

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card").first().waitFor({ state: "visible" });
  // An automation can be created once the app has started and its agents are ready.
  await page.waitForFunction(async () => (await import("/app/state.js" as string)).state.preferencesLoaded);
  const project = node.projects[1];
  const setPiDefault = (modelId: string) => page.evaluate(async (model) => {
    const { api } = await import("/app/api.js" as string);
    const { conversationDefaults } = await api("/api/settings");
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ conversationDefaults: { ...conversationDefaults, pi: { provider: "dev-environment", modelId: model, thinkingLevel: "medium" } } }) });
  }, modelId);
  await setPiDefault("dev-model");
  await page.evaluate(async (projectId) => {
    const { api } = await import("/app/api.js" as string);
    await api("/api/automations", { method: "POST", body: JSON.stringify({ name: "Morning look", target: { kind: "project", projectId }, context: "Review every open pull request and comment.", trigger: "schedule", schedule: { frequency: "daily", hour: 9, minute: 0, weekday: 1, timezone: "UTC" } }) });
  }, project.id);

  await page.locator(`.list-row[data-project-id="${project.id}"]`).getByTestId("project-menu-button").click();
  await page.getByTestId("project-aidlc-button").click();
  const next = page.getByTestId("aidlc-wizard-next");
  const text = page.getByTestId("aidlc-intake-text");
  await text.waitFor({ state: "visible" });
  assert.equal(await next.innerText(), "Skip, use the recommended answers");

  await text.fill("garbled");
  assert.equal(await next.innerText(), "Read and fill in");
  await next.click();
  await page.getByText("The model's answer could not be used. Try again.").waitFor({ state: "visible" });

  // The automatic model is offered first; the person can pick one for the reading.
  const picker = page.getByTestId("aidlc-reader-model");
  await picker.waitFor({ state: "visible" });
  assert.match(await picker.locator("option").first().innerText(), /^Automatic: /);
  assert.equal(await readBy(), null, "nothing picked means the automatic model reads");
  await picker.selectOption({ index: 1 });
  const picked = JSON.parse(await picker.inputValue()) as string[];
  await text.fill(TEXT);
  await shot("intake");
  await next.click();
  const results = page.getByTestId("aidlc-intake-results");
  await results.waitFor({ state: "visible" });
  assert.equal(await next.innerText(), "Next");
  assert.deepEqual(await readBy(), { harnessId: picked[0], provider: picked[1], modelId: picked[2] });
  // Another model means the text can be read again.
  await picker.selectOption("");
  assert.equal(await next.innerText(), "Read and fill in");
  await picker.selectOption(JSON.stringify(picked));
  assert.equal(await next.innerText(), "Next");
  const changes = await page.getByTestId("aidlc-intake-changes").innerText();
  for (const expected of [/Roles: Tech Lead \/ Dev, Product \/ PM/, /Kinds of work: Feature, Bugfix/, /Depth: comprehensive/, /Releases: on/, /Tasks: Jira, PAY, taken up by status “Ready for AI”/, /Merges by itself: nothing/, /Notifications: Slack #releases/, /Imported as PR Reviewer: Morning look/, /Not created: Stale PR Cleanup/]) assert.match(changes, expected);
  assert.match(await page.getByTestId("aidlc-intake-reviews").innerText(), /Morning look: does the job of PR Reviewer\. Reviews open pull requests every morning\./);
  assert.match(await page.getByTestId("aidlc-intake-notes").innerText(), /A small team/);
  await shot("intake-results");

  // The next steps hold those answers, and the person can change them as before.
  await next.click();
  assert.equal(await page.getByTestId("aidlc-tasks-provider").inputValue(), "jira");
  assert.equal(await page.getByTestId("aidlc-tasks-location").inputValue(), "PAY");
  await page.getByTestId("aidlc-step-roles").click();
  assert.equal(await page.getByTestId("aidlc-role-product_pm").isChecked(), true);
  assert.equal(await page.getByTestId("aidlc-role-qa_reviewer").isChecked(), false);
  await page.getByTestId("aidlc-step-import").click();
  assert.match(await page.locator('[data-testid^="aidlc-import-verdict-"]').innerText(), /From your intake review: does the job of PR Reviewer/);
  await page.getByTestId("aidlc-step-preview").click();
  const planned = page.getByTestId("aidlc-plan-automations");
  await planned.waitFor({ state: "visible" });
  assert.match(await planned.innerText(), /Issue Implementer/);
  assert.doesNotMatch(await planned.innerText(), /Create\s+PR Reviewer|Stale PR Cleanup/);
  assert.match(await planned.innerText(), /Morning look\s+Does PR Reviewer\. It is not changed\./);

  // A changed text is read afresh.
  await page.getByTestId("aidlc-step-intake").click();
  await text.fill("garbled after all");
  assert.equal(await next.innerText(), "Read and fill in");

  // A saved default the agent no longer has: the page says so and selects a model that is there.
  await setPiDefault("a-model-that-is-gone");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".project-card").first().waitFor({ state: "visible" });
  await page.locator(`.list-row[data-project-id="${project.id}"]`).getByTestId("project-menu-button").click();
  await page.getByTestId("project-aidlc-button").click();
  const missing = page.getByTestId("aidlc-reader-missing");
  await missing.waitFor({ state: "visible" });
  assert.match(await missing.innerText(), /a-model-that-is-gone, is not available on this machine\. .+ is selected instead\./);
  assert.notEqual(await picker.inputValue(), "");
  await shot("intake-missing-model");
  assert.deepEqual(pageErrors, []);
});
