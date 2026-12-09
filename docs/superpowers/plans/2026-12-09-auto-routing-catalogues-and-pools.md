# Auto routing catalogues and pools implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Check off steps as they pass.

**Goal:** Let Bob Auto compare the models it can actually run across Pi, Claude, Kiro, and Antigravity, and let schedules and webhooks use Auto within a selected pool.

**Architecture:** Build candidates from the live catalogues of the credentials a turn is allowed to use. Filter superseded versions and rank by published evidence and that execution route's billing. Carry automation scope with the queued turn, then use the existing harness switch and pool execution paths.

**Tech stack:** TypeScript, Node test runner, SQLite, existing ACP and Pi model discovery, plain JS automation editor.

**Spec:** The conversation review and the user's clarification on 2026-12-09. Auto may use subscriptions and metered API credentials. Subscription runs are unmetered. Prefer a suitable subscription over a suitable paid API route. An available newer version replaces its older sibling in Auto, not in a saved manual pick. Auto with an explicit pool stays in that pool.

## Constraints

- Discover availability under the actual execution identity. No signed-out picker placeholders, other users' credentials, or newly enabled providers. Remove stale model allowlists, not authorization or deliberate harness restrictions such as Pi excluding Claude.
- Keep Full Auto across harnesses and named-harness Auto within that harness. Existing-conversation automations stay on the target conversation's harness. New-conversation automations may use Full Auto within the selected pool.
- A pool that can't run an eligible model fails visibly. Neither classifier failure nor a missing sign-in permits a machine default or another pool to take over. Keep the existing required cluster pool rules.
- Do not assign benchmark numbers to unmeasured models. Use verified equivalent aliases and concrete IDs only. Keep Kiro's provider `auto` distinct from Bob Auto.
- Preserve existing pinned models and effort, command tasks, personal-assistant targets, and auto-reply settings. Maintain compatibility with stored automations and queued prompts without a routing scope.

## Review focus

| Case | Owning task |
| --- | --- |
| Kiro has Opus 5.5 and Opus 4.8, or only Opus 4.8 | 1: test dotted and dashed siblings, and only-available fallback |
| Claude `opus` resolves to the same release as its concrete ID; an older pinned ID is also listed | 1: test alias equivalence without equating releases |
| The same model has a subscription route and an API route | 1 and 2: compare credential billing, keep the authorized routes distinct |
| A pool or named harness has a limited catalogue and the classifier is unavailable | 3: stay within the boundary or fail; no other credentials used |
| A fresh scheduled or webhook run changes harness at start | 3: history and completion refer to the actual conversation |

### 1. Rank available models by version, evidence, and billing

**Files:** `src/routing-policy.ts`, `src/retired-models.ts`, `src/routing-defaults.json`, Claude catalogue metadata in `src/harnesses/claude/models.ts`, `test/automatic-model-pool.test.ts`, `test/routing-defaults.test.ts`.

- [ ] Add failing cases to `test/automatic-model-pool.test.ts`. Model the screenshot with `auto`, `claude-opus-4.8`, `claude-opus-5.5`, `claude-sonnet-5.5`, and `claude-haiku-5.5`. With both Opus releases listed, only 5.5 is eligible; test 4.8 alone when the harness advertises it and no explicit retirement rule rules it out. At low difficulty a suitable Sonnet or Haiku can still win. Kiro `auto` cannot outrank a concrete eligible model simply because the CLI lists it first. Add Claude concrete/alias equivalence and a fixture with a costly published API price on a subscription route. Assert that price does not affect subscription ranking and that a suitable API route remains eligible when no adequate subscription exists.
- [ ] Run `npm run test:file -- test/automatic-model-pool.test.ts test/routing-defaults.test.ts`. Confirm the new assertions fail against the old ordering.
- [ ] Update `rankAutomaticModels(defaults, level, available, current)` to use a candidate's runtime billing (`subscription` or `api`) and verified resolved identity where supplied. Keep exact runnable IDs when dispatching. Resolve latest per known family and tier across the scoped candidate set using numeric version components. Keep explicit policy exclusions, but remove hardcoded version gates that contradict live family selection. Preserve the current model only as a tie-break among eligible options. Apply the score threshold first; among adequate options put subscriptions first and use token price only for API routes. When no scored option meets the threshold, prefer stronger evidence; leave unscored options eligible. Add known catalogue evidence for Kiro Claude 5.5 variants by matching the same release in the existing cited data. For Amazon Ergo, Grok, DeepSeek, MiniMax, GLM, Qwen, and newer provider IDs, add scores only when a verified source identifies the exact release. The live catalogue, not a public model list, decides availability.
- [ ] Re-run the focused tests plus `test/claude-default-model.test.ts`, `test/kiro-model-discovery.test.ts`, and `test/retired-models.test.ts`. Confirm saved and explicit selections still work as before.

