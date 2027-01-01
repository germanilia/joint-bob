import { z } from "zod";
import { multiUserEnabled } from "../../account-runtime.js";
import { aidlcSettings } from "../../aidlc/settings.js";
import type { AuthSession } from "../../auth.js";
import { ACCESS_POLICY, testAccess } from "../../aws-costs/access.js";
import { baseOf, credentialSourceSchema, machineProfiles } from "../../aws-costs/credentials.js";
import { INSTANT_POLICY } from "../../aws-costs/instant.js";
import { regionSchema } from "../../aws-costs/regions.js";
import { listBoards } from "../../aws-costs/store.js";
import { masterSettings } from "../../bob-master/core.js";
import { masterJevAccounts, masterOpenAiDecisionAccounts } from "../../bob-master/providers.js";
import { getClusterNode } from "../../cluster.js";
import { getSharingCluster, listSharingClusterMembers, listSharingMemberships } from "../../cluster-sharing-policy.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { layaStatus } from "../../guardian/laya.js";
import { getGuardianSettings } from "../../guardian/settings.js";
import { knownReadyHarnesses } from "../../harness-readiness.js";
import { getHarnessRuntime, listHarnesses } from "../../harnesses.js";
import { NotFoundError } from "../../not-found.js";
import { listNtfyServices } from "../../ntfy.js";
import { getUserPreferences, updateUserPreferences, type OnboardingPreference } from "../../preferences.js";
import { clusterPoolServesEngine } from "../../provider-profiles/pool-sharing.js";
import { listSubscriptionPools } from "../../provider-profiles/pools.js";
import { listProviderProfiles } from "../../provider-profiles/store.js";
import { servingSettings } from "../../relay/store.js";
import { awsAccountCredentials, googleRealtimeAccounts, listSecretAccounts, realtimeAccounts, systemSecretAccounts } from "../../secrets.js";
import { listProjects, listWorkspaces } from "../../store.js";
import { systemDecisionKey } from "../../system-ai.js";
import { systemAiSettings } from "../../system-ai-config.js";
import { isNodeAdmin } from "../admin.js";
import { awsCostDatabase } from "../aws-cost-database.js";
import { sendError } from "../http-auth.js";
import { onboardingStatePatchSchema } from "../schemas.js";
import { app } from "../state.js";

const READINESS_MAX_AGE_MS = 10 * 60_000;

const awsTestSchema = z.object({
  credentials: credentialSourceSchema,
  region: regionSchema.nullable().default(null),
  bill: z.boolean().default(true),
}).strict();

function emptyOnboardingPreference(): OnboardingPreference {
  return {
    track: null,
    completedAt: null,
    dismissedAt: null,
    lastStep: null,
    skippedSteps: [],
  };
}

function profilesCountForHarness(profiles: Array<{ provider: string }>, harnessId: string): number {
  return profiles.filter((profile) => harnessId === "pi"
    ? profile.provider === "pi" || profile.provider === "openai-codex"
    : profile.provider === harnessId).length;
}

