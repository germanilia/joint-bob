import assert from "node:assert/strict";
import test from "node:test";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("the Cluster page says what this machine shares with each cluster and what others may do here", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const session = await signIn(environment, node);
  const ids: string[] = [];
  for (const name of ["Research", "Operations"]) {
    const made = await api<{ snapshot: { body: { clusterId: string } } }>(node, session, "POST", "/clusters", { name });
    assert.equal(made.status, 201);
    ids.push(made.body.snapshot.body.clusterId);
  }
  const [research, operations] = ids;
  for (const [name, clusterId] of [["Research notes", research], ["Private notes", null]] as const) {
    const made = await api<{ project: { id: string } }>(node, session, "POST", "/projects", { name, type: "personal", synced: false });
    if (!clusterId) continue;
    const policy = await api<{ generation: number }>(node, session, "GET", `/sharing/project/${made.body.project.id}`);
    const shared = await api(node, session, "PUT", `/sharing/project/${made.body.project.id}`, { expectedGeneration: policy.body.generation, shares: [{ clusterId, projectId: null }] });
    assert.equal(shared.status, 200);
  }

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-cluster").click();
  await page.getByTestId("cluster-map-local").click();

  // One row per shared item, one column per cluster; what is not shared is not listed.
  await page.getByTestId("cluster-machine-tab-shares").click();
  const rows = page.getByTestId("cluster-shares-row");
  const row = rows.filter({ hasText: "Research notes" });
  await row.waitFor();
  assert.equal(await rows.filter({ hasText: "Private notes" }).count(), 0, "a private project is not in the list");
  assert.equal(await row.getByLabel("Shared with Research", { exact: true }).count(), 1);
  assert.equal(await row.getByLabel("Not shared with Operations", { exact: true }).count(), 1);

  // The permissions are read from Settings > This machine, and the button goes there to change them.
  await page.getByTestId("cluster-machine-tab-permissions").click();
  const permissions = page.getByTestId("cluster-machine-permissions");
  await permissions.getByText("Blocked machines").waitFor();
  assert.match(await permissions.innerText(), /Other people start conversations here\s+(Allowed|Not allowed)/);
  assert.match(await permissions.innerText(), /Blocked machines\s+None/);
  await page.getByTestId("cluster-permissions-change").click();
  await page.locator("#terminalPolicyMode").waitFor();

  // A cluster's name opens that cluster where its sharing is changed.
  await page.getByTestId("settings-tab-cluster").click();
  await page.getByTestId("cluster-machine-tab-shares").click();
  await page.getByTestId(`cluster-shares-open-${operations}`).click();
  assert.equal(await page.getByTestId("cluster-tab-sharing").getAttribute("aria-selected"), "true");
});
