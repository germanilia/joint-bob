import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { offeredTo } from "../src/dashboards/sharing.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type SignedIn } from "./dev-nodes.js";

const base = { saved: true, origin: "own" as const, receiverIsTwin: false, shareWithProject: false, selection: { nodeIds: [], clusterIds: [] }, receiverNodeId: "r", receiverClusterIds: ["c1"], projectShared: true };

test("a dashboard is offered to twins by default and to chosen nodes and clusters", () => {
  assert.equal(offeredTo(base), false, "nothing is shared unless chosen");
  assert.equal(offeredTo({ ...base, shareWithProject: true }), true, "project sharing includes current and future nodes with project access");
  assert.equal(offeredTo({ ...base, shareWithProject: true, projectShared: false }), false, "project-wide sharing never grants project access");
  assert.equal(offeredTo({ ...base, receiverIsTwin: true }), true, "twins receive dashboards by default regardless of creator account");
  assert.equal(offeredTo({ ...base, selection: { nodeIds: ["r"], clusterIds: [] } }), true);
  assert.equal(offeredTo({ ...base, selection: { nodeIds: [], clusterIds: ["c1"] } }), true);
  assert.equal(offeredTo({ ...base, selection: { nodeIds: [], clusterIds: ["c2"] } }), false);
  assert.equal(offeredTo({ ...base, receiverIsTwin: true, projectShared: false }), false, "never where its project is not shared");
  assert.equal(offeredTo({ ...base, receiverIsTwin: true, saved: false }), false, "a dashboard being created is not offered");
  assert.equal(offeredTo({ ...base, receiverIsTwin: true, origin: "received" }), false, "received dashboards are never passed on");
});

async function fakeAgent(root: string): Promise<string> {
  const module = path.join(root, "dashboard-agent.mjs");
  await writeFile(module, `import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
export default async (input) => {
  const draft = /Draft folder \\(edit here\\): (.+)/.exec(input.prompt)[1].trim();
  await mkdir(draft, { recursive: true });
  const version = /## The person's request\\s+Make version (\\d+)/.exec(input.prompt)[1];
  const command = "node -e \\"console.log(JSON.stringify({generatedAt:'2026-10-24T09:00:00Z',version:" + version + "}))\\"";
  const requiresCredentials = input.prompt.includes("credential-required");
  await writeFile(path.join(draft, "manifest.json"), JSON.stringify({ title: "Bugs v" + version, requiresCredentials, refresh: { method: "script", command } }));
  await writeFile(path.join(draft, "index.html"), "<p>v" + version + "</p>");
  return "done";
};
`);
  return module;
}

type View = Record<string, any>;
type Node = Parameters<typeof api>[0];

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function build(node: Node, auth: SignedIn, id: string, projectId: string, version: number, note = ""): Promise<void> {
  assert.equal((await api(node, auth, "POST", `/dashboards/${id}/messages`, { text: `Make version ${version} ${note}`, projectId })).status, 202);
  await waitFor(() => api<View>(node, auth, "GET", `/dashboards/${id}?projectId=${projectId}`), (view) => !view.body.dashboard.running, "the creator turn");
  const saved = await api<View>(node, auth, "POST", `/dashboards/${id}/draft/save`, { projectId });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
}

function listing(node: Node, auth: SignedIn, projectId: string) {
  return api<View>(node, auth, "GET", `/dashboards?kind=project&id=${projectId}&projectId=${projectId}`);
}

