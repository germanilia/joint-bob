import assert from "node:assert/strict";
import test from "node:test";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { waitInPage } from "./wait-in-page.js";

// 2026-12-10: Settings said "Loading settings…" for 4 to 6 s each time it opened. It waited for every agent's install and
// sign-in check (Pi's took 4 s, Antigravity's 2.7 s), though it needs only the agents' descriptions.
test("Settings opens without waiting for the agents' sign-in checks, and shows them when they answer", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const session = await signIn(environment, node);
  const described = await api<{ harnesses: Array<{ id: string; ready?: boolean; configuration?: unknown }> }>(node, session, "GET", "/harnesses?checks=0");
  assert.ok(described.body.harnesses.some(({ configuration }) => configuration), "the descriptions Settings draws are there");
  assert.ok(described.body.harnesses.every((harness) => !("ready" in harness) && !("unavailableReason" in harness)), "nothing was checked");
  const checked = await api<{ harnesses: Array<{ ready?: boolean }> }>(node, session, "GET", "/harnesses");
  assert.ok(checked.body.harnesses.every(({ ready }) => typeof ready === "boolean"), "the full list still says which agents are ready");

  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await waitInPage(page, async () => (await import("/app/state.js")).state.preferencesLoaded);
  // The agents' checks are held back until the test lets them answer, as a slow sign-in check is.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let checksAnswered = false;
  await page.route(/\/api\/harnesses$/, async (route) => { await held; checksAnswered = true; await route.continue(); });

  await page.getByTestId("settings-open-button").click();
  await page.locator('#settingsForm[data-ready="true"]').waitFor();
  assert.equal(checksAnswered, false, "Settings was ready while the agents' checks were still out");
  await page.getByTestId("settings-tab-engines").click();
  await page.getByTestId("harness-tab-antigravity").click();
  const status = page.getByTestId("antigravity-login-status");
  await status.getByText("Checking whether Google Antigravity is signed in on this node…").waitFor();
  release();
  await assert.doesNotReject(status.getByText(/Google Antigravity is signed in on this node|Sign in with Google to use Antigravity/).waitFor({ timeout: 15_000 }));
});