### 2. Discover authorized subscription and metered routes

**Files:** `src/server/harness-chat.ts`, `src/pi-service.ts`, `src/server/subscription-model-catalog.ts`, `test/chat-subscription-routing.test.ts`, catalogue fixtures.

- [ ] Add tests for catalogue discovery under the actual selected credential. Pi's configured API-key provider must be offered and marked `api`; Pi Codex and the Z.ai coding-plan endpoint must be marked `subscription`. An unconfigured API provider, a signed-out native placeholder, and a model available only to another identity must be absent. Verify Kiro, Claude and Antigravity candidates stay on their actual native sign-in. Exercise duplicates with different pool members and different billing, never using one member's advertised model to select another member.
- [ ] Run `npm run test:file -- test/chat-subscription-routing.test.ts test/automatic-model-pool.test.ts`. Confirm the API-only candidate is missing before the change.
- [ ] Replace Auto's subscription-only Pi loader with a loader using the same models and credential types as Pi execution. Classify billing from the credential and endpoint that will run the model, not the brand or the marketing API price. Let native catalogue loaders provide the same metadata for their authorized runtime paths. Keep account, workspace, project and pool checks at discovery and execution. When merging offers for a model, group only members that can run the same model under the same billing category.
- [ ] Re-run the focused tests and `test/background-subscription-pools.test.ts`. Confirm the selected credential is the same one execution uses.

### 3. Save and execute Auto plus a selected automation pool

**Files:** `public/app/automation-run.js`, `src/server/routes/automations.ts`, `src/cron.ts`, `src/webhooks.ts`, `src/server/cron.ts`, `src/server/webhooks.ts`, `src/server/conversation-prompt.ts`, `src/server/harness-chat.ts`, `src/prompt-queue.ts`, `test/automation-subscription-routing.test.ts`, `test/webhook-pool-assignment.test.ts`, `test/ui/ui-automation-profile.test.ts`.

- [ ] Test schedule and webhook round-trips for `providerPoolId`, an optional `routingScope` of `harness` or `all`, and null model/effort. Test a pool containing only Kiro with the machine default set to Pi: a new Full Auto run must pick Kiro, and its history must open the actual conversation. Test harness Auto on an existing conversation, the explicit manual choice still winning, and a no-candidate pool failure without use of the machine account. Cover classifier failure with an eligible same-pool choice and with no eligible choice. In the editor test, select a pool, choose Bob Auto, save, reopen, and verify both values.
- [ ] Run `npm run test:file -- test/automation-subscription-routing.test.ts test/webhook-pool-assignment.test.ts` and the isolated UI test. Confirm the current editor forces a model and the current dispatch treats a selected pool as pinned.
- [ ] Add a Bob Auto model option for a selected pool and persist explicit scope separately from the bootstrap `engine`. Keep manual picks in `model` and `reasoning`. Use the pool catalogue to choose a supported bootstrap harness for a fresh Full Auto run. Forward scope through the signed queue attachment and apply it only to that run, not the target conversation's saved routing mode. A specified pool must match every candidate's selected pool, including after required cluster-pool resolution. Do not set `pinned` solely because a pool ID exists; do keep explicit pins. When routing cannot classify, retain the current model only if eligible in that scope, otherwise pick an eligible baseline candidate from that pool or fail. Use the actual post-routing harness in run history and completion.
- [ ] Re-run the server and editor checks, plus `test/automatic-model-pool.test.ts` and `test/subscription-pools-execution.test.ts`. Verify synthetic accounts, disposable HOME/data, loopback, and browser cleanup per `TESTING.md` before running UI tests.

### Integration

- [ ] Run `npm run typecheck`, the focused tests above, and the repository test suite. Record any failures rather than claiming they passed. Do not send paid validation prompts or describe fixture coverage as live provider verification.
- [ ] Review the worktree diff, then use the Joint Bob worktree `merge` command with real verification. Do not edit the shared project checkout for this task.