test("a twin receives a dashboard inactive, runs it only after approval, and follows the owner's changes", { timeout: 240_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-dashboards-twins-"));
  const agent = await fakeAgent(root);
  const servers: Array<Awaited<ReturnType<typeof startDevNode>>> = [];
  try {
    const environment = await seedDevEnvironment(root, 2, { appCredentials: false });
    const [a, b] = environment.nodes;
    servers.push(await startDevNode(environment, a, { JOINT_BOB_DASHBOARD_AGENT: agent }), await startDevNode(environment, b, { JOINT_BOB_DASHBOARD_AGENT: agent }));
    await pairTwinNodes(environment);
    const [authA, authB] = await Promise.all([signIn(environment, a), signIn(environment, b)]);
    const projectId = a.projects[0].id;

    const created = await api<View>(a, authA, "POST", "/dashboards", { entity: { kind: "project", id: projectId }, projectId });
    const id = created.body.dashboard.id as string;
    await build(a, authA, id, projectId, 1);
    assert.equal((await api(a, authA, "POST", `/dashboards/${id}/refresh`, { target: "live", projectId })).status, 202);
    await waitFor(() => api<View>(a, authA, "GET", `/dashboards/${id}?projectId=${projectId}`), (view) => view.body.dashboard.lastRefresh?.ok && !view.body.dashboard.running, "the owner's refresh");

    const received = await waitFor(() => listing(b, authB, projectId), (view) => view.body.dashboards?.some((d: View) => d.id === id), "the twin to receive the dashboard");
    const copy = received.body.dashboards.find((d: View) => d.id === id);
    assert.equal(copy.origin, "received");
    assert.equal(copy.approved, false);
    assert.equal(copy.active, false);
    assert.equal(copy.title, "Bugs v1");
    assert.equal(copy.publishedAt, "2026-10-24T09:00:00Z", "a credential-free dashboard publishes the owner's result to its twin");
    assert.equal(received.body.displayedId, id, "a twin with no dashboard of its own shows the received one, waiting for approval");

    const refused = await api(b, authB, "POST", `/dashboards/${id}/refresh`, { target: "live", projectId });
    assert.equal(refused.status, 403, "it never runs before approval");
    const edit = await api(b, authB, "POST", `/dashboards/${id}/messages`, { text: "change it", projectId });
    assert.equal(edit.status, 403, "a read-only received dashboard cannot be edited in place");

    const definition = await api<View>(b, authB, "GET", `/dashboards/${id}/definition?projectId=${projectId}`);
    assert.match(definition.body.files.find((file: View) => file.path === "manifest.json").text, /version:1/);
    const approved = await api<View>(b, authB, "POST", `/dashboards/${id}/approve`, { digest: definition.body.digest, projectId });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.dashboard.active, true, "approval activates it on a twin that has no dashboard of its own");
    const grant = await api(a, authA, "PUT", `/dashboards/${id}/sharing`, { nodeIds: [b.nodeId], clusterIds: [], editNodeIds: [b.nodeId], editClusterIds: [], projectId });
    assert.equal(grant.status, 200, JSON.stringify(grant.body));
    await waitFor(() => listing(b, authB, projectId), (view) => view.body.dashboards.find((d: View) => d.id === id)?.canEdit === true, "the twin's edit grant");
    await build(b, authB, id, projectId, 2);
    const editorSaved = await api<View>(a, authA, "GET", `/dashboards/${id}?projectId=${projectId}`);
    assert.equal(editorSaved.body.dashboard.title, "Bugs v2", "an authorized twin's saved edit returns to the owner");
    const editedDefinition = await api<View>(b, authB, "GET", `/dashboards/${id}/definition?projectId=${projectId}`);
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/approve`, { digest: editedDefinition.body.digest, projectId })).status, 200);

    const publishedFrame = await (await fetch(`${b.url}/api/dashboards/${id}/frame?projectId=${projectId}`, { headers: { cookie: authB.cookie } })).text();
    assert.equal(publishedFrame.includes('"version":1'), true, "the approved twin dashboard displays the owner's last published result");
    // Simulate a machine that missed the owner's change notice. Its own script would produce version 2.
    const local = path.join(b.dataDir, "dashboards", id);
    const shared = path.join(local, "shared-payload.json");
    await writeFile(shared, JSON.stringify({ generatedAt: "2026-10-23T09:00:00Z", version: 0 }));
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/refresh`, { target: "live", projectId })).status, 202);
    const ran = await waitFor(() => api<View>(b, authB, "GET", `/dashboards/${id}?projectId=${projectId}`), (view) => view.body.dashboard.lastRefresh !== null && !view.body.dashboard.running, "the twin's refresh");
    assert.equal(ran.body.dashboard.lastRefresh.ok, true, JSON.stringify(ran.body.dashboard.lastRefresh));
    assert.equal(existsSync(path.join(local, "payload.json")), false, "a shared result must never run the script on the recipient");
    assert.equal(JSON.parse(await readFile(shared, "utf8")).version, 1, "refresh fetches the actual published data");
    assert.equal(ran.body.dashboard.publishedAt, "2026-10-24T09:00:00Z");
    assert.equal(ran.body.dashboard.refreshFromOwner, true);

    const ready = path.join(root, "feed-ready");
    const scheduled = await api<View>(a, authA, "POST", "/automations", {
      name: "Build feed", trigger: "schedule", executionMode: "command", context: `test -f "${ready}"`, runInWorktree: false,
      target: { kind: "project", projectId }, schedule: { frequency: "daily", hour: 9, minute: 15, weekday: 1, timezone: "UTC" },
    });
    assert.equal(scheduled.status, 201);
    const sourceId = scheduled.body.automation.id;
    const bindings = path.join(a.dataDir, "dashboard-publishers");
    await mkdir(bindings);
    await writeFile(path.join(bindings, sourceId + ".json"), JSON.stringify({ id, digest: editedDefinition.body.digest }));
    assert.equal((await api(a, authA, "POST", `/automations/${sourceId}/run`, {})).status, 200);
    const history = () => api<View>(a, authA, "GET", `/automations/${sourceId}/history`);
    await waitFor(history, (view) => view.body.runs[0]?.status === "failed", "a failed command");
    const ownerPayload = path.join(a.dataDir, "dashboards", id, "payload.json");
    assert.equal(JSON.parse(await readFile(ownerPayload, "utf8")).version, 1, "a failed command cannot publish");
    await writeFile(ready, "");
    assert.equal((await api(a, authA, "POST", `/automations/${sourceId}/run`, {})).status, 200);
    const receivedVersion = async () => JSON.parse(await readFile(shared, "utf8")).version;
    await waitFor(receivedVersion, version => version === 2, "a successful scheduled command to publish the newer version to its twin");

    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/messages`, { text: "Make version 4", projectId })).status, 202);
    await waitFor(() => api<View>(b, authB, "GET", `/dashboards/${id}?projectId=${projectId}`), (view) => !view.body.dashboard.running, "the stale editor draft");
    await build(a, authA, id, projectId, 3);
    const changed = await waitFor(() => listing(b, authB, projectId), (view) => view.body.dashboards.find((d: View) => d.id === id)?.title === "Bugs v3", "the owner's change");
    const updated = changed.body.dashboards.find((d: View) => d.id === id);
    assert.equal((await api(a, authA, "POST", `/automations/${sourceId}/run`, {})).status, 200);
    await waitFor(history, (view) => view.body.runs.length === 3 && view.body.runs[0].status === "succeeded", "the next scheduled command");
    const owner = await api<View>(a, authA, "GET", `/dashboards/${id}?projectId=${projectId}`);
    assert.equal(owner.body.dashboard.running, null);
    assert.equal(JSON.parse(await readFile(ownerPayload, "utf8")).version, 2,
      "a changed definition cannot inherit the previous version's automatic refresh permission");
    assert.equal(updated.approved, false, "new code needs a new approval");
    assert.equal(updated.active, false);
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/refresh`, { target: "live", projectId })).status, 403);
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/approve`, { digest: definition.body.digest, projectId })).status, 409, "the old approval does not cover the new code");
    const unapprovedFrame = await (await fetch(`${b.url}/api/dashboards/${id}/frame?projectId=${projectId}`, { headers: { cookie: authB.cookie } })).text();
    assert.match(unapprovedFrame, /<p>v3<\/p>/, "the new layout can be previewed");
    assert.match(unapprovedFrame, /id="payload">\{\}<\/script>/, "unapproved code never sees this node's data");
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/copy`, { projectId })).status, 409, "a copy cannot skip approval");
    const staleSave = await api(b, authB, "POST", `/dashboards/${id}/draft/save`, { projectId });
    assert.equal(staleSave.status, 409, "an edit based on an older owner digest is rejected");
    const retained = await api<View>(b, authB, "GET", `/dashboards/${id}?projectId=${projectId}`);
    assert.equal(retained.body.dashboard.hasDraft, true, "the rejected draft stays available for reconciliation");
    const revoke = await api(a, authA, "PUT", `/dashboards/${id}/sharing`, { nodeIds: [b.nodeId], clusterIds: [], editNodeIds: [], editClusterIds: [], projectId });
    assert.equal(revoke.status, 200);
    await waitFor(() => listing(b, authB, projectId), (view) => view.body.dashboards.find((d: View) => d.id === id)?.canEdit === false, "the revoked edit grant");
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/messages`, { text: "Make version 5", projectId })).status, 403, "revoking edit access blocks the next turn");
    const second = await api<View>(b, authB, "GET", `/dashboards/${id}/definition?projectId=${projectId}`);
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/approve`, { digest: second.body.digest, projectId })).status, 200);

    const copied = await api<View>(b, authB, "POST", `/dashboards/${id}/copy`, { projectId });
    assert.equal(copied.status, 200, JSON.stringify(copied.body));
    assert.equal(copied.body.dashboard.origin, "own");
    assert.notEqual(copied.body.dashboard.id, id);

    const privateCreated = await api<View>(a, authA, "POST", "/dashboards", { entity: { kind: "project", id: projectId }, projectId });
    const privateId = privateCreated.body.dashboard.id as string;
    await build(a, authA, privateId, projectId, 6, "credential-required");
    await api(a, authA, "POST", `/dashboards/${privateId}/refresh`, { target: "live", projectId });
    await waitFor(() => api<View>(a, authA, "GET", `/dashboards/${privateId}?projectId=${projectId}`), (view) => view.body.dashboard.lastRefresh?.ok && !view.body.dashboard.running, "the private owner's refresh");
    const privateReceived = await waitFor(() => listing(b, authB, projectId), (view) => view.body.dashboards.some((d: View) => d.id === privateId), "the twin to receive the credential-required definition");
    assert.equal(privateReceived.body.dashboards.find((d: View) => d.id === privateId).publishedAt, null, "credential-required results stay on the owner even for twins");
    const privateDefinition = await api<View>(b, authB, "GET", `/dashboards/${privateId}/definition?projectId=${projectId}`);
    assert.equal((await api(b, authB, "POST", `/dashboards/${privateId}/approve`, { digest: privateDefinition.body.digest, projectId })).status, 200);
    const privateFrame = await (await fetch(`${b.url}/api/dashboards/${privateId}/frame?projectId=${projectId}`, { headers: { cookie: authB.cookie } })).text();
    assert.equal(privateFrame.includes('"version":6'), false, "approving the definition does not reveal the owner's results");
    assert.equal((await api(b, authB, "POST", `/dashboards/${privateId}/refresh`, { target: "live", projectId })).status, 202);
    const localRun = await waitFor(() => api<View>(b, authB, "GET", `/dashboards/${privateId}?projectId=${projectId}`), (view) => view.body.dashboard.lastRefresh?.ok && !view.body.dashboard.running, "the receiver's private refresh");
    assert.equal(localRun.body.dashboard.refreshFromOwner, false);
    assert.equal(JSON.parse(await readFile(path.join(b.dataDir, "dashboards", privateId, "payload.json"), "utf8")).version, 6);

    // The other dashboard has a broken storage path. A targeted refresh must leave it alone.
    const other = path.join(b.dataDir, "dashboards", privateId, "shared-payload.json");
    await mkdir(other);
    assert.equal((await api(b, authB, "POST", `/dashboards/${id}/refresh`, { target: "live", projectId })).status, 202);
    const single = await waitFor(() => api<View>(b, authB, "GET", `/dashboards/${id}?projectId=${projectId}`),
      (view) => view.body.dashboard.lastRefresh?.at !== ran.body.dashboard.lastRefresh.at && !view.body.dashboard.running, "refresh of just one dashboard");
    await rmdir(other);
    assert.equal(single.body.dashboard.lastRefresh.ok, true, single.body.dashboard.lastRefresh.error);

    assert.equal((await api(a, authA, "DELETE", `/dashboards/${id}?projectId=${projectId}`)).status, 200);
    const gone = await waitFor(() => listing(b, authB, projectId), (view) => !view.body.dashboards.some((d: View) => d.id === id), "the owner's deletion");
    assert.ok(gone.body.dashboards.some((d: View) => d.id === copied.body.dashboard.id), "the local copy stays");

    // Make the other node the owner and disconnect it after a successful publication.
    const copyId = copied.body.dashboard.id;
    assert.equal((await api(b, authB, "POST", `/dashboards/${copyId}/refresh`, { target: "live", projectId })).status, 202);
    await waitFor(() => listing(a, authA, projectId), (view) => view.body.dashboards.some((d: View) => d.id === copyId && d.publishedAt), "the copy's publication");
    const copyDefinition = await api<View>(a, authA, "GET", `/dashboards/${copyId}/definition?projectId=${projectId}`);
    assert.equal((await api(a, authA, "POST", `/dashboards/${copyId}/approve`, { digest: copyDefinition.body.digest, projectId })).status, 200);
    await stopDevNode(servers.pop()!);
    assert.equal((await api(a, authA, "POST", `/dashboards/${copyId}/refresh`, { target: "live", projectId })).status, 202);
    const offline = await waitFor(() => api<View>(a, authA, "GET", `/dashboards/${copyId}?projectId=${projectId}`),
      (view) => view.body.dashboard.lastRefresh && !view.body.dashboard.running, "the unavailable owner's refresh");
    assert.equal(offline.body.dashboard.lastRefresh.ok, false);
    assert.match(offline.body.dashboard.lastRefresh.error, /Could not fetch results from the dashboard owner/);
    const directory = path.join(a.dataDir, "dashboards", copyId);
    assert.equal(existsSync(path.join(directory, "payload.json")), false);
    assert.equal(JSON.parse(await readFile(path.join(directory, "shared-payload.json"), "utf8")).version, 3, "the last good result remains visible");
  } finally {
    for (const server of servers) await stopDevNode(server);
  }
});
