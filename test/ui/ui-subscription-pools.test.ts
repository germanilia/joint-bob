import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function choose(page: Page | Locator, testid: string, search: string, label: string): Promise<void> {
  await page.getByTestId(testid).click();
  await page.getByTestId(`${testid}-search`).fill(search);
  await page.getByTestId(`${testid}-option`).filter({ hasText: label }).first().click();
}

test("subscription pools are built in their own tab, editable, testable, and cluster-scoped", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profile-add").waitFor();

  const addProfile = async (provider: "claude" | "openai-codex", label: string) => {
    if (provider === "openai-codex") await page.getByTestId("provider-profile-provider-pi").click();
    await page.getByTestId(`provider-profile-provider-${provider}`).click();
    await page.getByTestId("provider-profile-label").fill(label);
    await page.getByTestId("provider-profile-add").click();
    await page.getByTestId("provider-profile-row").filter({ hasText: label }).waitFor();
  };
  await addProfile("claude", "Claude work");
  await addProfile("openai-codex", "ChatGPT work");

  // A signed-in Claude profile offers Pi's Claude models (provider "anthropic") as fallbacks.
  const { profiles } = await page.evaluate(async () => (await fetch("/api/provider-profiles")).json()) as { profiles: Array<{ id: string; label: string }> };
  const claudeId = profiles.find((item) => item.label === "Claude work")!.id;
  const claudeAuth = path.join(node.dataDir, "provider-profile-auth", claudeId, "auth.json");
  await mkdir(path.dirname(claudeAuth), { recursive: true, mode: 0o700 });
  await writeFile(claudeAuth, JSON.stringify({ anthropic: { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 8 * 3_600_000 } }), { mode: 0o600 });
  await page.reload();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profiles-tab-pools").click();
  assert.equal(await page.getByTestId("subscription-pool-form").count(), 0, "the editor stays closed until New pool");
  assert.equal(await page.getByTestId("provider-profile-row").count(), 0, "profile cards live on the Profiles tab");
  await page.getByTestId("subscription-pool-new").click();
  assert.equal(await page.getByTestId("subscription-pool-fallback-claude").count(), 1);
  assert.equal(await page.getByTestId("subscription-pool-fallback-pi").count(), 1, "one optional choice per supported harness, regardless of pool providers");
  await page.getByTestId("subscription-pool-name").fill("Team pool");
  await choose(page, "subscription-pool-member-0", "Claude work", "Claude work");
  assert.equal(await page.getByTestId("subscription-pool-fallback-openai-codex").count(), 0, "only providers in the pool get a switching model");
  assert.equal(await page.getByTestId("subscription-pool-name").inputValue(), "Team pool", "choosing a member keeps the typed name");

  // Pi offers its own models in one unpartitioned picker, each with its provider; Claude models belong to the Claude harness, never Pi.
  await page.getByTestId("subscription-pool-fallback-pi").click();
  await page.getByTestId("subscription-pool-fallback-pi-option").filter({ hasText: "dev-environment/dev-model" }).first().waitFor();
  const listed = await page.getByTestId("subscription-pool-fallback-pi-option").evaluateAll((options) => options.map((option) => option.textContent ?? ""));
  await page.keyboard.press("Escape");
  assert.ok(listed.some((text) => text.includes("dev-environment/")), "Pi models retain their provider identity in the single harness picker");
  assert.equal(listed.some((text) => /anthropic\/|claude-/i.test(text)), false, `Pi never offers Claude models: ${listed.join(" | ")}`);
  await page.getByTestId("subscription-pool-fallback-claude").click();
  await page.getByTestId("subscription-pool-fallback-claude-option").filter({ hasText: "claude/" }).first().waitFor();
  const claudeModels = await page.getByTestId("subscription-pool-fallback-claude-option").allTextContents();
  assert.equal(claudeModels.some(text => text.includes("anthropic/")), false, "Claude uses its own catalogue, not Pi's");
  await page.keyboard.press("Escape");

  await page.getByTestId("subscription-pool-member-add").click();
  await choose(page, "subscription-pool-member-1", "ChatGPT work", "ChatGPT work");
  for (const provider of ["claude", "pi"]) {
    await choose(page, `subscription-pool-fallback-${provider}`, "Enter model ID", "Enter model ID…");
    await page.getByTestId(`subscription-pool-fallback-${provider}-custom`).fill(`${provider}-fallback-test-model`);
  }
  const poolResponses: string[] = [];
  page.on("response", async (response) => { if (response.url().includes("/api/provider-profiles/pools")) poolResponses.push(`${response.request().method()} ${response.status()} ${await response.text()}`); });
  await page.getByTestId("subscription-pool-save").click();
  const pool = page.getByTestId("subscription-pool-card").filter({ hasText: "Team pool" });
  // The success toast can appear before the card renders, so wait for the card and read the toast only on failure.
  const created = await pool.waitFor({ timeout: 10_000 }).then(() => true, () => false);
  if (!created) throw new Error(`Pool creation failed: toast=${await page.locator(".toast").last().innerText().catch(() => "none")} ui=${await page.getByTestId("subscription-pools").innerText()} requests=${poolResponses.join(",")} pageErrors=${pageErrors.join(" | ")}`);
  assert.match(await pool.innerText(), /Claude work[\s\S]*ChatGPT work/);
  assert.match(await pool.innerText(), /claude-fallback-test-model/);
  assert.match(await pool.innerText(), /pi-fallback-test-model/);
  assert.match(await pool.innerText(), /Not used yet/);
  const memberStatus = pool.locator(`[data-pool-status-id="${claudeId}"]`);
  await memberStatus.filter({ hasText: /^Ready on this node$/ }).waitFor();
  await page.evaluate(async (profileId) => {
    const { handleSocketPayload } = await import("/app/socket.js");
    handleSocketPayload({ type: "claudeProfileReadiness", profileId, readiness: "reauthenticate", message: "Claude rejected the saved sign-in." });
  }, claudeId);
  await memberStatus.filter({ hasText: /^Sign in again$/ }).waitFor();
  await page.getByTestId("provider-profiles-tab-profiles").click();
  await page.getByTestId("provider-profile-provider-claude").click();
  const claudeCard = page.getByTestId("provider-profile-row").filter({ hasText: "Claude work" });
  await claudeCard.getByTestId("provider-profile-status").getByText("Ready on this node", { exact: true }).waitFor();
  assert.equal(await claudeCard.getByTestId("provider-profile-signout").isVisible(), true);
  await page.getByTestId("provider-profiles-tab-pools").click();
  await memberStatus.filter({ hasText: /^Ready on this node$/ }).waitFor();

  await pool.getByTestId("subscription-pool-test").click();
  const simulated = page.getByTestId("subscription-pool-simulation-result");
  await choose(page, "subscription-pool-simulation-model", "Claude", "Claude");
  assert.equal(await simulated.innerText(), "The next turn uses Claude work.");
  await page.getByTestId("subscription-pool-simulation-cards").locator("button").first().click();
  assert.equal(await simulated.innerText(), "The next turn uses ChatGPT work.");
  await page.getByTestId("subscription-pool-simulation-back").click();

  await pool.getByTestId("subscription-pool-edit").click();
  await page.getByTestId("subscription-pool-name").fill("Team pool edited");
  await choose(page, "subscription-pool-fallback-claude", "Use default", "Use default");
  await choose(page, "subscription-pool-fallback-pi", "Use default", "Use default");
  await page.getByTestId("subscription-pool-save").click();
  const editedPool = page.getByTestId("subscription-pool-card").filter({ hasText: "Team pool edited" });
  await editedPool.waitFor();
  const savedPools = await page.evaluate(async () => (await fetch("/api/provider-profiles/pools")).json());
  assert.deepEqual(savedPools.pools.find((item: { name: string }) => item.name === "Team pool edited").fallbackModels, {}, "a mixed-provider pool saves without any selected model");
  const poolId = await editedPool.getAttribute("data-pool-id");
  assert.ok(poolId);
  await editedPool.getByTestId("subscription-pool-automation").click();
  await page.getByTestId("confirm-accept-button").click();
  await editedPool.getByTestId("subscription-pool-automation-badge").waitFor();
  const markedPools = await page.evaluate(async () => (await fetch("/api/provider-profiles/pools")).json());
  assert.equal(markedPools.pools.find((item: { id: string }) => item.id === poolId).automation, true, "the card marks the pool for automations");
  assert.equal((await editedPool.getByTestId("subscription-pool-automation").innerText()).trim(), "Stop automations");

  await page.getByTestId("provider-profiles-tab-assignments").click();
  const defaultChoice = page.getByTestId("provider-assignment-default-select");
  // Nothing is chosen yet, and Claude work is the only Claude profile, so it is used automatically.
  assert.equal((await defaultChoice.innerText()).trim(), "Automatic: Claude work");
  assert.match(await page.getByTestId("provider-assignment-default").innerText(), /your only Claude profile, Claude work, is used/);
  await page.getByTestId("pool-assignment-new").click();
  await choose(page, "pool-assignment-choice-select", "Team pool edited", "Team pool edited");
  await page.getByTestId("pool-assignment-add").click();
  await page.getByTestId("confirm-accept-button").click();
  await page.getByTestId("pool-assignment-row").filter({ hasText: "Team pool edited" }).filter({ hasText: "My default" }).waitFor();

  const cookie = (await page.context().cookies(node.url)).map(({ name, value }) => `${name}=${value}`).join("; ");
  const createdCluster = await page.evaluate(async () => {
    const { api } = await import("/app/api.js");
    return api("/api/clusters", { method: "POST", body: JSON.stringify({ name: "Pool test cluster" }) });
  });
  assert.ok(createdCluster.snapshot);
  const clusters = await page.request.get(`${node.url}/api/clusters`, { headers: { cookie } });
  const cluster = (await clusters.json()).clusters.find((item: { name: string }) => item.name === "Pool test cluster");
  assert.ok(cluster);
  await page.getByTestId("settings-tab-account").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profiles-tab-pools").click();
  assert.match(await editedPool.innerText(), /Used for My default/);
  assert.equal(await editedPool.getByTestId("subscription-pool-delete").isEnabled(), true, "an assigned pool can be deleted directly");
  assert.equal(await page.locator('[data-testid="cluster-pool-row"]').count(), 0, "no cluster pool has been assigned yet");

  // The Connections save publishes the cluster rule server-side, without a second UI mutation.
  const clusterRequests: string[] = [];
  page.on("request", (request) => { if (/\/api\/clusters?\/[^/]+\/subscription-pool|\/api\/cluster\/v2\//.test(new URL(request.url()).pathname)) clusterRequests.push(request.url()); });
  await page.getByTestId("provider-profiles-tab-assignments").click();
  await page.getByTestId("pool-assignment-new").click();
  await page.getByTestId("pool-assignment-scope").selectOption("cluster");
  await page.getByTestId("pool-assignment-cluster").selectOption(cluster.id);
  await choose(page, "pool-assignment-choice-select", "Team pool edited", "Team pool edited");
  const clusterChoice = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/provider-profiles/pool-selection" && response.request().method() === "PUT");
  await page.getByTestId("pool-assignment-add").click();
  await page.getByTestId("confirm-accept-button").click();
  const clusterSaved = await clusterChoice;
  assert.equal(clusterSaved.status(), 200, await clusterSaved.text());
  assert.deepEqual(clusterSaved.request().postDataJSON(), { scope: "cluster", scopeId: cluster.id, poolId: poolId });
  const { selections: afterSave } = await clusterSaved.json();
  const covered = afterSave.filter((item: { scope: string; poolId?: string | null }) => item.scope === "cluster" && item.poolId === poolId).map((item: { provider: string }) => item.provider).sort();
  assert.deepEqual(covered, ["claude", "openai-codex"], "the pool covers every provider its profiles use");
  const clusterException = page.getByTestId("pool-assignment-row").filter({ hasText: "Pool test cluster" });
  assert.match(await clusterException.innerText(), /cluster[\s\S]*Pool test cluster[\s\S]*uses[\s\S]*Team pool edited/i);
  assert.deepEqual(clusterRequests, [], "the browser saves through one authenticated Connections request");
  const clusterRule = await (await page.request.get(`${node.url}/api/clusters/${cluster.id}/subscription-pool`)).json();
  assert.equal(clusterRule.assignment.poolId, poolId, "a cluster pool assignment is shared, not merely a personal exception");
  t.diagnostic(`manager assign: PUT pool-selection ${clusterSaved.status()} saved cluster ${cluster.id} with pool ${poolId}`);
  await page.getByTestId("provider-assignment-provider-pi").click();
  assert.match(await page.getByTestId("provider-assignment-provider-openai-codex").innerText(), /2$/, "both the default and cluster pool cover ChatGPT via Pi");
  await page.getByTestId("provider-assignment-provider-claude").click();
  await page.getByTestId("provider-profiles-tab-pools").click();
  assert.match(await editedPool.innerText(), /Pool test cluster/);
  await page.getByTestId("provider-profiles-tab-assignments").click();
  await clusterException.getByTestId("pool-assignment-remove").click();
  await page.getByTestId("confirm-accept-button").click();
  await clusterException.waitFor({ state: "detached" });
  t.diagnostic("manager Remove: the manager's row offered Remove and the assignment was cleared");

  // A cluster this node only joined: its manager assigns the pool, so this node must not offer to assign or remove it.
  const joined = { id: "joined-cluster", name: "Joined cluster" };
  await page.route("**/api/provider-profiles/clusters", async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { clusters: [...body.clusters, { ...joined, managedHere: false }] } });
  });
  await page.route("**/api/provider-profiles/relay-rules", async (route) => {
    const body = await (await route.fetch()).json();
    // This node hosts the pool, which is what made Remove appear before: hosting is not managing.
    await route.fulfill({ json: { rules: [...body.rules, { clusterId: joined.id, groupName: joined.name, poolId, poolName: "Team pool edited", providers: ["claude"], ownedHere: true }] } });
  });
  const poolPuts: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/provider-profiles/pool-selection" && request.method() === "PUT") poolPuts.push(request.postData() ?? ""); });
  await page.getByTestId("settings-tab-account").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profiles-tab-assignments").click();
  const joinedRow = page.getByTestId("pool-assignment-row").filter({ hasText: joined.name });
  await joinedRow.waitFor();
  assert.equal(await joinedRow.getByTestId("pool-assignment-remove").count(), 0, "a node that hosts the pool but does not manage the cluster cannot remove its assignment");
  assert.match(await joinedRow.innerText(), /Managed by the cluster/);

  await page.getByTestId("pool-assignment-new").click();
  await page.getByTestId("pool-assignment-scope").selectOption("cluster");
  const poolClusters = await page.getByTestId("pool-assignment-cluster").locator("option").allInnerTexts();
  assert.deepEqual(poolClusters, ["Pool test cluster"], "pool assignment offers only clusters this node manages");
  await page.getByTestId("pool-assignment-cancel").click();

  // A provider exception can still name the joined cluster; it explains the refusal instead of sending the rejected PUT.
  await page.getByTestId("provider-exception-new").click();
  await page.getByTestId("provider-exception-scope").selectOption("cluster");
  await page.getByTestId("provider-exception-cluster").selectOption(joined.id);
  await choose(page, "provider-exception-choice-select", "Team pool edited", "Team pool edited");
  await page.getByTestId("provider-exception-add").click();
  await page.getByText("Only the cluster manager can assign this cluster's pool").waitFor();
  assert.deepEqual(poolPuts, [], "no pool-selection PUT is sent for a cluster this node does not manage");
  t.diagnostic(`non-manager: Remove hidden (hosted-not-managed row), pool form lists only [${poolClusters.join(", ")}], PUTs sent for the joined cluster: ${poolPuts.length}`);
  await page.getByTestId("provider-exception-cancel").click();
  await page.unroute("**/api/provider-profiles/clusters");
  await page.unroute("**/api/provider-profiles/relay-rules");
  await page.getByTestId("settings-tab-account").click();
  await page.getByTestId("settings-tab-connections").click();

  await page.getByTestId("provider-profiles-tab-assignments").click();
  await page.getByTestId("pool-assignment-row").filter({ hasText: "My default" }).getByTestId("pool-assignment-remove").click();
  await page.getByTestId("confirm-accept-button").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="provider-assignment-default-select"]')?.textContent?.trim() === "Automatic: Claude work");

  // The provider's own picker offers pools beside profiles; a pool picked there is saved without a provider.
  const poolChoice = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/provider-profiles/pool-selection" && response.request().method() === "PUT");
  await choose(page, "provider-assignment-default-select", "Team pool edited", "Team pool edited");
  await page.getByTestId("confirm-accept-button").click();
  assert.equal((await poolChoice).status(), 200);
  await page.getByTestId("pool-assignment-row").filter({ hasText: "My default" }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="provider-assignment-default-select"]')?.textContent?.trim() === "Team pool edited");
  await choose(page, "provider-assignment-default-select", "Automatic", "Automatic: Claude work");
  await page.getByTestId("confirm-accept-button").click();
  await page.getByTestId("pool-assignment-row").filter({ hasText: "My default" }).waitFor({ state: "detached" });
  assert.equal(await page.getByTestId("provider-assignment-cluster-note").count(), 0, "no cluster-wide pool, so no note");
  const savedSelections = await (await page.request.get(`${node.url}/api/provider-profiles`)).json();
  assert.equal(savedSelections.selections.some((selection: { poolId?: string }) => selection.poolId === poolId), false);
  const savedClusters = await (await page.request.get(`${node.url}/api/clusters`)).json();
  assert.equal(savedClusters.clusters.some((item: { subscriptionPool?: { poolId: string } }) => item.subscriptionPool?.poolId === poolId), false);
  await choose(page, "provider-assignment-default-select", "Team pool edited", "Team pool edited");
  await page.getByTestId("confirm-accept-button").click();
  const defaultPool = page.getByTestId("pool-assignment-row").filter({ hasText: "My default" });
  await defaultPool.waitFor();
  await page.getByTestId("provider-profiles-tab-pools").click();
  await editedPool.getByTestId("subscription-pool-delete").click();
  await page.getByTestId("confirm-accept-button").click();
  await editedPool.waitFor({ state: "detached" });
  await page.getByTestId("provider-profiles-tab-assignments").click();
  assert.equal(await defaultPool.count(), 0, "deleting the pool clears its assignment immediately");
});
