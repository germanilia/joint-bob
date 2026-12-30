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
  // The shipped Pi default is an OpenAI model this node cannot run, so another one is named as the one used here.
  const piDefault = await page.evaluate(async () => {
    const { api } = await import("/app/api.js" as string);
    return api("/api/settings/pi-default");
  });
  assert.equal(piDefault.provider, "dev-environment");
  assert.equal(piDefault.replaces.provider, "openai-codex");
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
  assert.match(await picker.locator("option").first().innerText(), /^Full Auto: /);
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

  // A model saved in Settings → AI-DLC that this machine does not offer is passed over for Full Auto.
  await page.evaluate(async () => {
    const { api } = await import("/app/api.js" as string);
    await api("/api/aidlc/settings", { method: "PUT", body: JSON.stringify({ model: { harnessId: "claude", provider: "claude", modelId: "a-model-that-is-gone" }, defaults: null }) });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".project-card").first().waitFor({ state: "visible" });

  // Settings → AI-DLC says so, and what is chosen there is what a new setup starts from.
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-aidlc").click();
  const model = page.getByTestId("aidlc-settings-model");
  await model.waitFor({ state: "visible" });
  assert.match(await model.locator("option").first().innerText(), /^Full Auto/);
  assert.match(await model.locator("option").last().innerText(), /a-model-that-is-gone \(not available here/);
  await model.selectOption("");
  await page.getByTestId("aidlc-settings-role-security").check();
  await page.getByTestId("aidlc-settings-depth").selectOption("minimal");
  await shot("settings");
  await page.waitForFunction(async () => {
    const { api } = await import("/app/api.js" as string);
    const { settings } = await api("/api/aidlc/settings");
    return settings.model === null && settings.defaults?.defaultDepth === "minimal" && settings.defaults.rolesPool.includes("security");
  });
  const fresh = await page.evaluate(async (projectId) => {
    const { api } = await import("/app/api.js" as string);
    return (await api(`/api/projects/${projectId}/aidlc`)).config;
  }, node.projects[1].id);
  assert.equal(fresh.defaultDepth, "minimal");
  assert.ok(fresh.rolesPool.includes("security"));

  // Settings → Harnesses pre-selects the Pi model that runs here, and says which saved one it replaces.
  await page.getByTestId("settings-tab-engines").click();
  await page.getByTestId("harness-tab-pi").click();
  const replaced = page.getByTestId("settings-pi-default-replaced");
  await replaced.waitFor({ state: "visible" });
  assert.match(await replaced.innerText(), /openai-codex\/.+ cannot run on this machine\. New conversations use dev-environment\/dev-model here\./);
  assert.deepEqual(pageErrors, []);
});
