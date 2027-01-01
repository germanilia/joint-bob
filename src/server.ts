import { configureNetworkDefaults, trustSystemAuthorities } from "./network-defaults.js";
import { installServiceLogging } from "./logging.js";
configureNetworkDefaults();
trustSystemAuthorities();
import { registerStoredSecretsForLogging } from "./secrets.js";
// Composition root. Route modules register on the shared Express app when they
// load, so they are imported here in the original registration order: the /api
// auth gate in routes/core must run before every protected route.
import { failUnobservedConversationWorkAfterRestart, retireUnreachableConversationWorkAfterRestart } from "./conversation-work.js";
import { openMergeTransactionCount, recoverMergeTransactions } from "./merge-journal.js";
import { getProject } from "./store.js";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { resolveDataDirectory } from "./data-directory.js";
import { describeNodeDatabase } from "./node-database.js";
import { fileURLToPath } from "node:url";
import { flushHubDeliveries, pullFromHubs } from "./server/cluster-hubs.js";
import { inBackground, outsideBackground } from "./peer-presence.js";
import { refreshSharedCommands } from "./server/saved-commands.js";
import { syncSharedWorkspaces } from "./server/shared-workspaces.js";
import { placeConversationsWith } from "./session-listing-revisions.js";
import { ensureConversationRecordSchema } from "./conversation-records.js";
import { clusterV2Database } from "./cluster-v2-store.js";
import { announceReturn, resumeDeliveriesOnReturn } from "./server/peer-return.js";
import { runReplicationHousekeeping } from "./server/replication-housekeeping.js";
import { removeAllDeletedTranscripts } from "./server/deleted-transcripts.js";
import { flushSuccessionNotices } from "./server/succession.js";
import { flushOwnerTransferNotices } from "./server/project-owner-transfer.js";
import { measureOperation } from "./server/performance-diagnostics.js";
import { flushReplicationOutbox, flushRoutingConfigDeliveries, initializeStartupReadiness, pushRuntimeLeaseSnapshots, reconcileManagedAgentResources, reapInactiveConversations, sweepRuntimeLeases, sweepStaleConversations } from "./server/maintenance.js";
import { runSyncCheck } from "./server/sync-check.js";
import { loadErrorWebhookDefault } from "./error-webhook.js";
import { getSettings } from "./settings.js";
import { applyTempDirectory } from "./temp-directory.js";
import { installBackendErrorCapture } from "./server/error-capture.js";
import { flushPushSubscriptionOutbox } from "./server/push-flush.js";
import { syncNtfyServiceShares } from "./server/ntfy-share.js";
import { scheduleGitSourceUpdateChecks, syncGitResourceShares } from "./server/git-resources.js";
import { scheduleProjectGitSync } from "./server/project-git-sync.js";
import { flushV2ClusterAdministration } from "./server/cluster-manager.js";
import { flushSharedTranscripts, sharedTranscriptFlushActive } from "./server/shared-transcripts.js";
import { flushBudgetPolicies } from "./server/budgets.js";
import { flushAccountReplication, flushBlockNotices, syncLocalAccountIds } from "./server/account-sync.js";
import { getClusterNode } from "./cluster.js";
import { reconcileUpdateJobs, startUpdateScheduler } from "./updater.js";
import { activateManagedHarnesses, loadHarnessVersions, startHarnessUpdateScheduler } from "./harness-updater.js";
import { configurePiSdkSwitch } from "./pi-sdk-switch.js";
import { prepareForUpdate } from "./server/realtime.js";
import { harnessSessionBusy, harnessSessions } from "./server/harness-sessions.js";
import { app, clusterWorkAllowed, flags, port, server } from "./server/state.js";
import { browserRuntime, closeBrowserRuntime } from "./server/browser.js";
import { reconcileAssistantRecoveryReceipts, recoverPendingUpdateRuns } from "./server/update-recovery-runs.js";
import { recoverInterruptedTurns } from "./update-recovery.js";
import { wakePersistedQueues } from "./server/conversation-prompt.js";
import { relayRuntimeInstance, startRelay, stopRelay } from "./relay/index.js";
import "./server/schemas.js";
import "./server/http-auth.js";
import "./server/projects.js";
import "./server/realtime.js";
import { startSessionWatchers } from "./server/chat.js";
import "./server/chat-socket.js";
import "./server/maintenance.js";
import "./server/routes/core.js";
import "./server/routes/cluster-v2.js";
import "./server/routes/cluster-agent-policy.js";
import "./server/routes/node-blocks.js";
import "./server/routes/budgets.js";
import "./server/routes/roaming.js";
import "./server/routes/users.js";
import "./server/routes/cluster-manager.js";
import "./server/routes/twins.js";
import "./server/routes/machine-links.js";
import "./server/routes/sharing.js";
import "./server/routes/resource-policy.js";
import "./server/routes/project-owner-transfer.js";
import "./server/routes/preferences.js";
import "./server/routes/onboarding.js";
import "./server/routes/provider-profiles.js";
import { startDeliveryAlerts } from "./server/delivery-alerts.js";
import "./server/routes/automation-tags.js";
import "./server/routes/automation-executions.js";
import "./server/routes/routing.js";
import "./server/routes/model-allocation.js";
import "./server/routes/cluster.js";
import "./server/routes/platform.js";
import { reopenMasterAfterUpdate } from "./server/routes/bob-master.js";
import "./server/routes/error-publication.js";
import "./server/routes/system-ai.js";
import "./server/routes/secrets.js";
import "./server/routes/ec2-nodes.js";
import "./server/routes/browser.js";
import "./server/routes/background-tasks.js";
import { scheduleWaits } from "./server/conversation-waits.js";
import "./server/routes/projects.js";
import "./server/routes/resources.js";
import "./server/routes/quick-notes.js";
import "./server/routes/control-center.js";
import "./server/routes/control-center-bob.js";
import "./server/routes/control-center-automations.js";
import "./server/routes/control-center-dashboards.js";
import "./server/routes/control-center-memory.js";
import "./server/routes/control-center-triggers.js";
import "./server/routes/control-center-assistants.js";
import "./server/routes/control-center-moves.js";
import "./server/routes/control-center-clusters.js";
import "./server/routes/control-center-telegram.js";
import "./server/routes/personal-assistants.js";
import "./server/routes/assistant-resources.js";
import "./server/routes/assistant-setup.js";
import "./server/control-center-assistant-create.js";
import "./server/routes/assistant-telegram.js";
import "./server/routes/social.js";
import "./server/routes/assistant-teams.js";
import "./server/routes/team-hub.js";
import "./server/routes/assistant-team-telegram.js";
import "./server/routes/assistant-team-reports.js";
import "./server/automation-team-reports.js";
import "./server/automation-plan-ai.js";
import { cleanupAbandonedByTheWayConversations } from "./server/routes/sessions.js";
import { sweepConversationRetention } from "./server/conversation-retention.js";
import "./server/routes/retention.js";
import { sweepWorktrees } from "./server/worktree-cleanup.js";
import { scheduleWorkspaceCleanup } from "./server/workspace-cleanup.js";
import { startCronScheduler } from "./server/cron.js";
import { recoverAutoResponders } from "./server/auto-respond-recovery.js";
import { recoverWebhookRuns } from "./server/automation-recovery.js";
import { resumeQueuedWebhookRuns } from "./server/webhooks.js";
import { startConversationDigests } from "./server/conversation-digest-runner.js";
import { startKnowledgePruneScheduler } from "./server/knowledge-cleanup.js";
import { startConversationCloseoutScheduler } from "./server/conversation-closeout.js";
import { startQuickNoteScheduler } from "./server/quick-note-dispatch.js";
import { resumeTransferredAutomationCleanup, startAutomaticPlans } from "./server/routes/automations.js";
import "./server/routes/worktrees.js";
import "./server/routes/workspace-cleanup.js";
import "./server/routes/project-files.js";
import "./server/routes/git-review.js";
import "./server/routes/conversation-digest.js";
import "./server/routes/project-knowledge.js";
import "./server/routes/learning.js";
import "./server/routes/conversation-chat.js";
import "./server/routes/agent-instructions.js";
import "./server/routes/search.js";
import "./server/routes/usage.js";
import "./server/routes/dashboards.js";
import "./server/routes/aws-costs.js";
import { startAwsCosts } from "./server/aws-costs.js";
import { refreshSharedDashboards } from "./server/dashboard-sharing.js";
import "./server/routes/relay.js";
import "./server/routes/guardian.js";
import "./file-sync/admin-routes.js";
import "./file-sync/routes.js";
import "./server/routes/webhooks.js";
import "./server/routes/aidlc.js";
import "./server/routes/aidlc-assessment.js";
import "./server/routes/aidlc-progress.js";
import "./server/routes/aidlc-workspace.js";
import { answerRouteError } from "./server/routes/updates.js";
import "./server/routes/not-found.js";
import { closeManagedMcpClients } from "./server/routes/managed-mcp.js";
import { runnableHere, migrateRetiredModels } from "./model-migration.js";
import { routingPolicyDatabase } from "./routing-policy.js";
export { app, createApp, server } from "./server/state.js";