app.get("/api/onboarding/status", async (request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession | undefined;
    if (!session) { sendError(response, 401, "Unauthorized"); return; }

    const admin = isNodeAdmin(session);
    const forceCheck = request.query.check === "1";
    const [node, v2Db, workspaces, projects, visibleSecrets, awsDb] = await Promise.all([
      getClusterNode(),
      clusterV2Database(),
      listWorkspaces(),
      listProjects(),
      listSecretAccounts(),
      awsCostDatabase(),
    ]);

    const preference = getUserPreferences(session.userId).onboarding;
    const allProfiles = listProviderProfiles(session.accountId);
    const profiles = allProfiles.map(({ id, label, provider }) => ({ id, label, provider }));
    const pools = listSubscriptionPools(session.accountId).map((pool) => ({
      id: pool.id,
      name: pool.name,
      memberCount: pool.members.length,
    }));

    const cached = forceCheck ? undefined : knownReadyHarnesses();
    const useCache = cached !== undefined && Date.now() - cached.at <= READINESS_MAX_AGE_MS;
    const cachedReadySet = useCache ? new Set(cached.ready) : undefined;

    const harnesses = await Promise.all(listHarnesses().map(async (harness) => {
      const profilesCount = profilesCountForHarness(allProfiles, harness.id);
      if (cachedReadySet?.has(harness.id)) {
        return { id: harness.id, label: harness.label, installed: true, ready: true, profilesCount };
      }
      if (!harness.runtime) {
        return { id: harness.id, label: harness.label, installed: false, ready: false, profilesCount };
      }
      const runtime = await getHarnessRuntime(harness.id);
      const installed = (await runtime.readiness(process.cwd()).catch(() => ["Unavailable"])).length === 0;
      if (!installed) {
        return { id: harness.id, label: harness.label, installed: false, ready: false, profilesCount };
      }
      if (cachedReadySet) {
        const ready = clusterPoolServesEngine(v2Db, node.id, harness.id);
        return { id: harness.id, label: harness.label, installed: true, ready, profilesCount };
      }
      const signInProblems = await runtime.signInProblems().catch(() => ["Unavailable"]);
      const ready = signInProblems.length === 0 || clusterPoolServesEngine(v2Db, node.id, harness.id);
      return { id: harness.id, label: harness.label, installed: true, ready, profilesCount };
    }));

    const readyHarnessCount = harnesses.filter((harness) => harness.ready).length;
    const shouldAutoOpen = preference?.completedAt == null
      && preference?.dismissedAt == null
      && (readyHarnessCount === 0 || projects.length === 0);

    const visibleProjectIds = new Set(projects.map((project) => project.id));
    const monitoredProjectCount = listBoards(awsDb).filter((board) => visibleProjectIds.has(board.projectId)).length;

    let decisionModel = null;
    let guardian = null;
    let cluster = null;
    let bobMaster = null;

    if (admin) {
      const sysAi = systemAiSettings();
      const guardianSettings = getGuardianSettings();
      const laya = await layaStatus();
      let decisionReady = true;
      let statusMessage = "System decision credential is available on this machine.";
      try {
        systemDecisionKey(sysAi.decision.model);
        if (sysAi.decision.model === "laya" && !guardianSettings.layaUrl && !laya.installed) {
          decisionReady = false;
          statusMessage = "Laya is not installed on this machine and no remote Laya server address is configured.";
        }
      } catch (error) {
        decisionReady = false;
        statusMessage = error instanceof Error ? error.message : String(error);
      }

      const sysSecrets = systemSecretAccounts();
      const systemSecretsFor = (variableName: "TYPESAFE_AI_API_KEY" | "LAYA_API_KEY" | "OPENAI_API_KEY") =>
        sysSecrets
          .filter((account) => account.variables.some((variable) => variable.name === variableName && variable.kind === "value" && variable.configured))
          .map(({ id, label }) => ({ id, label }));

      decisionModel = {
        model: sysAi.decision.model,
        ready: decisionReady,
        statusMessage,
        typesafeAccountId: sysAi.decision.typesafeAccountId,
        layaAccountId: sysAi.decision.layaAccountId,
        openaiAccountId: sysAi.decision.openaiAccountId,
        layaUrl: guardianSettings.layaUrl,
        laya,
        secrets: {
          typesafe: systemSecretsFor("TYPESAFE_AI_API_KEY"),
          laya: systemSecretsFor("LAYA_API_KEY"),
          openai: systemSecretsFor("OPENAI_API_KEY"),
        },
      };

      guardian = {
        enabled: guardianSettings.enabled,
        model: guardianSettings.model,
      };

      const clusters = listSharingMemberships(v2Db, node.id).flatMap((membership) => {
        const state = getSharingCluster(v2Db, membership.clusterId);
        if (state.closed) return [];
        return [{ id: state.id, name: state.name, memberCount: listSharingClusterMembers(v2Db, state.id).length }];
      });
      cluster = {
        clusters,
        relayServing: servingSettings(v2Db).enabled,
        multiUserEnabled: multiUserEnabled(),
      };

      const master = masterSettings();
      const rtAccounts = realtimeAccounts();
      const googleRtAccounts = googleRealtimeAccounts();
      bobMaster = {
        supported: process.platform === "darwin",
        configured: master.planner.provider !== "local" || master.decision.provider !== "local",
        decisionReady: master.decision.provider !== "local" || masterJevAccounts().length > 0 || masterOpenAiDecisionAccounts().length > 0,
        realtimeReady: rtAccounts.length > 0 || googleRtAccounts.length > 0,
        realtimeAccounts: rtAccounts,
        googleRealtimeAccounts: googleRtAccounts,
      };
    }

    const aidlc = aidlcSettings();

    response.json({
      shouldAutoOpen,
      isAdmin: admin,
      platform: process.platform,
      node: { id: node.id, name: node.name, url: node.url },
      preference,
      harnesses,
      readyHarnessCount,
      profiles,
      pools,
      decisionModel,
      guardian,
      aws: {
        policy: ACCESS_POLICY,
        instantPolicy: INSTANT_POLICY,
        profiles: admin ? await machineProfiles() : [],
        machineCredentialsAllowed: admin,
        secrets: visibleSecrets
          .filter((account) => account.provider === "aws" && !account.websiteOrigin)
          .map(({ id, label }) => ({ id, label })),
        monitoredProjectCount,
      },
      cluster,
      workspaces: workspaces.map((workspace) => ({ id: workspace.id, name: workspace.label })),
      projects: projects.map((project) => ({ id: project.id, name: project.name, type: project.type })),
      githubAccounts: visibleSecrets
        .filter((account) => account.provider === "github" && !account.websiteOrigin)
        .map(({ id, label }) => ({ id, label })),
      aidlc: {
        configured: Boolean(aidlc.model || aidlc.defaults),
      },
      bobMaster,
      notifications: {
        ntfyCount: listNtfyServices().length,
      },
    });
  } catch (error) {
    next(error);
  }
});

