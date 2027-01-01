import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Express } from "express";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ACCESS_POLICY as AccessPolicyType } from "../src/aws-costs/access.js";
import type { INSTANT_POLICY as InstantPolicyType } from "../src/aws-costs/instant.js";

async function listen(app: Express) {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing session cookie");
  return cookie.split(";", 1)[0];
}

async function signInAndChangePassword(baseUrl: string, username: string, currentPassword: string, newPassword: string) {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: currentPassword }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = sessionCookie(login);
  const { csrfToken } = await login.json() as { csrfToken: string };
  const change = await fetch(`${baseUrl}/api/auth/change-password`, {
    method: "POST",
    headers: { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  assert.equal(change.status, 204);
  return {
    cookie,
    csrfToken,
    headers: { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" },
  };
}

interface OnboardingStatusResponse {
  shouldAutoOpen: boolean;
  isAdmin: boolean;
  platform: NodeJS.Platform;
  node: { id: string; name: string; url: string };
  preference: {
    track: "solo-dev" | "team-dev" | "cloud-dashboards" | null;
    completedAt: string | null;
    dismissedAt: string | null;
    lastStep: string | null;
    skippedSteps: string[];
  } | null;
  harnesses: Array<{ id: string; label: string; installed: boolean; ready: boolean; profilesCount: number }>;
  readyHarnessCount: number;
  profiles: Array<{ id: string; label: string; provider: string }>;
  pools: Array<{ id: string; name: string; memberCount: number }>;
  decisionModel: null | {
    model: "typesafe" | "laya" | "openai-decisions";
    ready: boolean;
    statusMessage: string;
    typesafeAccountId: string | null;
    layaAccountId: string | null;
    openaiAccountId: string | null;
    layaUrl: string;
    laya: {
      allowed: boolean;
      reason: string | null;
      installed: boolean;
      installing: boolean;
      installError: string | null;
      running: boolean;
    };
    secrets: {
      typesafe: Array<{ id: string; label: string }>;
      laya: Array<{ id: string; label: string }>;
      openai: Array<{ id: string; label: string }>;
    };
  };
  guardian: null | { enabled: boolean; model: string };
  aws: {
    policy: typeof AccessPolicyType;
    instantPolicy: typeof InstantPolicyType;
    profiles: string[];
    machineCredentialsAllowed: boolean;
    secrets: Array<{ id: string; label: string }>;
    monitoredProjectCount: number;
  };
  cluster: null | {
    clusters: Array<{ id: string; name: string; memberCount: number }>;
    relayServing: boolean;
    multiUserEnabled: boolean;
  };
  workspaces: Array<{ id: string; name: string }>;
  projects: Array<{ id: string; name: string; type: string }>;
  githubAccounts: Array<{ id: string; label: string }>;
  aidlc: { configured: boolean };
  bobMaster: null | {
    supported: boolean;
    configured: boolean;
    decisionReady: boolean;
    realtimeReady: boolean;
    realtimeAccounts: Array<{ id: string; label: string }>;
    googleRealtimeAccounts: Array<{ id: string; label: string }>;
  };
  notifications: { ntfyCount: number };
}

test("onboarding API status, state persistence, validation, and admin/member boundaries", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-onboarding-"));
  const previousEnv = {
    PI_WEB_DATA_DIR: process.env.PI_WEB_DATA_DIR,
    MASTER_BOB_ADMIN_USERNAME: process.env.MASTER_BOB_ADMIN_USERNAME,
    MASTER_BOB_INITIAL_PASSWORD: process.env.MASTER_BOB_INITIAL_PASSWORD,
    JOINT_BOB_TEST_MULTI_USER_READY: process.env.JOINT_BOB_TEST_MULTI_USER_READY,
    NODE_ENV: process.env.NODE_ENV,
  };
  let node: Awaited<ReturnType<typeof listen>> | undefined;

  try {
    process.env.PI_WEB_DATA_DIR = root;
    process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
    process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password-1";
    process.env.JOINT_BOB_TEST_MULTI_USER_READY = "1";
    process.env.NODE_ENV = "test";

    const app = await import(`../src/app.js?onboarding=${Date.now()}-${Math.random()}`);
    const { ACCESS_POLICY } = await import("../src/aws-costs/access.js");
    const { INSTANT_POLICY } = await import("../src/aws-costs/instant.js");
    const { rememberReadyHarnesses } = await import("../src/harness-readiness.js");
    const { getClusterNode } = await import("../src/cluster.js");
    const { syncLocalAccountIds } = await import("../src/server/account-sync.js");
    await getClusterNode();
    await syncLocalAccountIds();
    node = await listen(app.createApp());

    // 0. Unauthenticated requests are rejected with 401
    assert.equal((await fetch(`${node.baseUrl}/api/onboarding/status`)).status, 401);
    assert.equal((await fetch(`${node.baseUrl}/api/onboarding/state`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ track: "solo-dev" }),
    })).status, 401);
    assert.equal((await fetch(`${node.baseUrl}/api/onboarding/aws-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credentials: { kind: "instance-role" } }),
    })).status, 401);

    const admin = await signInAndChangePassword(node.baseUrl, "admin", "initial-password-1", "admin-password-2");

    // Seed secret accounts with distinctive raw values to guarantee they never leak
    const rawAwsKey = "AKIAIOSFODNN7EXAMPLE";
    const rawAwsSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    const rawOpenAiKey = "sk-proj-super-secret-openai-token-999999";
    const rawTypesafeKey = "ts-super-secret-typesafe-token-888888";
    const rawGithubToken = "ghp_superSecretGitHubToken777777777777";

    for (const payload of [
      {
        label: "Admin AWS",
        provider: "aws",
        replicate: false,
        variables: [
          { name: "AWS_ACCESS_KEY_ID", kind: "value", value: rawAwsKey },
          { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: rawAwsSecret },
        ],
      },
      {
        label: "Admin OpenAI",
        provider: "openai",
        replicate: false,
        variables: [{ name: "OPENAI_API_KEY", kind: "value", value: rawOpenAiKey }],
      },
      {
        label: "Admin TypeSafe",
        provider: "typesafe",
        replicate: false,
        variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: rawTypesafeKey }],
      },
      {
        label: "Admin GitHub",
        provider: "github",
        replicate: false,
        variables: [{ name: "GH_TOKEN", kind: "value", value: rawGithubToken }],
      },
    ]) {
      const created = await fetch(`${node.baseUrl}/api/secrets/accounts`, {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify(payload),
      });
      assert.equal(created.status, 201, await created.text());
    }

    // 1. Fresh admin user with 0 projects gets shouldAutoOpen: true
    rememberReadyHarnesses([]);
    const statusRes1 = await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } });
    assert.equal(statusRes1.status, 200, await statusRes1.clone().text());
    const statusRaw1 = await statusRes1.text();
    const status1 = JSON.parse(statusRaw1) as OnboardingStatusResponse;

    assert.equal(status1.shouldAutoOpen, true);
    assert.equal(status1.isAdmin, true);
    assert.equal(status1.platform, process.platform);
    assert.equal(status1.preference, null);
    assert.equal(typeof status1.node.id, "string");
    assert.equal(typeof status1.node.name, "string");
    assert.equal(typeof status1.node.url, "string");
    assert.equal(status1.readyHarnessCount, 0);
    assert.equal(status1.projects.length, 0);
    assert.deepEqual(status1.aws.policy, ACCESS_POLICY);
    assert.deepEqual(status1.aws.instantPolicy, INSTANT_POLICY);
    assert.equal(status1.aws.machineCredentialsAllowed, true);
    assert.equal(status1.aws.secrets.length, 1);
    assert.equal(status1.aws.secrets[0].label, "Admin AWS");
    assert.equal(status1.githubAccounts.length, 1);
    assert.equal(status1.githubAccounts[0].label, "Admin GitHub");

    assert.ok(status1.decisionModel !== null, "admin receives decisionModel");
    assert.equal(typeof status1.decisionModel.laya.allowed, "boolean");
    assert.ok(status1.decisionModel.laya.reason === null || typeof status1.decisionModel.laya.reason === "string");
    assert.equal(typeof status1.decisionModel.laya.installed, "boolean");
    assert.equal(typeof status1.decisionModel.laya.installing, "boolean");
    assert.equal(typeof status1.decisionModel.laya.running, "boolean");
    assert.equal(status1.decisionModel.secrets.typesafe.length, 1);
    assert.equal(status1.decisionModel.secrets.openai.length, 1);

    assert.ok(status1.guardian !== null, "admin receives guardian");
    assert.equal(typeof status1.guardian.enabled, "boolean");
    assert.ok(status1.cluster !== null, "admin receives cluster");
    assert.ok(status1.bobMaster !== null, "admin receives bobMaster");
    assert.equal(status1.bobMaster.supported, process.platform === "darwin");
    assert.equal(status1.bobMaster.realtimeAccounts.length, 1);
    assert.equal(typeof status1.notifications.ntfyCount, "number");
    assert.equal(typeof status1.aidlc.configured, "boolean");

    // No raw secret values appear anywhere in the response
    for (const secret of [rawAwsKey, rawAwsSecret, rawOpenAiKey, rawTypesafeKey, rawGithubToken]) {
      assert.equal(statusRaw1.includes(secret), false, `response must not contain raw secret ${secret}`);
    }

    // 2. Existing admin user with >= 1 project AND >= 1 ready harness gets shouldAutoOpen: false even when preference is null
    const projectDir = path.join(root, "existing-project");
    await mkdir(projectDir, { recursive: true });
    const createdProject = await fetch(`${node.baseUrl}/api/projects`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Existing Project", path: projectDir, type: "personal" }),
    });
    assert.equal(createdProject.status, 201, await createdProject.text());

    // With 1 project but STILL 0 ready harnesses, shouldAutoOpen stays true
    const statusZeroHarness = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(statusZeroHarness.projects.length, 1);
    assert.equal(statusZeroHarness.readyHarnessCount, 0);
    assert.equal(statusZeroHarness.shouldAutoOpen, true);

    // Now mark a harness ready: >= 1 project AND >= 1 ready harness => shouldAutoOpen: false while preference is null
    rememberReadyHarnesses(["claude"]);
    const statusUpgraded = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(statusUpgraded.preference, null);
    assert.equal(statusUpgraded.projects.length, 1);
    assert.ok(statusUpgraded.readyHarnessCount >= 1);
    assert.equal(statusUpgraded.shouldAutoOpen, false);

    // Back to 0 ready harnesses so we can verify dismissedAt and completedAt suppress shouldAutoOpen
    rememberReadyHarnesses([]);
    const beforeState = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(beforeState.shouldAutoOpen, true);

    // 3. PUT /api/onboarding/state persists track, lastStep, skippedSteps, completedAt, dismissedAt
    const step1Save = await fetch(`${node.baseUrl}/api/onboarding/state`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ track: "solo-dev", lastStep: "harnesses", skippedSteps: ["bob-master"] }),
    });
    assert.equal(step1Save.status, 200, await step1Save.clone().text());
    const step1Body = await step1Save.json() as { preference: OnboardingStatusResponse["preference"] };
    assert.deepEqual(step1Body.preference, {
      track: "solo-dev",
      completedAt: null,
      dismissedAt: null,
      lastStep: "harnesses",
      skippedSteps: ["bob-master"],
    });

    // Still shouldAutoOpen: true when neither dismissedAt nor completedAt is set
    const midStatus = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(midStatus.shouldAutoOpen, true);
    assert.deepEqual(midStatus.preference, step1Body.preference);

    // Setting dismissedAt turns shouldAutoOpen to false and merges with prior fields
    const dismissedAt = "2027-01-01T18:00:00.000Z";
    const dismissRes = await fetch(`${node.baseUrl}/api/onboarding/state`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ dismissedAt }),
    });
    assert.equal(dismissRes.status, 200);
    const dismissBody = await dismissRes.json() as { preference: OnboardingStatusResponse["preference"] };
    assert.deepEqual(dismissBody.preference, {
      track: "solo-dev",
      completedAt: null,
      dismissedAt,
      lastStep: "harnesses",
      skippedSteps: ["bob-master"],
    });
    const afterDismiss = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(afterDismiss.shouldAutoOpen, false);

    // Clear dismissedAt and set completedAt -> shouldAutoOpen remains false
    const completedAt = "2027-01-01T18:05:00.000Z";
    const completeRes = await fetch(`${node.baseUrl}/api/onboarding/state`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ dismissedAt: null, completedAt, track: "cloud-dashboards" }),
    });
    assert.equal(completeRes.status, 200);
    const afterComplete = await (await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: admin.cookie } })).json() as OnboardingStatusResponse;
    assert.equal(afterComplete.shouldAutoOpen, false);
    assert.deepEqual(afterComplete.preference, {
      track: "cloud-dashboards",
      completedAt,
      dismissedAt: null,
      lastStep: "harnesses",
      skippedSteps: ["bob-master"],
    });

    // Reloading preferences endpoint also preserves onboarding preference
    const prefsRes = await fetch(`${node.baseUrl}/api/preferences`, { headers: { Cookie: admin.cookie } });
    assert.equal(prefsRes.status, 200);
    assert.deepEqual((await prefsRes.json() as { onboarding: unknown }).onboarding, afterComplete.preference);

    // 4. Invalid PUT /api/onboarding/state bodies return 400
    for (const badBody of [
      { unknownField: true },
      { track: "invalid-track" },
      { completedAt: "not-a-datetime" },
      { dismissedAt: "2027-99-99" },
      { lastStep: "" },
      { skippedSteps: Array.from({ length: 31 }, (_, i) => `step-${i}`) },
    ]) {
      const badRes = await fetch(`${node.baseUrl}/api/onboarding/state`, {
        method: "PUT",
        headers: admin.headers,
        body: JSON.stringify(badBody),
      });
      assert.equal(badRes.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
    }

    // 5. Non-admin member boundary checks
    const createdMember = await fetch(`${node.baseUrl}/api/users`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ username: "noam", email: "noam@example.test" }),
    });
    assert.equal(createdMember.status, 201, await createdMember.clone().text());
    const { oneTimePassword } = await createdMember.json() as { oneTimePassword: string };
    const member = await signInAndChangePassword(node.baseUrl, "noam", oneTimePassword, "member-password-1");

    const memberStatusRes = await fetch(`${node.baseUrl}/api/onboarding/status`, { headers: { Cookie: member.cookie } });
    assert.equal(memberStatusRes.status, 200, await memberStatusRes.clone().text());
    const memberRaw = await memberStatusRes.text();
    const memberStatus = JSON.parse(memberRaw) as OnboardingStatusResponse;

    assert.equal(memberStatus.isAdmin, false);
    assert.equal(memberStatus.decisionModel, null);
    assert.equal(memberStatus.guardian, null);
    assert.equal(memberStatus.cluster, null);
    assert.equal(memberStatus.bobMaster, null);
    assert.deepEqual(memberStatus.aws.profiles, []);
    assert.equal(memberStatus.aws.machineCredentialsAllowed, false);
    assert.deepEqual(memberStatus.aws.secrets, [], "member must not see admin's AWS secrets");
    assert.deepEqual(memberStatus.githubAccounts, [], "member must not see admin's GitHub secrets");
    assert.deepEqual(memberStatus.aws.policy, ACCESS_POLICY);
    assert.deepEqual(memberStatus.aws.instantPolicy, INSTANT_POLICY);
    for (const secret of [rawAwsKey, rawAwsSecret, rawOpenAiKey, rawTypesafeKey, rawGithubToken]) {
      assert.equal(memberRaw.includes(secret), false);
    }

    // Non-admin calling POST /api/onboarding/aws-test with instance-role, profile, or role based on machine creds returns 403
    for (const credentials of [
      { kind: "instance-role" },
      { kind: "profile", name: "default" },
      { kind: "role", roleArn: "arn:aws:iam::123456789012:role/TestRole", externalId: "", base: { kind: "instance-role" } },
      { kind: "role", roleArn: "arn:aws:iam::123456789012:role/TestRole", externalId: "", base: { kind: "profile", name: "default" } },
    ]) {
      const awsTestRes = await fetch(`${node.baseUrl}/api/onboarding/aws-test`, {
        method: "POST",
        headers: member.headers,
        body: JSON.stringify({ credentials }),
      });
      assert.equal(awsTestRes.status, 403, `expected 403 for member with ${JSON.stringify(credentials)}`);
      const body = await awsTestRes.json() as { error: string };
      assert.equal(body.error, "Only this machine's admin can use its AWS role or AWS CLI profiles. Choose an access key from Secrets.");
    }

    // Non-admin cannot use admin's AWS secret account ID in aws-test
    const adminAwsId = status1.aws.secrets[0].id;
    const forbiddenAccountRes = await fetch(`${node.baseUrl}/api/onboarding/aws-test`, {
      method: "POST",
      headers: member.headers,
      body: JSON.stringify({ credentials: { kind: "account", accountId: adminAwsId } }),
    });
    assert.ok(forbiddenAccountRes.status === 403 || forbiddenAccountRes.status === 404, `expected 403/404 for invisible account, got ${forbiddenAccountRes.status}`);

    // Invalid aws-test payload returns 400
    const badAwsTestRes = await fetch(`${node.baseUrl}/api/onboarding/aws-test`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ credentials: { kind: "instance-role" }, extraField: 123 }),
    });
    assert.equal(badAwsTestRes.status, 400);

    // Non-AWS secret account in aws-test returns 400
    const adminGithubId = status1.githubAccounts[0].id;
    const nonAwsAccountRes = await fetch(`${node.baseUrl}/api/onboarding/aws-test`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ credentials: { kind: "account", accountId: adminGithubId } }),
    });
    assert.equal(nonAwsAccountRes.status, 400);

    // PUT /api/preferences supports onboarding field cleanly (and clearing back to null)
    const clearedPrefsRes = await fetch(`${node.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ onboarding: null }),
    });
    assert.equal(clearedPrefsRes.status, 200);
    assert.equal((await clearedPrefsRes.json() as { onboarding: unknown }).onboarding, null);

    const badPrefsOnboarding = await fetch(`${node.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ onboarding: { track: "bogus", completedAt: null, dismissedAt: null, lastStep: null, skippedSteps: [] } }),
    });
    assert.equal(badPrefsOnboarding.status, 400);
  } finally {
    if (node) await node.close();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