// Last, so that it covers every route. This cannot depend on the import order: a route module that waits for
// a top-level await registers its routes after the modules that do not.
app.use(answerRouteError);
startSessionWatchers();

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installServiceLogging();
  loadErrorWebhookDefault();
  registerStoredSecretsForLogging();
  installBackendErrorCapture();
  // JOINT_BOB_DATABASE_URL is read here, at start; an unreachable PostgreSQL stops the node before it serves anything.
  console.log(`Node database: ${describeNodeDatabase(resolveDataDirectory())}`);
  // The temporary files folder chosen in Settings applies to this process and to everything it starts.
  try { applyTempDirectory(getSettings().projects.tempPath); } catch (error) { console.warn("The temporary files folder set in Settings cannot be used; the system's is used instead", error); }
  // Playwright installs signal handlers of its own. Explicitly finish node shutdown
  // after closing Chrome rather than leaving the HTTP server alive after SIGTERM.
  let stopping = false;
  // Loaded once cluster work starts; the shutdown and the 2 s pass reach it only if it was.
  let fileSync: Promise<typeof import("./file-sync/index.js")> | undefined;
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close();
    stopRelay();
    const timeout = setTimeout(() => process.exit(0), 8000); timeout.unref();
    const stopFileSync = fileSync?.then((module) => module.stopFileSync()).catch(error => console.warn("File sync shutdown failed", error));
    void Promise.allSettled([closeBrowserRuntime().catch(error => console.warn("Browser shutdown failed", error)), stopFileSync, closeManagedMcpClients().catch(() => console.warn("MCP shutdown failed"))]).finally(() => process.exit(0));
  });
  flags.startupReady = false;
  flags.startupError = undefined;
  failUnobservedConversationWorkAfterRestart();
  // Interrupted worktree merge transactions roll back before the node accepts any traffic.
  const recoverMerges = async (): Promise<void> => {
    await recoverMergeTransactions(async (projectId) => {
      const project = await getProject(projectId);
      return project ? await realpath(project.path) : null;
    });
  };
  openMergeTransactionCount().then((count) => {
    if (count > 0) console.log(`Recovering ${count} interrupted merge transaction(s) before accepting traffic`);
  }).catch(() => undefined);
  recoverMerges()
    .then(async () => {
      await recoverInterruptedTurns();
      await cleanupAbandonedByTheWayConversations();
      const retired = await retireUnreachableConversationWorkAfterRestart();
      if (retired) console.log(`Retired ${retired} agent run(s) whose dashboard did not survive the restart`);
    })
    // Account ids derive from the node id, so it exists before anyone can sign in.
    .then(async () => { await getClusterNode(); await syncLocalAccountIds(); })
    .then(() => {
  activateManagedHarnesses();
  // A release that retired a model restarted us: move the saved choices over. Turns are covered meanwhile (current-models.ts).
  void runnableHere()
    .then((knows) => {
      const moved = migrateRetiredModels(routingPolicyDatabase(), knows);
      if (moved) console.log(`Moved ${moved} saved model choice(s) off retired models`);
    })
    .catch((error) => console.error("Saved model choices could not be moved off retired models", error));
  const bindHost = process.env.JOINT_BOB_BIND_HOST || "0.0.0.0";
  server.listen(port, bindHost, () => {
    const address = server.address();
    const listeningPort = typeof address === "object" && address ? address.port : port;
    console.log(`Joint Bob listening on http://${bindHost}:${listeningPort}`);
    void browserRuntime().ready().catch(error => console.warn("Browser profile recovery failed", error));
    reconcileUpdateJobs();
    startDeliveryAlerts();
    startAwsCosts();
    startUpdateScheduler();
    startHarnessUpdateScheduler();
    startKnowledgePruneScheduler();
    startConversationCloseoutScheduler();
    void loadHarnessVersions().catch((error) => console.warn("Harness versions could not be read", error));
    // An installed node runs a newly installed Pi harness after restarting, once nothing is running.
    if (/^[0-9a-f]{40}$/i.test(process.env.JOINT_BOB_RELEASE ?? "")) configurePiSdkSwitch({
      idle: () => !flags.updatePreparing && ![...harnessSessions.values()].some(harnessSessionBusy),
      restart: async () => { await prepareForUpdate(); process.exit(0); },
    });
    void reconcileAssistantRecoveryReceipts().then(() => import('./assistant-teams/assignments.js')).then(({ startTeamWork }) => startTeamWork()).catch(error => console.error('Team work recovery failed', error));
    void import('./server/team-notices.js').then(({ startTeamNotices }) => startTeamNotices()).catch(error => console.error('Team notices failed to start', error));
    void import('./server/team-follows.js').then(({ watchLocalTeamFollows }) => watchLocalTeamFollows()).catch(error => console.error('Team follows failed to start', error));
    void recoverAutoResponders().catch(error => console.error("Auto reply recovery failed", error));
    void recoverWebhookRuns().then(resumeQueuedWebhookRuns).catch(error => console.error("Webhook run recovery failed", error));
    void wakePersistedQueues().catch(error => console.error("Saved conversation queue recovery failed", error));
    void resumeTransferredAutomationCleanup().catch(error => console.error("Transferred automation cleanup recovery failed", error));
    void startCronScheduler().catch(error => console.error("Scheduled task recovery failed; scheduler not started", error));
    startAutomaticPlans();
    startConversationDigests();
    void startQuickNoteScheduler().catch(error => console.error("Quick note recovery failed; scheduler not started", error));
    // Relays connect out at once: a machine without a direct URL is reachable only through them.
    void startRelay().catch(error => console.error("Relay startup failed", error));
    // A cluster manager that was off when this machine's address changed gets it now; each relay that connects tries again.
    void import("./server/cluster-v2.js").then(({ publishStaleNodeDescriptor }) => publishStaleNodeDescriptor())
      .catch(error => console.warn("Publishing this machine's address failed", error));
    // A change to one conversation marks its own project's list, not every project's (session-listing-revisions.ts).
    void clusterV2Database().then((db) => {
      ensureConversationRecordSchema(db);
      const placed = db.prepare("SELECT DISTINCT project_id FROM conversation_records WHERE engine=? AND session_id=?");
      // A logical conversation id is its first segment's session id, or the conversation_id its later segments carry.
      const placedById = db.prepare("SELECT DISTINCT project_id FROM conversation_records WHERE conversation_id=? OR session_id=?");
      placeConversationsWith(
        (engine, sessionId) => (placed.all(engine, sessionId) as Array<{ project_id: string }>).map((row) => row.project_id),
        (conversationId) => (placedById.all(conversationId, conversationId) as Array<{ project_id: string }>).map((row) => row.project_id),
      );
    }).catch((error) => console.warn("Conversations cannot be placed in their projects; every change will reload every list", error));
    // Cluster work waits for startup reconciliation: run alongside it, it kept a restarting
    // node too busy to become ready within its release health check.
    // Each pass is timed under its own name (cluster.flush.*), so scripts/perf-report.mjs shows
    // which of them costs time; these run every two seconds and are where background cost hides.
    const flush = (name: string, run: () => Promise<unknown>, failure: string): void => {
      measureOperation(`cluster.flush.${name}`, run).catch((error) => console.warn(failure, error));
    };
    const flushClusterWork = (): void => {
      flush("administration", flushV2ClusterAdministration, "V2 cluster administration flush failed");
      if (!sharedTranscriptFlushActive()) flush("transcripts", flushSharedTranscripts, "Shared transcript flush failed");
      flush("replication", flushReplicationOutbox, "Replication flush failed");
      flush("hubs", flushHubDeliveries, "Hub delivery failed");
      flush("succession", flushSuccessionNotices, "Succession notice delivery failed");
      flush("owner_transfers", flushOwnerTransferNotices, "Ownership transfer notice delivery failed");
      flush("runtime_leases", pushRuntimeLeaseSnapshots, "Runtime lease push failed");
      flush("routing", flushRoutingConfigDeliveries, "Routing configuration flush failed");
      flush("budgets", flushBudgetPolicies, "Budget policy delivery failed");
      flush("blocks", flushBlockNotices, "Block notice delivery failed");
      flush("accounts", flushAccountReplication, "Account delivery failed");
      flush("profiles", () => import("./server/roaming.js").then(({ flushProfiles, sendSignInNotices }) => Promise.all([flushProfiles(), sendSignInNotices()])), "Profile delivery failed");
      flush("push_subscriptions", flushPushSubscriptionOutbox, "Push subscription flush failed");
    };
    let clusterStarted = false;
    const runClusterWork = (): void => {
      if (!clusterWorkAllowed()) return;
      if (!clusterStarted) {
        clusterStarted = true;
        resumeDeliveriesOnReturn();
        // Tells every peer this machine is back and catches up from them, hubs included.
        announceReturn(false).catch((error) => console.warn("Announcing this machine's return failed", error));
        // Helper turns don't survive a restart; the asks they were answering here end now.
        import("./assistant-collaboration/ask.js").then(({ failInterruptedAsks }) => failInterruptedAsks()).catch((error) => console.warn("Ending asks the restart cut off failed", error));
        removeAllDeletedTranscripts().catch((error) => console.warn("Removing deleted conversation transcripts failed", error));
        refreshSharedCommands().catch((error) => console.warn("Command sync failed", error));
        syncSharedWorkspaces().catch((error) => console.warn("Shared workspace sync failed", error));
        syncNtfyServiceShares().catch((error) => console.warn("ntfy service share sync failed", error));
        syncGitResourceShares().catch((error) => console.warn("Repository share sync failed", error));
        // Its loops are long-lived, so it must not inherit this pass's background context (peer-presence.ts).
        outsideBackground(() => {
          fileSync = import("./file-sync/index.js");
          fileSync.then(({ startFileSync }) => startFileSync()).catch((error) => console.warn("File sync startup failed", error));
        });
      }
      flushClusterWork();
    };
    // A release that fails its health check can roll back. Keep interrupted turns pending until startup succeeds.
    const checkStartupReadiness = (): void => {
      void initializeStartupReadiness().then(async (becameReady) => {
        if (!becameReady) return;
        reopenMasterAfterUpdate(listeningPort);
        scheduleWaits();
        inBackground(runClusterWork);
        await recoverPendingUpdateRuns();
        // A returning node pulls the dashboards it missed while away; afterwards change notices keep it current.
        await inBackground(refreshSharedDashboards);
      }).catch((error) => console.warn("Startup recovery failed", error));
    };
    checkStartupReadiness();
    setInterval(() => { if (clusterWorkAllowed()) inBackground(() => pullFromHubs()).catch((error) => console.warn("Hub pull failed", error)); }, 60_000).unref();
    setInterval(() => reapInactiveConversations().catch((error) => console.warn("Inactive conversation reap failed", error)), 60_000).unref();
    setInterval(() => sweepStaleConversations().catch((error) => console.warn("Stale conversation sweep failed", error)), 60_000).unref();
    setInterval(() => void runSyncCheck(), 5 * 60_000).unref();
    // First run comes a quarter hour after start, clear of the release health check.
    setInterval(() => { if (clusterWorkAllowed()) inBackground(() => runReplicationHousekeeping()).catch((error) => console.warn("Replication housekeeping failed", error)); }, 15 * 60_000).unref();
    setInterval(() => inBackground(() => reconcileManagedAgentResources()).catch((error) => console.warn("Agent resource reconciliation failed", error)), 30_000).unref();
    setInterval(() => { if (clusterWorkAllowed()) inBackground(refreshSharedCommands).catch((error) => console.warn("Command sync failed", error)); }, 30_000).unref();
    // Git repositories cannot announce new commits, so their remotes are asked every six hours.
    scheduleGitSourceUpdateChecks();
    scheduleProjectGitSync(() => flags.startupReady);
    // Empty drafts go an hour after their last activity; the first sweep waits out the release health check.
    const sweepRetention = (): void => { sweepConversationRetention().catch((error) => console.warn("Conversation retention sweep failed", error)); };
    setTimeout(sweepRetention, 5 * 60_000).unref();
    setInterval(sweepRetention, 60 * 60_000).unref();
    // Finished background tasks leave a log and a row each; they go after three days.
    const sweepTasks = (): void => { import("./server/conversation-delete.js").then(({ sweepFinishedTasks }) => sweepFinishedTasks()).catch((error) => console.warn("Finished task sweep failed", error)); };
    setTimeout(sweepTasks, 10 * 60_000).unref();
    setInterval(sweepTasks, 60 * 60_000).unref();
    // Verified finish reconciliation is separate from inactivity cleanup.
    const sweepWorktreeFolders = (): void => { sweepWorktrees().catch((error) => console.warn("Worktree sweep failed", error)); };
    setTimeout(sweepWorktreeFolders, 5 * 60_000).unref();
    setInterval(sweepWorktreeFolders, 30 * 60_000).unref();
    scheduleWorkspaceCleanup(() => flags.startupReady);
    // The Mac's service logs (launchd's StandardOutPath/StandardErrorPath) are trimmed hourly.
    const trimLogs = (): void => { import("./server/service-logs.js").then(({ trimServiceLogs }) => trimServiceLogs(path.join(resolveDataDirectory(), "logs"))).catch((error) => console.warn("Service log trim failed", error)); };
    setTimeout(trimLogs, 60_000).unref();
    setInterval(trimLogs, 60 * 60_000).unref();
    // Timers do not run while a machine sleeps. A tick this late means it slept: its view of
    // its peers is stale and they have stopped sending to it, so it says it is back.
    let lastTick = Date.now();
    setInterval(() => {
      const now = Date.now(), slept = now - lastTick > 30_000;
      lastTick = now;
      checkStartupReadiness();
      sweepRuntimeLeases();
      // A relay out of reach (its VPN is down) is tried rarely; a wake or a new network address tries it now.
      relayRuntimeInstance()?.networkTick(slept);
      if (slept && clusterStarted && clusterWorkAllowed()) announceReturn(true).catch((error) => console.warn("Announcing this machine's return failed", error));
      // Re-derives the shared folders only when a trigger bumped file_sync_revision.
      void fileSync?.then(({ fileSyncTick }) => fileSyncTick()).catch(() => undefined);
      inBackground(runClusterWork);
    }, 2_000).unref();
  });
  })
    .catch((error) => {
      // Fail closed: a node that cannot settle its merge transactions must not
      // accept mutating traffic (TICKET-MERGE-PLAN.md §8).
      console.error("Merge transaction recovery failed; refusing to start", error);
      process.exit(1);
    });
}
