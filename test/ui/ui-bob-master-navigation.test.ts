import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { masterSettingsSchema, resolveMasterRequest } from "../../src/bob-master/core.js";

test("Bob Master routes an authenticated workspace, settings, live questions and ambiguous names safely", { timeout: 150_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const settings = masterSettingsSchema.parse({});
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  async function go(command: string) {
    const step = (await resolveMasterRequest(command, settings)).steps?.[0];
    assert.ok(step?.kind === "bob" && step.target === "navigate", command);
    await page.goto("about:blank");
    await page.goto(node.url + "#bob-master=" + encodeURIComponent(step.value));
    assert.equal(new URL(page.url()).hash, "", "the request is removed even before sign-in");
  }
  await go("Open Joint Bob voice settings");
  await page.locator("#loginDialog[open]").waitFor();
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  await page.locator('#settingsDialog[open] #settingsTab-voice[aria-selected="true"]').waitFor();
  await go("Where do I change my default model in Joint Bob?");
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#settingsSearchInput")?.value === "default model");
  await go("Open Joint Bob inbox");
  await page.locator("body.ws-column-inbox #workspaceGroups").waitFor();
  await go("Show Joint Bob automations");
  await page.locator('#controlTabs [data-view="automations"][aria-selected="true"]').waitFor({state: "attached"});
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, "POST", "/clusters", { name: "Fixture cluster" });
  const created = await api<any>(node, auth, "POST", "/assistant-teams", { clusterId: cluster.body.snapshot.body.clusterId, name: "Atlas" });
  assert.ok(created.body.team.id);
  await go("Show me what the Atlas team learned in Joint Bob");
  await page.locator('[data-testid="team-tab-memory"][aria-selected="true"]').waitFor();
  assert.equal(await page.locator("body").getAttribute("data-team-name"), "Atlas");
  await go("Open project Internal Assistant in Joint Bob");
  await page.waitForFunction(async () => {
    const { state } = await import("/app/state.js");
    return state.projects.find((p: { id: string }) => p.id === state.activeProjectId)?.name === "Internal Assistant";
  });
  await go("Find conversation Thread-Based Agent Builder in Joint Bob");
  await page.waitForFunction(async () => (await import("/app/state.js")).state.activeSessionId === "thread-based-agent-builder");
  const options = page.getByTestId("choice-option");
  const recent = page.waitForRequest(request => request.url().includes("/api/search?"), {timeout: 5000});
  await go("Open the project I worked on yesterday in Joint Bob");
  const params = new URL((await recent).url()).searchParams;
  const yesterday = new Date();
  yesterday.setHours(0, 0, 0, 0);
  assert.equal(Number(params.get("activeUntil")), yesterday.getTime());
  yesterday.setDate(yesterday.getDate() - 1);
  assert.equal(Number(params.get("activeFrom")), yesterday.getTime());
  await page.route("**/api/search?*", route => route.fulfill({ json: { results: ["One", "Two"].map(projectName => ({
    kind: "conversation", projectId: projectName, projectName, title: "A+B & 研究", subtitle: projectName,
  })) } }));
  await go("Open conversation A+B & 研究 in Joint Bob");
  await options.nth(1).waitFor();
  assert.equal(await options.count(), 2);
  assert.match(await options.first().innerText(), /One/);
  await page.locator("#choiceCancelButton").click();
  await page.route("**/api/control-center/board", route => route.fulfill({ json: { projects: [], cards: [
    { column: "running", projectName: "Atlas", title: "Import" }, { column: "needs-you", projectName: "Maps", title: "Review names" },
  ] } }));
  await go("Show my conversations waiting for review in Joint Bob");
  await page.getByText("No matching conversations on the board.", { exact: true }).waitFor();
  await go("What's running and what needs me?");
  await options.nth(1).waitFor();
  assert.match(await page.locator("#choiceList").innerText(), /Review names/);
  await page.route("**/api/control-center/automations", route => route.fulfill({ json: { projects: [], errors: [], rows: [
    { name: "Recovered", kind: "schedule", last: { state: "ok", at: new Date().toISOString() }, recentIssues: [{ status: "failed", at: new Date().toISOString() }] },
    { name: "Delivery", kind: "webhook", last: { state: "failed", at: new Date().toISOString() } },
    { name: "Nightly", kind: "schedule", last: { state: "failed", at: new Date().toISOString() } },
    { name: "Old job", last: { state: "failed", at: "2000-01-01T00:00:00Z" } },
  ] } }));
  await go("Which scheduled tasks failed today in Joint Bob?");
  await options.first().waitFor();
  assert.equal(await options.count(), 2);
  assert.match(await page.locator("#choiceList").innerText(), /Nightly/);
  assert.match(await page.locator("#choiceList").innerText(), /Recovered/);
  await go("Show the Joint Bob map");
  await page.locator("#choiceDialog[open]").waitFor();
  assert.ok(await options.count() >= 32);
  assert.match(await page.locator("#choiceList").innerText(), /Users settings/);
  assert.match(await page.locator("#choiceList").innerText(), /Team Memory/);
  await page.locator("#choiceCancelButton").click();
  await page.evaluate(async () => {
    const { state } = await import("/app/state.js");
    state.role = "member";
    const { openMasterDestination } = await import("/app/bob-master-navigation.js");
    void openMasterDestination("map");
  });
  await page.locator("#choiceDialog[open]").waitFor();
  assert.doesNotMatch(await page.locator("#choiceList").innerText(), /Users settings/);
  await page.goto("about:blank");
  await page.goto(node.url + "#bob-master=Voice%20settings&bob-master=Users%20settings");
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  assert.equal(await page.locator("#settingsDialog[open]").count(), 0);
  assert.deepEqual(errors, []);
});

