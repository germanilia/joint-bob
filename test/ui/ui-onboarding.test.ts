import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { ACCESS_POLICY } from "../../src/aws-costs/access.js";
import { launchChrome } from "./launch-chrome.js";
import {
  api,
  freePort,
  startDevNode,
  stopDevNode,
  type DevEnvironment,
  type SeededNode,
  type SignedIn,
} from "../dev-nodes.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let adminSession: SignedIn;
const pageErrors: string[] = [];

const ADMIN_USERNAME = "admin";
const ADMIN_INITIAL_PASSWORD = "initial-admin-password-1";
const ADMIN_PASSWORD = "admin-onboarding-password-2";

const activeView = (page: Page) =>
  page.evaluate(() =>
    ["projects", "sessions", "chat", "control"].find((name) =>
      document.body.classList.contains(`view-${name}`),
    ),
  );

async function signInAndPrepareAccount(
  baseUrl: string,
  username: string,
  currentPassword: string,
  newPassword: string,
  email?: string,
): Promise<SignedIn> {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: currentPassword }),
  });
  assert.equal(login.status, 200, `login failed for ${username}: ${await login.clone().text()}`);
  const cookie = (login.headers.getSetCookie?.() ?? []).map((v) => v.split(";")[0]).join("; ");
  const { csrfToken } = (await login.json()) as { csrfToken: string };
  const headers = { Cookie: cookie, "x-csrf-token": csrfToken, "Content-Type": "application/json" };

  const change = await fetch(`${baseUrl}/api/auth/change-password`, {
    method: "POST",
    headers,
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  assert.equal(change.status, 204, `change-password failed for ${username}`);

  if (email) {
    const setEmail = await fetch(`${baseUrl}/api/auth/email`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ email }),
    });
    assert.ok(setEmail.ok, `set email failed for ${username}: ${setEmail.status} ${await setEmail.text()}`);
  }

  return { cookie, csrfToken };
}

async function openSignedInPage(
  username: string,
  password: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  await page.getByTestId("login-username-input").fill(username);
  await page.getByTestId("login-password-input").fill(password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached", timeout: 30_000 });
  await page.locator("body:not(.booting)").waitFor({ timeout: 30_000 });
  return { context, page };
}

async function reopenOnboardingViaBobFab(page: Page): Promise<void> {
  const fab = page.getByTestId("projects-open-control-center-button");
  await fab.waitFor({ state: "visible" });
  await fab.click();
  const setupBtn = page.getByTestId("bob-open-onboarding-button");
  await setupBtn.waitFor({ state: "visible" });
  await setupBtn.click();
  await page.locator("#onboardingDialog[open]").waitFor({ state: "visible" });
}

before(
  async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "jb-ui-onboarding-")));
    const home = path.join(root, "home");
    const dataDir = path.join(root, "node-data");
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(dataDir, { recursive: true }),
    ]);

    const port = await freePort();
    node = {
      key: "a",
      name: "Fresh Onboarding Node",
      port,
      url: `http://127.0.0.1:${port}`,
      dataDir,
      cookieName: "mb_session_onboarding_test",
      nodeId: "",
      projects: [],
    };
    environment = {
      root,
      home,
      username: ADMIN_USERNAME,
      password: ADMIN_PASSWORD,
      nodes: [node],
    };

    server = await startDevNode(environment, node, {
      MASTER_BOB_ADMIN_USERNAME: ADMIN_USERNAME,
      MASTER_BOB_INITIAL_PASSWORD: ADMIN_INITIAL_PASSWORD,
      JOINT_BOB_TEST_MULTI_USER_READY: "1",
    });

    adminSession = await signInAndPrepareAccount(
      node.url,
      ADMIN_USERNAME,
      ADMIN_INITIAL_PASSWORD,
      ADMIN_PASSWORD,
      "admin@onboarding.test",
    );

    browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  },
  { timeout: 120_000 },
);

after(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    try {
      if (server) await stopDevNode(server);
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  }
});

