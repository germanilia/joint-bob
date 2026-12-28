import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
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
  await writeFile(generator, `export default async ({ material }) => material.includes("garbled") ? "I cannot say" : ${JSON.stringify(JSON.stringify(ANSWER))};`);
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

  await text.fill(TEXT);
  await shot("intake");
  await next.click();
  const results = page.getByTestId("aidlc-intake-results");
  await results.waitFor({ state: "visible" });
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
  assert.deepEqual(pageErrors, []);
});
