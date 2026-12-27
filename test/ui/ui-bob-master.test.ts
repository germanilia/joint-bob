import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { waitInPage } from "./wait-in-page.js";

test("Bob Master settings save and reopen with a runnable workflow", { timeout: 90_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  let opened = false;
  const connection = "8fab2586-3ad7-4b30-832c-26158ef67cb7";
  const pool = "ed8083bd-9546-4570-9e40-2ff1f1282598";
  const secret = "3fc256ea-3794-4ba7-9d7d-3790cb7a0ed8";
  const model = { harnessId: "pi", provider: "ollama", id: "qwen", label: "Qwen", thinkingLevels: ["low", "high"] };
  await page.route("**/api/bob-master/sources", async route => route.fulfill({ json: { ...await (await route.fetch()).json(), sources: [
    { type: "connection", id: connection, label: "My connection" },
    { type: "pool", id: pool, label: "My pool" },
  ], jevAccounts: [{ id: secret, label: "Saved Jev account" }] } }));
  await page.route("**/api/bob-master/models?*", async route => {
    const id = new URL(route.request().url()).searchParams.get("id");
    assert.ok(id === connection || id === pool);
    await route.fulfill({ json: { models: [model] } });
  });
  await page.route("**/api/bob-master/settings", async route => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    const response = await route.fetch({ headers: { ...route.request().headers(), "if-none-match": "" } });
    await route.fulfill({ json: { ...await response.json(), bundled: true, available: true, shortcut: { release: opened ? "2.378.30" : undefined, show: "ctrl+option+b", failed: ["ctrl+option+b"] } } });
  });
  let learned = [
    { place: "boats.example", name: "boats.example", notes: [{ id: "b", text: "Return does nothing in the search field: press Look." }], flows: [], rooms: [] },
    { place: "com.example.paint-shed", name: "Paint Shed", notes: [{ id: "a", text: "The theme is in Settings under Look." }], flows: [{ id: "flow-1", text: "Name a page with <name>" }], rooms: [{ id: "c", text: "Format → Text: Columns, Bold" }, { id: "d", text: "Format: Style, Text" }] },
  ];
  await page.route("**/api/bob-master/learned*", async route => {
    const { searchParams } = new URL(route.request().url()), place = searchParams.get("place"), item = searchParams.get("item");
    if (route.request().method() === "DELETE") {
      learned = learned.map(entry => entry.place !== place ? entry : { ...entry, notes: entry.notes.filter(({ id }) => item && id !== item), flows: entry.flows.filter(({ id }) => item && id !== item), rooms: entry.rooms.filter(({ id }) => item && id !== item) })
        .filter(({ notes, flows, rooms }) => notes.length + flows.length + rooms.length);
    }
    await route.fulfill({ json: { places: learned } });
  });
  await page.route("**/api/bob-master/apps", route => route.fulfill({ json: { apps: ["Paint Shed", "Reel Shed"] } }));
  await page.route("**/api/bob-master/learn", async route => {
    assert.deepEqual([route.request().method(), route.request().postDataJSON()], ["POST", { app: "Reel Shed" }]);
    learned.push({ place: "com.example.reel-shed", name: "Reel Shed", notes: [], flows: [], rooms: [{ id: "e", text: "View: Grid" }] });
    await route.fulfill({ json: { message: "Bob is learning Reel Shed." } });
  });
  await page.route("**/api/bob-master/open", async route => {
    assert.equal(route.request().method(), "POST");
    opened = true;
    await route.fulfill({ json: { message: "Bob Master opened on this Mac." } });
  });
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitInPage(page, async () => (await import("/app/state.js")).state.preferencesLoaded);
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-secrets").click();
  await page.getByTestId("secret-type-select").click();
  await page.getByTestId("secret-type-select-search").fill("Realtime");
  await page.getByTestId("secret-type-select-option").filter({ hasText: "OpenAI Realtime" }).click();
  await page.getByTestId("secret-account-add-button").click();
  assert.equal(await page.getByTestId("secret-variable-name-input").inputValue(), "OPENAI_REALTIME_API_KEY");
  await page.getByTestId("secret-account-label-input").fill("Saved Realtime account");
  await page.getByTestId("secret-variable-value-input").fill("synthetic-test-value");
  const created = page.waitForResponse(r => r.url().endsWith("/api/secrets/accounts") && r.request().method() === "POST");
  await page.getByTestId("secret-account-save-button").click();
  const { account } = await (await created).json();
  assert.equal(account.provider, "openai-realtime");
  assert.deepEqual(account.variables, [{ name: "OPENAI_REALTIME_API_KEY", kind: "value", configured: true }]);
  await page.getByTestId("secret-account-dialog").waitFor({ state: "hidden" });
  await page.getByTestId("settings-tab-bob-master").click();
  const panel = page.getByTestId("settings-panel-bob-master");
  await panel.locator("#master-save:enabled").waitFor();
  await panel.getByText(/Earlier version running/).waitFor();
  await panel.getByRole("button", { name: "Open Bob Master" }).click({ timeout: 3000 });
  await panel.getByRole("status").getByText("Bob Master opened on this Mac.").waitFor();
  assert.equal(opened, true);
  await panel.getByText(/Running v2\.378\.30/).waitFor();
  await panel.getByText(/Unavailable shortcuts/).waitFor();
  for (const [role, source] of [["planner", `connection:${connection}`], ["decision", `pool:${pool}`]]) {
    await panel.locator(`#master-${role}-provider`).selectOption("joint-bob");
    await panel.locator(`#master-${role}-source`).selectOption(source);
    await panel.locator(`#master-${role}-choice`).selectOption({ label: "Qwen" });
    await panel.locator(`#master-${role}-reasoning`).selectOption("high");
  }
  // What Bob learned is a list by app and website, where each part can be dropped.
  const places = panel.locator("#master-learned > details");
  const titles = places.locator("> summary");
  assert.deepEqual(await titles.allTextContents(), ["boats.example · 1 note", "Paint Shed · 1 job · 1 note · 2 panels"]);
  await titles.nth(1).click();
  await places.nth(1).getByRole("button", { name: "Remove “Name a page with <name>”" }).click();
  await titles.getByText("Paint Shed · 1 note · 2 panels").waitFor();
  assert.equal(await places.nth(1).getAttribute("open"), "", "the list stays unfolded");
  // What the panels of an app hold is folded away by itself.
  assert.equal(await places.nth(1).getByText("Format → Text: Columns, Bold").isVisible(), false);
  await places.nth(1).getByText("Where its controls are").click();
  await places.nth(1).getByRole("button", { name: "Remove “Format → Text: Columns, Bold”" }).click();
  await titles.getByText("Paint Shed · 1 note · 1 panel").waitFor();
  await places.nth(1).getByText("Format: Style, Text").waitFor();
  // Bob learns an app when the person chooses it, and what he found is there when they come back to the page.
  const teach = panel.locator("#master-learn");
  assert.equal(await teach.isEnabled(), false);
  await panel.locator("#master-learn-app").selectOption("Reel Shed");
  await teach.click();
  await panel.getByRole("status").getByText("Bob is learning Reel Shed.").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await titles.getByText("Reel Shed · 1 panel").waitFor();
  await places.nth(1).getByRole("button", { name: "Forget all that Bob learned in Paint Shed" }).click();
  await page.locator("#confirmDialog[open]").getByRole("button", { name: "Forget" }).click();
  await titles.getByText("Paint Shed").waitFor({ state: "detached" });
  assert.deepEqual(await titles.allTextContents(), ["boats.example · 1 note", "Reel Shed · 1 panel"]);
  assert.equal(await panel.locator("#master-memory-provider").inputValue(), "planner");
  assert.equal(await panel.locator('#master-memory-provider option[value="jev"]').count(), 0);
  await panel.locator("#master-memory-provider").selectOption("ollama");
  await panel.locator("#master-memory-model").fill("scribe");
  await panel.locator("#master-memory-endpoint").fill("http://localhost:11434");
  await panel.locator("#master-show").selectOption("ctrl+shift+b");
  // Listening through OpenAI asks for one of the saved OpenAI keys and says where the voice goes.
  assert.equal(await panel.locator("#master-voice-secret").isVisible(), false);
  await panel.locator("#master-voice").selectOption("openai-live");
  await panel.locator("#master-voice-secret").waitFor();
  await panel.locator("#master-voice-hint").getByText(/sends the microphone to OpenAI/).waitFor();
  await panel.locator("#master-voice").selectOption("off");
  assert.equal(await panel.locator("#master-voice-secret").isVisible(), false);
  assert.equal(await panel.locator("#master-all-apps").isChecked(), true);
  assert.equal(await panel.locator("#master-allowed-apps").isVisible(), false);
  await panel.locator("#master-all-apps").uncheck();
  await panel.locator("#master-allowed-apps").fill("com.example.test");
  await panel.locator("#master-read-inbox").check();
  // Letting Jev look at a window is off until the person turns it on.
  assert.equal(await panel.locator("#master-sight").isChecked(), false);
  await panel.locator("#master-sight").check();
  await panel.getByRole("button", { name: "Add example" }).click();
  await panel.getByRole("button", { name: "Save settings" }).click();
  await panel.getByRole("status").getByText(/^Saved/).waitFor();
  let complete!: () => void;
  const waiting = new Promise<void>(resolve => { complete = resolve; });
  await page.route("**/api/bob-master/test-model", async route => {
    if (route.request().postDataJSON().kind === "memory") {
      await route.fulfill({ json: { message: "Memory model verified." } });
    } else if (route.request().postDataJSON().kind === "planner") {
      await waiting;
      await route.fulfill({ json: { message: "Model connection verified." } });
    } else await route.fulfill({ status: 502, json: { error: "Decision model unavailable" } });
  });
  const planning = panel.locator("#master-test-planner");
  const matching = panel.locator("#master-test-decision");
  await panel.locator("#master-test-memory").click();
  await panel.locator("#master-memory-test-result").getByText(/Memory model verified/).waitFor();
  await planning.click();
  await planning.locator("..").getByText(/Testing saved model/).waitFor({ timeout: 2500 });
  assert.equal(await planning.isDisabled(), true);
  await matching.click();
  await matching.locator("..").getByText(/Decision model unavailable/).waitFor();
  complete();
  await planning.locator("..").getByText(/Model connection verified/).waitFor();
  assert.equal(await planning.isEnabled(), true);
  assert.equal(await matching.isEnabled(), true);
  await page.getByTestId("settings-tab-voice").click();
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  assert.equal(await panel.locator("#master-voice").inputValue(), "off");
  assert.equal(await panel.locator("#master-all-apps").isChecked(), false);
  assert.equal(await panel.locator("#master-allowed-apps").inputValue(), "com.example.test");
  assert.equal(await panel.locator("#master-read-inbox").isChecked(), true);
  assert.equal(await panel.locator("#master-sight").isChecked(), true);
  assert.equal(JSON.parse(await panel.locator("#master-workflows").inputValue())[0].name, "Start my day");
  assert.equal(await panel.locator("#master-planner-source").inputValue(), `connection:${connection}`);
  assert.equal(await panel.locator("#master-decision-source").inputValue(), `pool:${pool}`);
  assert.equal(await panel.locator("#master-show").inputValue(), "ctrl+shift+b");
  assert.equal(await panel.locator("#master-memory-provider").inputValue(), "ollama");
  assert.equal(await panel.locator("#master-memory-model").inputValue(), "scribe");
  assert.equal(await panel.locator("#master-memory-endpoint").inputValue(), "http://localhost:11434");
  for (const kind of ["planner", "decision"]) {
    await panel.locator(`#master-${kind}-choice:not([disabled])`).waitFor();
    assert.equal(await panel.locator(`#master-${kind}-choice`).inputValue(), JSON.stringify(["pi", "ollama", "qwen"]));
    assert.equal(await panel.locator(`#master-${kind}-reasoning`).inputValue(), "high");
  }
  await panel.locator("#master-decision-provider").selectOption("jev");
  await panel.locator("#master-decision-secret").selectOption({ label: "Saved Jev account" });
  assert.equal(await panel.locator("#master-decision-keyEnv").isVisible(), false);
  const saved = page.waitForResponse(response => response.url().endsWith("/api/bob-master/settings") && response.request().method() === "PUT");
  await panel.getByRole("button", { name: "Save settings" }).click();
  assert.deepEqual((await (await saved).json()).settings.decision, { provider: "jev", secretAccountId: secret });
  await page.getByTestId("settings-tab-voice").click();
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  assert.equal(await panel.locator("#master-decision-secret").inputValue(), secret);
  await panel.locator("#master-planner-provider").selectOption("openai-realtime");
  await panel.locator("#master-planner-secret").selectOption({ label: "Saved Realtime account" });
  await panel.locator("#master-realtime-model").selectOption("gpt-realtime");
  assert.equal(await panel.locator("#master-planner-keyEnv").isVisible(), false);
  const live = page.waitForResponse(r => r.url().endsWith("/api/bob-master/settings") && r.request().method() === "PUT");
  await panel.getByRole("button", { name: "Save settings" }).click();
  assert.deepEqual((await (await live).json()).settings.planner, { provider: "openai-realtime", model: "gpt-realtime", secretAccountId: account.id });
  await page.getByTestId("settings-tab-voice").click();
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  assert.equal(await panel.locator("#master-planner-secret").inputValue(), account.id);
  assert.equal(await panel.locator("#master-realtime-model").inputValue(), "gpt-realtime");
  await page.getByTestId("settings-tab-secrets").click();
  await page.getByTestId("secret-type-select").click();
  await page.getByTestId("secret-type-select-search").fill("Google AI");
  await page.getByTestId("secret-type-select-option").filter({ hasText: "Google AI Studio" }).click();
  await page.getByTestId("secret-account-add-button").click();
  assert.equal(await page.getByTestId("secret-variable-name-input").inputValue(), "GEMINI_API_KEY");
  await page.getByTestId("secret-account-label-input").fill("Saved Google AI account");
  await page.getByTestId("secret-variable-value-input").fill("synthetic-google-value");
  const createdGoogle = page.waitForResponse(r => r.url().endsWith("/api/secrets/accounts") && r.request().method() === "POST");
  await page.getByTestId("secret-account-save-button").click();
  const { account: googleAccount } = await (await createdGoogle).json();
  assert.equal(googleAccount.provider, "google-ai");
  await page.getByTestId("secret-account-dialog").waitFor({ state: "hidden" });
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  await panel.locator("#master-planner-provider").selectOption("google-realtime");
  await panel.locator("#master-planner-secret").selectOption({ label: "Saved Google AI account" });
  await panel.locator("#master-realtime-model").selectOption("gemini-3.8-live");
  await panel.locator("#master-realtime-hint").getByText(/Google AI Studio/).waitFor();
  const googleLive = page.waitForResponse(r => r.url().endsWith("/api/bob-master/settings") && r.request().method() === "PUT");
  await panel.getByRole("button", { name: "Save settings" }).click();
  assert.deepEqual((await (await googleLive).json()).settings.planner, { provider: "google-realtime", model: "gemini-3.8-live", secretAccountId: googleAccount.id });
  await page.getByTestId("settings-tab-voice").click();
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  assert.equal(await panel.locator("#master-planner-provider").inputValue(), "google-realtime");
  assert.equal(await panel.locator("#master-planner-secret").inputValue(), googleAccount.id);
  assert.equal(await panel.locator("#master-realtime-model").inputValue(), "gemini-3.8-live");
  await panel.locator("#master-planner-provider").selectOption("joint-bob");
  assert.equal(await panel.locator("#master-planner-secret").isVisible(), false);
});
