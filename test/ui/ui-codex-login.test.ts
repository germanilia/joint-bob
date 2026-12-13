import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { waitInPage } from "./wait-in-page.js";
import { writeManagedCodexFixture } from "../codex-managed-fixture.js";

const fixture = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline').createInterface({input: process.stdin});
const send = value => console.log(JSON.stringify(value));
const approved = path.join(process.env.CODEX_HOME, 'approved');
const login = {type:'chatgptDeviceCode', loginId:'test', verificationUrl:'https://auth.openai.com/codex/device', userCode:'FIXT-TEST'};
let timer;
rl.on('line', line => {
  const {id, method} = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'account/login/start') {
    send({id,result:login});
    timer = setInterval(() => {
      if (!fs.existsSync(approved)) return;
      clearInterval(timer);
      send({method:'account/login/completed',params:{loginId:'test',success:true}});
    }, 25);
    return;
  }
  if (method === 'account/login/cancel') clearInterval(timer);
  const result = method === 'account/read' ? {account:fs.existsSync(approved) ? {type:'chatgpt'} : null,requiresOpenaiAuth:true}
    : method === 'model/list' ? {data:[{id:'synthetic-codex',model:'synthetic-codex',displayName:'Synthetic Codex',hidden:false,supportedReasoningEfforts:[{reasoningEffort:'medium'}]}],nextCursor:null}
    : {};
  send({id,result});
});
`;

test("Connections signs in native Codex without changing Pi's ChatGPT profiles", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const session = await signIn(environment, node);
  const configPath = path.join(node.dataDir, "codex-native-fixture");
  await mkdir(configPath);
  await writeManagedCodexFixture(node.dataDir, fixture);
  const current = (await api<{ runtimes: Record<string, unknown> }>(node, session, "GET", "/settings")).body;
  const put = await api(node, session, "PUT", "/settings", { runtimes: { ...current.runtimes, codex: { executable: "", configPath, sessionPath: path.join(node.dataDir, "codex-sessions") } } });
  assert.equal(put.status, 200, JSON.stringify(put.body));

  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await waitInPage(page, async () => (await import('/app/state.js')).state.preferencesLoaded);
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profile-provider-pi").click();
  await page.getByTestId("provider-profile-provider-openai-codex").click();
  const profile = "Existing ChatGPT profile for Pi";
  await page.getByTestId("provider-profile-label").fill(profile);
  await page.getByTestId("provider-profile-add").click();
  await page.getByTestId("provider-profile-row").filter({ hasText: profile }).waitFor();
  assert.equal(await page.getByTestId("codex-login-start").count(), 0);

  const native = page.getByTestId("provider-profile-provider-codex");
  await native.filter({ hasText: "OpenAI Codex" }).waitFor({ timeout: 2_000 });
  await native.click();
  assert.equal(await page.getByTestId("provider-profile-add").count(), 1);
  assert.equal(await page.getByTestId("provider-profile-row").count(), 0);
  const start = page.getByTestId("codex-login-start");
  const cancel = page.getByTestId("codex-login-cancel");
  const code = page.getByTestId("codex-login-code");
  await start.click();
  await code.waitFor({ state: "visible" });
  assert.equal(await code.textContent(), "FIXT-TEST");
  assert.equal(await page.getByTestId("codex-login-url").getAttribute("href"), "https://auth.openai.com/codex/device");
  await cancel.click();
  await code.waitFor({ state: "hidden" });
  await page.getByTestId("codex-login-status").filter({ hasText: "cancelled" }).waitFor();
  await start.click();
  await code.waitFor({ state: "visible" });
  await writeFile(path.join(configPath, "approved"), "yes");
  await page.getByTestId("codex-login-status").filter({ hasText: "is signed in" }).waitFor();
  assert.equal(await code.textContent(), "");
  await waitInPage(page, async () => (await import('/app/state.js')).state.harnesses.find(h => h.id === 'codex')?.ready === true);
  await page.getByTestId("provider-profile-label").fill("Native account");
  await page.getByTestId("provider-profile-add").click();
  const row = page.getByTestId("provider-profile-row").filter({ hasText: "Native account" });
  await row.getByTestId("provider-profile-status").filter({ hasText: "Not signed in" }).waitFor();
  await row.getByTestId("provider-profile-signin").click();
  await row.getByTestId("provider-profile-login").filter({ hasText: "FIXT-TEST" }).waitFor();
  const profileId = await row.getAttribute("data-profile-id");
  assert.ok(profileId);
  await writeFile(path.join(node.dataDir, "provider-profile-auth", profileId, "codex-home", "approved"), "");
  await row.getByTestId("provider-profile-signout").waitFor();
  await page.getByTestId("provider-profiles-tab-pools").click();
  await page.getByTestId("subscription-pool-new").click();
  await page.getByTestId("subscription-pool-name").fill("Native pool");
  await page.getByTestId("subscription-pool-member-0").click();
  await page.getByTestId("subscription-pool-member-0-option").filter({ hasText: "Native account" }).click();
  await page.getByTestId("subscription-pool-save").click();
  await page.getByTestId("subscription-pool-form").waitFor({ state: "hidden" });
  await page.getByTestId("provider-profiles-tab-assignments").click();
  await page.getByTestId("provider-assignment-provider-codex").click();
  await page.getByTestId("provider-assignment-default-select").click();
  await page.getByTestId("provider-assignment-default-select-option").filter({ hasText: "Native pool" }).click();
  await page.getByTestId("confirm-accept-button").click();
  await page.getByTestId("provider-assignment-provider-codex").filter({ hasText: /1$/ }).waitFor();
  await page.getByTestId("provider-profiles-tab-profiles").click();
  await page.getByTestId("provider-profile-provider-pi").click();
  await page.getByTestId("provider-profile-provider-openai-codex").click();
  await page.getByTestId("provider-profile-row").filter({ hasText: profile }).waitFor();
  await page.getByTestId("settings-tab-engines").click();
  await page.getByTestId("harness-tab-codex").click();
  assert.equal(await page.getByTestId("codex-login-start").count(), 0);
  assert.equal(await page.getByTestId("settings-codex-executable-input").count(), 0);
});