test("a transcribed destination reaches the already open signed-in window through the real CLI", { timeout: 200_000, skip: process.platform !== "darwin" }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const { navigateWindow } = await import("../../src/bob-master/window.js");
  const command = "I want you to show me the project Internal Assistant in joint Bob";
  const bridge = (input: object) => JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts"], {
    encoding: "utf8", input: JSON.stringify(input), timeout: 12_000,
    env: { ...process.env, HOME: environment.home, JOINT_BOB_DATA_DIR: node.dataDir },
  }));
  const plan = bridge({ op: "plan", text: command });
  const step = plan.steps![0];
  assert.equal(step.kind, "bob");
  await page.goto(node.url + "?action=bob-master-login");
  await page.locator("#loginDialog[open] #masterSignInGuide").waitFor();
  assert.match(await page.locator("#masterSignInGuide").innerText(), /resume/i);
  assert.equal(await navigateWindow(node.dataDir, step), "unavailable");
  const connected = page.waitForEvent("websocket", ws => ws.url().includes("mode=bob-master"))
    .then(ws => ws.waitForEvent("framereceived", { predicate: frame => frame.payload === "ready" }));
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  await connected;
  await page.waitForFunction("window.document.body.classList.contains('booting') === false");
  await page.evaluate(() => { document.body.dataset.originalWindow = "yes"; });
  await assert.rejects(navigateWindow(node.dataDir, { kind: "open", target: "Some App" }), /not confirmed/);
  assert.deepEqual(bridge({ op: "navigate", steps: [step] }), { reply: "accepted:opened" });
  const active = (name: string) => page.waitForFunction(async expected => {
    const { state } = await import("/app/state.js");
    return state.projects.find((p: { id: string }) => p.id === state.activeProjectId)?.name === expected;
  }, name);
  await active("Internal Assistant");
  assert.equal(await page.locator("body").getAttribute("data-original-window"), "yes");
  assert.equal(page.context().pages().length, 1);
  // Speech spells a name by its sound and may give only its start. The desktop app hears how the lookup ended, never a name.
  const open = (value: string) => navigateWindow(node.dataDir, { kind: "bob", target: "navigate", value });
  assert.equal(await open("project Infrah Skripts"), "accepted:opened");
  await active("Infra Scripts");
  assert.equal(await open("project internal assistent"), "accepted:opened");
  await active("Internal Assistant");
  assert.equal(await open("project infra"), "accepted:opened");
  await active("Infra Scripts");
  assert.equal(await open("project Stamp"), "accepted:none");
  assert.match(await page.locator("#choiceMessage").innerText(), /No project is called “Stamp”/);
  assert.equal(await page.getByTestId("choice-option").count(), 3);
  await page.locator("#choiceCancelButton").click();
  assert.equal(await open("project in"), "accepted:choices");
  assert.equal(await page.getByTestId("choice-option").count(), 2);
  await page.locator("#choiceCancelButton").click();
  assert.equal(await navigateWindow(node.dataDir, { kind: "bob", target: "bob-master-settings" }), "accepted");
  await page.locator('#settingsDialog[open] #settingsTab-bob-master[aria-selected="true"]').waitFor();
  const installed = await page.context().newPage();
  await installed.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  // A second window on a busy machine takes longer to load than the default wait.
  const appReady = installed.waitForEvent("websocket", { predicate: ws => ws.url().includes("standalone=1"), timeout: 60_000 })
    .then(ws => ws.waitForEvent("framereceived", { predicate: frame => frame.payload === "ready" }));
  await installed.goto(node.url);
  await appReady;
  await page.bringToFront();
  assert.equal(await navigateWindow(node.dataDir, { kind: "bob", target: "navigate", value: "Voice settings" }), "standalone");
  await installed.locator('#settingsDialog[open] #settingsTab-voice[aria-selected="true"]').waitFor();
  assert.equal(await page.locator("#settingsTab-bob-master").getAttribute("aria-selected"), "true");
  await installed.close();
  await page.goto("about:blank");
  assert.equal(await navigateWindow(node.dataDir, step), "unavailable");
});
