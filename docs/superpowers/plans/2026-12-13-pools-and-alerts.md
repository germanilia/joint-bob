# Pools and alerts implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep scheduled and webhook deliveries moving across provider failures and detect missing reports through chat acceptance.

**Architecture:** Resolve a shared execution policy on the authorized node. Persist attempts, retry decisions, report progress and alert episodes on the relevant owner. Drive recovery, probes and channel delivery from Joint Bob's server.

**Tech Stack:** TypeScript, Node 24, SQLite, Zod, Express, existing JavaScript UI and node:test.

**Spec:** [Approved design](../specs/2026-12-13-pools-and-alerts-design.md)

## Global constraints

One integrated change set. No external scripts, services, new dependencies or real account tests. Use existing ownership, permissions, credentials and replication. Keep explicit Stop durable. Resume an old pause only with evidence the corresponding failed or interrupted turn caused it. Alert on ambiguous legacy pauses. Never replay known or uncertain writes. Use Telegram API receipts automatically.

## Review focus

- A legacy peer updating the pool must not erase a newer ordered list.
- Two automations sharing a pool must retain independent overrides and retry budgets.
- Stop during backoff must cancel the outstanding retry.
- A restart after a partial multipart send must not duplicate an accepted part.
- A lost callback between execution completion and team handoff must remain detectable.

---

For each task run `npm run test:file -- test/<name>.test.ts` with each named suite before and after implementation. Verify the new assertions fail for the intended missing behavior, then pass. Keep deltas in this worktree for one verified integration.

### 1. Store and resolve ordered preferences

- [ ] Extend `test/subscription-pools.test.ts` and `test/subscription-pools-cluster.test.ts`. Assert migration yields current selection then legacy fallback once, two models from one provider retain order, and an older peer preserves a new list.
- [ ] Run both suites and verify failure.
- [ ] In `src/provider-profiles/pools.ts` define PreferredModel with provider, modelId and optional reasoning, persist preferred_models and read legacy fallbackModels for one release. In `src/provider-profiles/pool-sharing.ts`, `src/server/routes/cluster-v2.ts` and `src/server/routes/provider-profiles.ts` carry the list through sync, validation and Pi sign-in warnings. Preserve node-local profile restrictions.
- [ ] Rerun both suites and check migration twice.

### 2. Route attempts and remember health

- [ ] Extend `test/subscription-pools-execution.test.ts` and `test/background-subscription-pools.test.ts`. Assert Z.ai 1308 reset at 16:00 Beijing maps to 08:00 UTC, 1302 waits three times, Stop cancels waits, medium maps to a supported GLM level, whitespace alone fails and tool-only work survives. Simulate Pi to Claude, Kiro and Antigravity with fresh sessions and incompatible partial work.
- [ ] Run both suites red.
- [ ] Extend classifyPoolAttemptFailure in `src/provider-profiles/pool-execution.ts`. Add `src/provider-profiles/pool-health.ts` for durable per-profile and per-model deadlines, probe claims and outcomes. Use one-hour configurable cooldown, jittered 20/60/180 second waits and ten-minute isolated probes. Register maintenance in `src/server.ts`.
- [ ] In `src/server/harness-chat.ts`, `src/server/background-turn.ts`, `src/server/update-recovery-runs.ts` and `src/dashboards/agent-turn.ts` resolve ordered candidates, bind the destination session and callbacks, apply nearestReasoning, and record attempts. Preserve original input before start and require supported continuation after start. Capture terminal events and thrown errors.
- [ ] Rerun both suites plus `test/update-recovery-pool.test.ts`.

### 3. Share routing settings

