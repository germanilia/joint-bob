import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { type Browser } from "playwright-core";
import { launchChrome } from "./launch-chrome.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "../dev-nodes.js";

test("creating a secret in the conversation menu attaches it without a second save", { timeout: 240_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-conversation-secret-create-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const server = await startDevNode(environment, node);
  let browser: Browser | undefined;
  try {
    browser = await launchChrome({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    await page.goto(node.url);
    await page.getByTestId("login-username-input").fill(environment.username);
    await page.getByTestId("login-password-input").fill(environment.password);
    await page.getByTestId("login-submit-button").click();
    await page.locator("#projectList").getByText("Internal Assistant", { exact: true }).waitFor({ state: "attached" });
    await page.getByText("Internal Assistant", { exact: true }).first().evaluate(element => (element as HTMLElement).click());
    await page.locator('#sessionList [data-testid="session-menu-button"]').first().click();
    const scopeResponse = page.waitForResponse(response => response.url().includes("/api/secrets/scopes/conversation/") && response.request().method() === "GET");
    await page.getByTestId("session-secrets-button").click();
    const scopeUrl = new URL((await scopeResponse).url()).pathname.replace(/^\/api/, "");
    const picker = page.getByTestId("secret-scope-dialog");
    await picker.waitFor();
    await page.getByTestId("secret-scope-add-button").click();
    const form = page.getByTestId("secret-account-dialog");
    await form.waitFor();
    await page.getByTestId("secret-account-provider-input").click();
    await page.getByTestId("secret-account-provider-input-search").fill("custom");
    await page.getByTestId("secret-account-provider-input-option").click();
    await page.getByTestId("secret-account-label-input").fill("Conversation-only token");
    await page.getByTestId("secret-variable-name-input").first().fill("CONVERSATION_ONLY_TOKEN");
    await page.getByTestId("secret-variable-value-input").first().fill("synthetic-token");
    const createdResponse = page.waitForResponse(response => response.url().endsWith("/api/secrets/accounts") && response.request().method() === "POST");
    await page.getByTestId("secret-account-save-button").click();
    const created = await (await createdResponse).json() as { account: { id: string } };
    await form.waitFor({ state: "hidden" });
    await page.getByTestId("secret-scope-cancel-button").click();
    await picker.waitFor({ state: "hidden" });

    const auth = await signIn(environment, node);
    const scope = await api<{ accountIds: string[] }>(node, auth, "GET", scopeUrl);
    assert.ok(scope.body.accountIds.includes(created.account.id), "agent's conversation scope must include the newly created account");
  } finally {
    await browser?.close();
    await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