app.put("/api/onboarding/state", (request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession | undefined;
    if (!session) { sendError(response, 401, "Unauthorized"); return; }

    const input = onboardingStatePatchSchema.parse(request.body);
    const existing = getUserPreferences(session.userId).onboarding ?? emptyOnboardingPreference();
    const merged: OnboardingPreference = {
      track: input.track !== undefined ? input.track : existing.track,
      completedAt: input.completedAt !== undefined ? input.completedAt : existing.completedAt,
      dismissedAt: input.dismissedAt !== undefined ? input.dismissedAt : existing.dismissedAt,
      lastStep: input.lastStep !== undefined ? input.lastStep : existing.lastStep,
      skippedSteps: input.skippedSteps !== undefined ? input.skippedSteps : existing.skippedSteps,
    };
    const updated = updateUserPreferences(session.userId, { onboarding: merged });
    response.json({ preference: updated.onboarding });
  } catch (error) {
    if (error instanceof z.ZodError) {
      sendError(response, 400, error.issues.map((issue) => issue.message).join(", "));
      return;
    }
    next(error);
  }
});

app.post("/api/onboarding/aws-test", async (request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession | undefined;
    if (!session) { sendError(response, 401, "Unauthorized"); return; }

    const input = awsTestSchema.parse(request.body);
    const base = baseOf(input.credentials);
    if (base.kind !== "account" && !isNodeAdmin(session)) {
      sendError(response, 403, "Only this machine's admin can use its AWS role or AWS CLI profiles. Choose an access key from Secrets.");
      return;
    }
    if (base.kind === "account") {
      try {
        awsAccountCredentials(base.accountId);
      } catch (error) {
        if (error instanceof NotFoundError) {
          sendError(response, 404, "The selected AWS secret account was not found or is not accessible.");
          return;
        }
        sendError(response, 400, error instanceof Error ? error.message : "Invalid AWS secret account");
        return;
      }
    }
    try {
      const result = await testAccess(input.credentials, input.region, input.bill);
      response.json(result);
    } catch (error) {
      sendError(response, 400, `These credentials do not work: ${error instanceof Error ? error.message : String(error)}`);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      sendError(response, 400, error.issues.map((issue) => issue.message).join(", "));
      return;
    }
    next(error);
  }
});