test(
  "end-to-end onboarding journeys",
  { timeout: 180_000 },
  async (t) => {
    const adminCtx = await openSignedInPage(ADMIN_USERNAME, ADMIN_PASSWORD);
    const { page } = adminCtx;
    const dialog = page.getByTestId("onboarding-dialog");
    const fab = page.getByTestId("projects-open-control-center-button");

    try {
      await t.test("1. Fresh node auto-open, Bob FAB sibling preservation, and r-Esc2Out view preservation", async () => {
        await page.locator("#onboardingDialog[open]").waitFor({ state: "visible", timeout: 30_000 });
        assert.equal(await dialog.getAttribute("open"), "", "onboarding dialog auto-opens on fresh 0-project node");

        // Bob's FAB must stay attached inside DOM across step navigations (sibling preservation)
        await fab.waitFor({ state: "attached" });
        for (const stepId of ["decision", "aws", "cluster", "harness"]) {
          await page.getByTestId(`onboarding-step-${stepId}`).click();
          await page.locator(`[data-testid="onboarding-step-${stepId}"][aria-current="step"]`).waitFor();
          assert.equal(
            await fab.count(),
            1,
            `Bob FAB must remain attached after navigating to step ${stepId}`,
          );
        }

        // Closing onboarding preserves the active view (r-Esc2Out)
        const viewBeforeClose = await activeView(page);
        assert.ok(viewBeforeClose, "active view class is set before closing onboarding");
        await page.getByTestId("onboarding-close").click();
        await page.locator("#onboardingDialog[open]").waitFor({ state: "detached" });
        await page.waitForTimeout(200);
        assert.equal(
          await activeView(page),
          viewBeforeClose,
          "closing onboarding must not automatically change the active view",
        );
        assert.equal(await fab.count(), 1, "Bob FAB remains attached after closing onboarding");
      });

      await t.test("2. Feature steps: Bob Master prerequisites, Decision model, AWS Monitoring, and Cluster", async () => {
        await reopenOnboardingViaBobFab(page);

        // 2a. Check Bob Master step BEFORE configuring a decision model or realtime secret
        await page.getByTestId("onboarding-step-bob-master").click();
        await page.locator('[data-testid="onboarding-step-bob-master"][aria-current="step"]').waitFor();
        const notice = page.getByTestId("onboarding-bob-master-requirement-notice");
        await notice.waitFor({ state: "visible" });
        if (process.platform === "darwin") {
          const enableBobMaster = page.getByTestId("onboarding-bob-master-enable");
          await enableBobMaster.waitFor({ state: "visible" });
          assert.equal(
            await enableBobMaster.isDisabled(),
            true,
            "Bob Master enable button must stay disabled when decision model and realtime secret are missing",
          );
          const noticeText = await notice.innerText();
          assert.match(noticeText, /Decision model/i);
          assert.match(noticeText, /Realtime model/i);
          await page.getByTestId("onboarding-bob-master-realtime-provider").waitFor({ state: "visible" });
        } else {
          const noticeText = await notice.innerText();
          assert.match(noticeText, /macOS/i, "non-macOS renders Mac companion note");
        }

        // 2b. Decision model step: TypeSafe Jev link, Laya hardware status, OpenAI Decisions save
        await page.getByTestId("onboarding-step-decision").click();
        await page.locator('[data-testid="onboarding-step-decision"][aria-current="step"]').waitFor();

        await page.getByTestId("onboarding-decision-typesafe").click();
        assert.equal(
          await page.getByTestId("onboarding-decision-typesafe").getAttribute("aria-pressed"),
          "true",
        );
        await dialog.locator('a[href="https://typesafe.ai"]').waitFor({ state: "visible" });

        await page.getByTestId("onboarding-decision-laya").click();
        assert.equal(
          await page.getByTestId("onboarding-decision-laya").getAttribute("aria-pressed"),
          "true",
        );
        assert.match(
          await dialog.innerText(),
          /Laya open-source configuration/i,
          "Laya card renders local/remote hardware status panel",
        );

        await page.getByTestId("onboarding-decision-openai-decisions").click();
        assert.equal(
          await page.getByTestId("onboarding-decision-openai-decisions").getAttribute("aria-pressed"),
          "true",
        );
        const rawOpenAiKey = "sk-test-onboarding-openai-decisions-secret-99999";
        const openaiKeyInput = dialog.locator('input[type="password"][placeholder*="OPENAI_API_KEY"]');
        await openaiKeyInput.fill(rawOpenAiKey);
        await page.getByTestId("onboarding-guardian-toggle").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-decision-save").click();
        await page.locator('[data-testid="onboarding-step-decision"][data-done="true"]').waitFor({ timeout: 15_000 });

        const sysAiRes = await api<{ system: { decision: { model: string; openaiAccountId: string | null } } }>(
          node,
          adminSession,
          "GET",
          "/system-ai",
        );
        assert.equal(sysAiRes.status, 200);
        assert.equal(sysAiRes.body.system.decision.model, "openai-decisions");
        assert.ok(sysAiRes.body.system.decision.openaiAccountId, "OpenAI Decisions secret account ID saved");

        const prefsAfterDecision = await api<Record<string, unknown>>(node, adminSession, "GET", "/preferences");
        assert.equal(prefsAfterDecision.status, 200);
        assert.equal(
          JSON.stringify(prefsAfterDecision.body).includes(rawOpenAiKey),
          false,
          "raw OpenAI key must never leak into preferences",
        );

        // On macOS, verify switching Bob Master to Google Realtime (no Google key saved) still keeps enable disabled
        if (process.platform === "darwin") {
          await page.getByTestId("onboarding-step-bob-master").click();
          await page.locator('[data-testid="onboarding-step-bob-master"][aria-current="step"]').waitFor();
          await page.getByTestId("onboarding-bob-master-realtime-provider").selectOption("google-realtime");
          assert.equal(
            await page.getByTestId("onboarding-bob-master-enable").isDisabled(),
            true,
            "Bob Master enable stays disabled when selected realtime provider has no saved secret",
          );
        }

        // 2c. AWS Monitoring step: IAM Role recommended, ACCESS_POLICY JSON, inline secret creation
        await page.getByTestId("onboarding-step-aws").click();
        await page.locator('[data-testid="onboarding-step-aws"][aria-current="step"]').waitFor();

        const iamRoleCard = page.getByTestId("onboarding-aws-mode-instance-role");
        await iamRoleCard.waitFor({ state: "visible" });
        assert.match(await iamRoleCard.innerText(), /Recommended/i);
        assert.equal(await iamRoleCard.getAttribute("aria-pressed"), "true");

        const policyPre = page.getByTestId("onboarding-aws-policy-json");
        await policyPre.waitFor({ state: "visible" });
        const policyText = await policyPre.innerText();
        assert.match(policyText, /ce:GetCostAndUsage/);
        assert.deepEqual(JSON.parse(policyText), ACCESS_POLICY);
        await page.getByTestId("onboarding-aws-policy-copy").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-aws-test").waitFor({ state: "visible" });

        // Save an AWS Secret inline and verify password fields clear
        await page.getByTestId("onboarding-aws-mode-account").click();
        assert.equal(
          await page.getByTestId("onboarding-aws-mode-account").getAttribute("aria-pressed"),
          "true",
        );
        const rawAwsKey = ["AKIA", "0000", "0000", "0000", "0000"].join("");
        const rawAwsSecret = ["synthetic", "aws", "secret", "value", "000000000000"].join("-");
        const awsLabelInput = dialog.locator('input[placeholder*="Production AWS"]');
        const awsKeyInput = dialog.locator('input[placeholder*="AKIA"]');
        const awsSecretInput = dialog.locator('input[placeholder="Secret access key"]');
        await awsLabelInput.fill("Staging AWS");
        await awsKeyInput.fill(rawAwsKey);
        await awsSecretInput.fill(rawAwsSecret);
        await page.getByTestId("onboarding-aws-secret-save").click();

        await page.locator('[data-testid="onboarding-step-aws"][data-done="true"]').waitFor({ timeout: 15_000 });
        assert.equal(await awsKeyInput.inputValue(), "", "AWS access key input clears after save");
        assert.equal(await awsSecretInput.inputValue(), "", "AWS secret key input clears after save");
        assert.match(await dialog.innerText(), /Staging AWS/);

        const statusAfterAws = await api<Record<string, unknown>>(node, adminSession, "GET", "/onboarding/status");
        assert.equal(statusAfterAws.status, 200);
        assert.equal(JSON.stringify(statusAfterAws.body).includes(rawAwsKey), false);
        assert.equal(JSON.stringify(statusAfterAws.body).includes(rawAwsSecret), false);

        // 2d. Cluster step: connectivity copy + inline machine address + cluster create + invite link
        await page.getByTestId("onboarding-step-cluster").click();
        await page.locator('[data-testid="onboarding-step-cluster"][aria-current="step"]').waitFor();
        const clusterCopy = await dialog.innerText();
        assert.match(clusterCopy, /VPN/i);
        assert.match(clusterCopy, /Tailscale/i);
        assert.match(clusterCopy, /public.*domain/i);
        assert.match(clusterCopy, /Relay/i);

        await page.getByTestId("onboarding-cluster-node-url").fill(node.url);
        await page.getByTestId("onboarding-cluster-node-url-save").click();
        await page.waitForFunction(
          (expectedUrl) => document.querySelector("#onboardingDialog")?.textContent?.includes(expectedUrl) ?? false,
          node.url,
          { timeout: 15_000 },
        );

        await page.getByTestId("onboarding-cluster-name").fill("Onboarding Test Cluster");
        await page.getByTestId("onboarding-cluster-create").click();
        await page.locator('[data-testid="onboarding-step-cluster"][data-done="true"]').waitFor({ timeout: 15_000 });

        const inviteBtn = page.getByTestId("onboarding-cluster-invite");
        await inviteBtn.waitFor({ state: "visible" });
        assert.equal(await inviteBtn.isDisabled(), false);
        await inviteBtn.click();

        const inviteInput = dialog.locator('input[readonly][placeholder*="invitation link"]');
        await page.waitForFunction(
          () => {
            const input = document.querySelector<HTMLInputElement>(
              '#onboardingDialog input[readonly][placeholder*="invitation link"]',
            );
            return Boolean(input && input.value.trim().length > 10);
          },
          undefined,
          { timeout: 15_000 },
        );
        const inviteLink = await inviteInput.inputValue();
        assert.ok(inviteLink.length > 10, "generated cluster invitation link is non-empty");
        await page.getByTestId("onboarding-cluster-join-link").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-cluster-join").waitFor({ state: "visible" });
      });

      await t.test("3. Quick start, workspace & project creation, Meet Bob, and completion", async () => {
        await page.getByTestId("onboarding-step-harness").click();
        await page.locator('[data-testid="onboarding-step-harness"][aria-current="step"]').waitFor();

        await page.getByTestId("onboarding-track-solo-dev").click();
        await page.locator('[data-testid="onboarding-track-solo-dev"][aria-pressed="true"]').waitFor();

        const quickStartBtn = page.getByTestId("onboarding-quick-start");
        if (await quickStartBtn.isDisabled()) {
          await page.getByTestId("onboarding-explore-without-harness").click();
          await page.waitForFunction(
            () => !document.querySelector<HTMLButtonElement>('[data-testid="onboarding-quick-start"]')?.disabled,
          );
        }
        await quickStartBtn.click();
        await page.locator('[data-testid="onboarding-step-workspace"][aria-current="step"]').waitFor();

        await page.getByTestId("onboarding-workspace-name").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-workspace-create").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-git-toggle").waitFor({ state: "visible" });

        await page.getByTestId("onboarding-project-name").fill("First Onboarding Project");
        await page.getByTestId("onboarding-project-create").click();
        await page.locator('[data-testid="onboarding-step-workspace"][data-done="true"]').waitFor({ timeout: 15_000 });
        assert.match(await dialog.innerText(), /First Onboarding Project/);

        await page.getByTestId("onboarding-step-ready").click();
        await page.locator('[data-testid="onboarding-step-ready"][aria-current="step"]').waitFor();

        const readyText = await dialog.innerText();
        assert.match(readyText, /Meet Bob/i);
        assert.match(readyText, /watches your running agents/i);
        assert.match(readyText, /reopen this Setup guide anytime from Bob's floating icon/i);
        await page.getByTestId("onboarding-first-prompt").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-start-chat").waitFor({ state: "visible" });
        await page.getByTestId("onboarding-open-control-panel").waitFor({ state: "visible" });

        await page.getByTestId("onboarding-finish").click();
        await page.locator("#onboardingDialog[open]").waitFor({ state: "detached" });

        const statusAfterFinish = await api<{
          shouldAutoOpen: boolean;
          preference: { completedAt: string | null; track: string | null } | null;
        }>(node, adminSession, "GET", "/onboarding/status");
        assert.equal(statusAfterFinish.status, 200);
        assert.equal(statusAfterFinish.body.shouldAutoOpen, false);
        assert.ok(statusAfterFinish.body.preference?.completedAt, "completedAt persisted");
        assert.equal(statusAfterFinish.body.preference?.track, "solo-dev");
      });

      await t.test("4. Reload does NOT auto-open and Bob FAB re-entry reopens cleanly", async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator("body:not(.booting)").waitFor({ timeout: 30_000 });
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(400);
        assert.equal(
          await page.locator("#onboardingDialog[open]").count(),
          0,
          "onboarding dialog must NOT auto-open after completion on reload",
        );

        // Open Bob's floating chat via Bob FAB, then click Setup guide
        await fab.waitFor({ state: "visible" });
        await fab.click();
        await page.locator("body.bob-floating").waitFor({ timeout: 10_000 });
        const bobOnboardingBtn = page.getByTestId("bob-open-onboarding-button");
        await bobOnboardingBtn.waitFor({ state: "visible" });
        await bobOnboardingBtn.click();

        await page.locator("#onboardingDialog[open]").waitFor({ state: "visible", timeout: 15_000 });
        await page.locator("body.bob-chat-folded:not(.bob-floating)").waitFor({ timeout: 10_000 });
        assert.equal(await fab.count(), 1, "Bob FAB remains attached after reopening from Bob's floating chat");

        await page.getByTestId("onboarding-close").click();
        await page.locator("#onboardingDialog[open]").waitFor({ state: "detached" });
      });
    } finally {
      await adminCtx.context.close();
    }

    await t.test("5. Non-admin user sees only 4 personal steps and no IAM instance role", async () => {
      const createdMember = await api<{ oneTimePassword: string }>(node, adminSession, "POST", "/users", {
        username: "member1",
        email: "member1@onboarding.test",
      });
      assert.equal(createdMember.status, 201, `creating member failed: ${JSON.stringify(createdMember.body)}`);

      const memberPassword = "member-onboarding-password-2";
      await signInAndPrepareAccount(
        node.url,
        "member1",
        createdMember.body.oneTimePassword,
        memberPassword,
      );

      const memberCtx = await openSignedInPage("member1", memberPassword);
      try {
        const mPage = memberCtx.page;
        await mPage.locator("#onboardingDialog[open]").waitFor({ state: "visible", timeout: 30_000 });

        for (const personalStep of ["harness", "aws", "workspace", "ready"]) {
          await mPage.getByTestId(`onboarding-step-${personalStep}`).waitFor({ state: "visible" });
        }
        for (const adminStep of ["decision", "pools", "cluster", "aidlc", "bob-master"]) {
          assert.equal(
            await mPage.getByTestId(`onboarding-step-${adminStep}`).count(),
            0,
            `non-admin must not see admin step ${adminStep}`,
          );
        }

        // AWS step hides IAM instance role option for non-admin users
        await mPage.getByTestId("onboarding-step-aws").click();
        await mPage.locator('[data-testid="onboarding-step-aws"][aria-current="step"]').waitFor();
        assert.equal(
          await mPage.getByTestId("onboarding-aws-mode-instance-role").count(),
          0,
          "non-admin must not see IAM instance role option",
        );
        const accountCard = mPage.getByTestId("onboarding-aws-mode-account");
        await accountCard.waitFor({ state: "visible" });
        assert.equal(await accountCard.getAttribute("aria-pressed"), "true");
        await mPage.getByTestId("onboarding-aws-policy-json").waitFor({ state: "visible" });
      } finally {
        await memberCtx.context.close();
      }
    });

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
  },
);
