import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

interface ProjectView { id: string; name: string; locallyOwned?: boolean; clusterIds?: string[] }

async function waitFor<T>(read: () => Promise<T | undefined>, message: string): Promise<T> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new assert.AssertionError({ message });
}

test("owner makes a cluster member the owner of a shared project and keeps its copy", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const other = await seedDevEnvironment(path.join(environment.home, "taker"), 1);
  const taker = other.nodes[0];
  const server = await startDevNode(other, taker);
  t.after(() => stopDevNode(server));
  const session = await signIn(environment, node), takerSession = await signIn(other, taker);
  const created = await api<{ snapshot: { body: { clusterId: string } } }>(node, session, "POST", "/clusters", { name: "Handover team" });
  assert.equal(created.status, 201);
  const clusterId = created.body.snapshot.body.clusterId;
  const invitation = await api<{ link: string }>(node, session, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
  assert.equal((await api(taker, takerSession, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() })).status, 201);
  const made = await api<{ project: { id: string } }>(node, session, "POST", "/projects", { name: "Handover project", type: "personal", synced: false });
  assert.equal(made.status, 201);
  const projectId = made.body.project.id;
  assert.equal((await api(node, session, "PUT", `/sharing/project/${projectId}`, { expectedGeneration: 1, shares: [{ clusterId, projectId: null }] })).status, 200);
  const project = (on: typeof node, signedIn: typeof session) => async () =>
    (await api<{ projects: ProjectView[] }>(on, signedIn, "GET", "/projects?syncStatus=false")).body.projects.find((item) => item.id === projectId);
  await waitFor(async () => (await project(taker, takerSession)())?.locallyOwned === false || undefined, "the taker receives the project");

  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-cluster").click();
  await page.getByTestId("cluster-item").filter({ hasText: "Handover team" }).click();

  const button = page.getByTestId(`cluster-project-owner-${taker.nodeId}`);
  assert.equal(await page.getByTestId(`cluster-project-owner-${node.nodeId}`).count(), 0, "no button on this machine's own row");
  await button.click();
  assert.deepEqual(await page.getByTestId("choice-option").allInnerTexts(), ["Handover project"]);
  await page.getByTestId("choice-accept-button").click();
  assert.match(await page.getByTestId("confirm-dialog").innerText(), /keeps its copy/);
  await page.getByTestId("confirm-cancel-button").click();
  assert.equal((await project(node, session)())?.locallyOwned, true, "cancelling changes nothing");

  await button.click();
  await page.getByTestId("choice-accept-button").click();
  const requested = page.waitForResponse((response) => response.url().endsWith(`/projects/${projectId}/owner-transfer`) && response.request().method() === "POST");
  await page.getByTestId("confirm-accept-button").click();
  assert.equal((await requested).status(), 200);

  const taken = await waitFor(async () => {
    const view = await project(taker, takerSession)();
    return view?.locallyOwned === true && view.clusterIds?.includes(clusterId) ? view : undefined;
  }, "the taker owns the project and still shares it with the cluster");
  assert.equal(taken.name, "Handover project");
  const kept = await waitFor(async () => {
    const view = await project(node, session)();
    return view?.locallyOwned === false ? view : undefined;
  }, "the old owner keeps the project as a received copy");
  assert.equal(kept.name, "Handover project");
  // Only the new owner may change sharing now.
  assert.equal((await api(node, session, "PUT", `/sharing/project/${projectId}`, { expectedGeneration: 3, shares: [] })).status, 403);
  await waitFor(async () => (await page.getByTestId(`cluster-project-owner-${taker.nodeId}`).count()) === 0 || undefined, "the button goes once nothing is left to give");
});