- [ ] Extend `test/assistant-team-pool.test.ts`, `test/webhook-pool-assignment.test.ts` and `test/pool-automation.test.ts`. Assert independent overrides on two jobs sharing a pool, constrained Auto, inherited defaults and rejection of unauthorized assignments.
- [ ] Run these suites red.
- [ ] Implement effective selection in `src/server/automation-profile.ts` using explicit turn or job, conversation, assistant, project, workspace and cluster precedence. Keep mandatory cluster restrictions. Carry providerPoolId and preferredModels through `src/personal-assistants.ts`, `src/assistant-teams/runtime.ts`, `src/cron.ts`, `src/webhooks.ts`, `src/conversation-auto-respond.ts`, `src/prompt-queue.ts`, matching server routes and execution contexts. Persist scope defaults through authorized scope settings. Export resolved configuration through `src/server/routes/automations.ts`.
- [ ] Rerun all three suites and compare exported settings with recorded attempts.

### 4. Recover deliveries and queues

- [ ] Add `test/delivery-recovery.test.ts`. Assert at most two automation reruns across restarts, zero after uncertain writes, one normal item retry, next item proceeds, and Stop survives. Cover legacy pauses with and without attributable failure evidence.
- [ ] Run the suite red.
- [ ] Persist request identity, retry count and write risk in `src/automation-executions.ts` and `src/prompt-queue.ts`. Mark risk before tool dispatch. Coordinate retry claims in `src/server/automation-recovery.ts`, `src/server/cron.ts` and `src/server/webhooks.ts` before cleanup and final reporting. Preserve original trigger data and scope.
- [ ] Update queue control, replication and drain in `src/server/harness-chat.ts`, `src/server/conversation-prompt.ts` and `src/server/update-recovery-runs.ts`. Preserve safety authorization checks. Record pause reason and timestamp.
- [ ] Rerun with `test/automation-executions.test.ts` and `test/prompt-queue-settings.test.ts`.

### 5. Track report delivery

- [ ] Extend `test/team-reports.test.ts` and `test/automation-execution-report.test.ts`. Simulate lost completion callback, empty Chief twice, bypass, missing current answer and restart between accepted message parts.
- [ ] Run both suites red.
- [ ] In `src/server/automation-team-reports.ts` persist one report per logical request with original answer and destinations. Reconcile missed handoffs on startup. In `src/assistant-teams/reports.ts`, `src/assistant-teams/assignments.ts` and `src/assistant-teams/delivery.ts` track work, answer, dispatch and all receipts. Retry empty once on next model then send original text through the same outbox. Support direct bypass and preserve uncertain sends.
- [ ] Rerun both suites and assert no placeholder reaches chat.

### 6. Deliver alarms independently

- [ ] Add `test/delivery-alerts.test.ts` with fake clocks and channel transports. Assert all eight conditions at threshold boundaries, queue exhaustion and unavailable profiles, one opening and resolution across restart, independent recipients, and operation during total model outage.
- [ ] Run the suite red.
- [ ] Create `src/server/delivery-alerts.ts` for event and minute checks, persistent first-failure keys and per-channel delivery. Register `src/server/routes/alerts.ts` in `src/server.ts`. Use existing team Telegram connection, `src/ntfy-publish.ts` and in-app notifications. Apply the approved condition table and sanitize diagnostics.
- [ ] Rerun and verify one channel failure leaves others working.

### 7. Editor and visibility

- [ ] Add `test/ui/ui-pools-alerts.test.ts` for order editing, inherited source, bypass warning, health, run and transcript details, queue reason, alerts and JSON export. Verify isolated UI harness prerequisites in TESTING.md and run red.
- [ ] Build the shared control in `public/app/provider-profile-picker.js`. Integrate with `provider-profiles.js`, `automation-editor.js`, `auto-respond.js`, `control-assistants.js`, `control-team-agents.js`, `conversation-details.js`, `project-forms.js`, `workspaces.js` and `cluster-policy.js` in that directory. Add Alerts through `settings-page.js`. Render recorded choices and retries in `automation-run.js` and `chat-transcript.js`.
- [ ] Rerun UI suite, check phone layout and verify no credentials appear in exports.

### 8. Integrate

- [ ] Run `npm run typecheck`, `npm run build`, relevant test suites and an isolated end-to-end delivery with synthetic providers and chat receipts. Check reviewer findings against the approved design.
- [ ] Integrate only task changes through the worktree CLI with a real verification command. Preserve unrelated project edits. If local reconciliation remains blocked use the documented PR merge path.
