# User Onboarding & OpenAI Decisions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add first-class OpenAI Decisions (`gpt-6-luna`) support across System AI, Classifiers, Guardian, and Bob Master, and build an interactive, track-aware first-time onboarding wizard that is always reopenable from Bob's floating icon (FAB).

**Architecture:** Part 1 extends the existing decision-model pipeline (`src/classifiers/`, `src/system-ai*.ts`, `src/guardian/`, `src/bob-master/providers.ts`) so `openai-decisions` works everywhere `typesafe` and `laya` work, backed by encrypted Secrets (`OPENAI_API_KEY`). Part 2 adds per-user onboarding state in `user_preferences`, a single aggregation/action route module (`src/server/routes/onboarding.ts`), and a modular frontend dialog (`public/app/onboarding*.js` + `public/onboarding.css`) wired into app boot, Bob's floating chat header (opened by the FAB), Spotlight, and Settings.

**Tech Stack:** TypeScript (ESM, Node `node:sqlite`, Express, Zod), vanilla ES modules frontend (`public/app/*.js`), CSS custom properties (Paper UI), Node test runner (`npm run test:file`), Playwright Chromium UI tests (`test/ui/`).

**Spec:** [2027-01-01-user-onboarding-design.md](../specs/2027-01-01-user-onboarding-design.md)

## Global Constraints

- Never call `setMobileView` automatically on boot or dialog close (`.agents/knowledge/control-center-ui.md` `r-Esc2Out`). Onboarding opens as `<dialog id="onboardingDialog">` over the current view and only navigates on explicit user action.
- Always use the name **Control panel** (never "Control plane") for AWS cost monitoring (`.agents/knowledge/control-panel.md` `r-Cp8nMe`).
- Never store raw API keys, AWS secret keys, or GitHub tokens in preferences, onboarding state, logs, or `localStorage`; all credentials go through `POST /api/secrets/accounts`.
- Preserve backward compatibility for stored `systemAI` JSON (missing `openaiAccountId` defaults to `null`) and `user_preferences` rows (missing `onboarding_state` column added via `ALTER TABLE`, defaults to `null`).
- Guard all outbound non-loopback requests to `api.openai.com/v1/decisions` in `test/decision-network-guard.mjs` and `test/setup.mjs`.
- Use `npm run test:file` for all test runs and `npm run typecheck` + `npm run build` before finishing.

## Review Focus

- Existing upgraded nodes with projects and a ready harness must NOT auto-open onboarding on first login after upgrade, while still allowing manual open from Bob's FAB.
- Non-admin users on a multi-user node must never see or call admin-only onboarding endpoints (`PUT /api/system-ai`, `POST /api/clusters`, `PUT /api/bob-master/settings`) and must get a clean 4-step personal flow.
- Bob Master onboarding step must block enabling Bob Master when no decision model OR no realtime model secret is configured, and must gracefully degrade on non-macOS hosts.
- OpenAI Decisions classifier/Guardian must fail cleanly (returning `null` for classifier, throwing `GuardianModelError` for Guardian) on HTTP 429/500, timeout, malformed JSON, or out-of-range probabilities, without crashing callers.
- AWS onboarding `POST /api/onboarding/aws-test` must reject non-admin callers attempting `instance-role` or CLI `profile` credentials (403) while allowing project-scoped Secrets, and must return `ACCESS_POLICY` directly from `src/aws-costs/access.ts`.

---

### Task 1: OpenAI Decisions classifier and test network guard

**Files:**
- Create: `src/classifiers/openai-decisions.ts`
- Modify: `src/classifiers/registry.ts`
- Modify: `test/decision-network-guard.mjs`
- Modify: `test/setup.mjs`
- Test: `test/openai-decisions-classifier.test.ts`

**Interfaces:**
- Consumes: `DifficultyClassifier`, `DifficultyClassification`, `DifficultyClassifierContext` from `src/classifiers/contract.ts`; `DIFFICULTY_LEVELS`, `DIFFICULTY_RUBRIC`, `SystemOneChoice`, `SystemOneQuestion` from `src/classifiers/typesafe.ts`.
- Produces:
  - `OPENAI_DECISIONS_ENDPOINT: string` (reads `process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT || "https://api.openai.com/v1/decisions"`)
  - `OPENAI_DECISIONS_MODEL = "gpt-6-luna"`
  - `openaiDecisionsClassifier: DifficultyClassifier` (`id: "openai-decisions"`, `label: "OpenAI Decisions (gpt-6-luna)"`, `variableName: "OPENAI_API_KEY"`)
  - `classifyWithOpenAiDecisions(text: string, apiKey: string, context?: string | DifficultyClassifierContext, fetchImpl?: typeof fetch): Promise<DifficultyClassification | null>`
  - `askOpenAiDecisionsChoices(state: string, questions: Record<string, SystemOneQuestion>, apiKey: string, fetchImpl?: typeof fetch): Promise<Record<string, SystemOneChoice> | null>`
  - `askOpenAiDecisionsPredicates(state: string, questions: Record<string, string>, apiKey: string, fetchImpl?: typeof fetch, timeoutMs?: number): Promise<Record<string, number>>`

- [ ] **Step 1: Write the failing tests in `test/openai-decisions-classifier.test.ts`**

Cover:
1. `classifyWithOpenAiDecisions` with empty options sends a `score` question (`levels: DIFFICULTY_RUBRIC`, `model: "gpt-6-luna"`) to loopback server and maps highest probability / score to 1..10 `DifficultyClassification`.
2. `classifyWithOpenAiDecisions` with configured options sends a `choice` question (`choices: [{ value: "level_N", description }, ..., { value: "none", description }]`), maps `level_N` to `{ level: N, score: N, confidence }`, and maps `"none"` to `{ level: 1, score: 1, confidence, abstained: true }`.
3. `askOpenAiDecisionsChoices` maps multiple choice questions and returns `null` when any answer is missing, invalid, or out-of-catalog.
4. `askOpenAiDecisionsPredicates` sends `predicate` questions and returns `{ [name]: probability }`, throwing on HTTP error or invalid probability.
5. Error handling (Review Focus): returns `null` on missing API key, HTTP 500/429 (after 1 retry), timeout, and malformed JSON.
6. Registry includes `"openai-decisions"` in `listDifficultyClassifiers()` and `getDifficultyClassifier("openai-decisions")`.
7. Network guard blocks `fetch("https://api.openai.com/v1/decisions", ...)` in test environment.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:file test/openai-decisions-classifier.test.ts`
Expected: FAIL (module `openai-decisions.js` not found).

- [ ] **Step 3: Update `test/decision-network-guard.mjs` and `test/setup.mjs`**

In `test/decision-network-guard.mjs`: block `host === "api.openai.com" && pathname.endsWith("/v1/decisions")` and any non-loopback `JOINT_BOB_OPENAI_DECISIONS_ENDPOINT`, and `delete process.env.OPENAI_API_KEY` only if needed? Wait: keep `OPENAI_API_KEY` untouched if other tests depend on it, only guard the `/v1/decisions` path and set `process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT = http://127.0.0.1:${decisionAddress.port}/v1/decisions` in `test/setup.mjs`.

- [ ] **Step 4: Implement `src/classifiers/openai-decisions.ts` and register in `src/classifiers/registry.ts`**

Implement `classifyWithOpenAiDecisions`, `askOpenAiDecisionsChoices`, `askOpenAiDecisionsPredicates`, and `openaiDecisionsClassifier`. Retry once on 429 or 5xx (same `MAX_ATTEMPTS = 2`, `10_000ms` timeout, `120_000` char state cap). Register `openaiDecisionsClassifier` in `src/classifiers/registry.ts`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm run test:file test/openai-decisions-classifier.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/classifiers/openai-decisions.ts src/classifiers/registry.ts test/decision-network-guard.mjs test/setup.mjs test/openai-decisions-classifier.test.ts
git commit -m "feat(classifiers): add OpenAI Decisions (gpt-6-luna) classifier"
```

---

### Task 2: Wire OpenAI Decisions into System AI, Routing, Decision Callers, Guardian, and Bob Master

**Files:**
- Modify: `src/system-ai-config.ts`
- Modify: `src/system-ai.ts`
- Modify: `src/server/routes/system-ai.ts`
- Modify: `src/classifiers/conversation-routing.ts`
- Modify: `src/decision-relay-proxy.ts`
- Modify: `src/routing-decision.ts`
- Modify: `src/routing-decision-relay.ts`
- Modify: `src/guardian/rules.ts`
- Modify: `src/guardian/model.ts`
- Modify: `src/guardian/check.ts`
- Modify: `src/bob-master/providers.ts`
- Modify: `public/app/system-ai-settings.js`
- Modify: `public/app/guardian-settings.js`
- Modify: `public/app/bob-master-settings.js`
- Test: `test/openai-decisions-integration.test.ts`

**Interfaces:**
- Consumes: `askOpenAiDecisionsChoices`, `askOpenAiDecisionsPredicates`, `OPENAI_DECISIONS_ENDPOINT`, `OPENAI_DECISIONS_MODEL` from Task 1.
- Produces:
  - `export type DecisionModelId = 'typesafe' | 'laya' | 'openai-decisions'` in `src/system-ai-config.ts`
  - `systemAiSchema.shape.decision`: `{ model: DecisionModelId, typesafeAccountId: string | null, layaAccountId: string | null, openaiAccountId: string | null }` (defaults `openaiAccountId` to `null` for old rows)
  - `systemDecisionKey(model: DecisionModelId): string` in `src/system-ai.ts`
  - `GUARDIAN_MODELS = ["jev", "laya-local", "laya-remote", "openai-decisions"] as const` in `src/guardian/rules.ts`
  - `openaiDecisionsTarget(apiKey: string): GuardianModelTarget` in `src/guardian/model.ts`
  - `askDecisionChoices(model: DecisionModelId, state: string, questions: Record<string, SystemOneQuestion>, apiKey: string, fetchImpl?: typeof fetch): Promise<Record<string, SystemOneChoice> | null>` in `src/classifiers/conversation-routing.ts`

- [ ] **Step 1: Write failing integration tests in `test/openai-decisions-integration.test.ts`**

Cover:
1. Backward compatibility: parsing a stored `systemAI` JSON without `openaiAccountId` succeeds with `openaiAccountId: null`.
2. Saving `PUT /api/system-ai` with `decision.model = "openai-decisions"` and `openaiAccountId` pointing to a saved Secret containing `OPENAI_API_KEY` persists and reports ready in `GET /api/system-ai`.
3. `systemDecisionKey("openai-decisions")` resolves selected secret, auto-resolves single `OPENAI_API_KEY` secret, and throws a clear message when zero or multiple accounts exist without selection.
4. `classifyForRouting("openai-decisions", ...)` calls loopback `/v1/decisions` and returns classification.
5. `routeAssistantMessage({ classifierId: "openai-decisions", ... })` routes `"continue"` / `"new"` / `"recall"` via loopback `/v1/decisions`.
6. Guardian with `model: "openai-decisions"` calls `askGuardianModel(openaiDecisionsTarget(...), ...)` via loopback `/v1/decisions` `predicate` and returns probabilities; rejects invalid/failed responses with `GuardianModelError`.
7. `src/bob-master/providers.ts` resolves `openai-decisions` key from saved `secretAccountId` or System AI's `openaiAccountId` without needing `process.env.OPENAI_API_KEY`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:file test/openai-decisions-integration.test.ts`
Expected: FAIL on Zod enum / missing `openaiAccountId` / missing `openaiDecisionsTarget`.

- [ ] **Step 3: Update System AI config, key resolver, and route**

- `src/system-ai-config.ts`: export `DecisionModelId`, extend `decision.model` enum, add `openaiAccountId: profile.default(null)` in schema and `openaiAccountId: null` in `systemAiDefaults()`.
- `src/system-ai.ts`: support `'openai-decisions'` using variable name `'OPENAI_API_KEY'` and `choice.openaiAccountId`.
- `src/server/routes/system-ai.ts`: validate `openaiAccountId` against `OPENAI_API_KEY` in `PUT /api/system-ai`.

- [ ] **Step 4: Update routing, decision proxy, conversation routing, and callers**

- Widen `"typesafe" | "laya"` to `DecisionModelId` in `src/decision-relay-proxy.ts`, `src/routing-decision.ts`, `src/routing-decision-relay.ts`, `src/classifiers/conversation-routing.ts`, and any TypeScript call sites (`src/server/conversation-digest-runner.ts`, `src/server/automation-plan-ai.ts`, `src/server/closeout-models.ts`, `src/server/model-allocation.ts`, `src/assistant-teams/app-routing.ts`, `src/assistant-teams/decisions.ts`, `src/auto-respond-nudge.ts`, `src/browser-login-ai.ts`, `src/browser-profile-cleanup-ai.ts`).
- Dispatch `openai-decisions` in `routeAssistantMessage` and `askDecisionChoices` (or extend `SystemOneTarget` with optional `protocol?: "systemone" | "openai-decisions"` so `askSystemOneChoices` seamlessly supports both without rewriting every caller). Choosing `protocol?: "systemone" | "openai-decisions"` on `SystemOneTarget` is the smallest, cleanest change.

- [ ] **Step 5: Update Guardian and Bob Master**

- `src/guardian/rules.ts`: add `"openai-decisions"` to `GUARDIAN_MODELS` and `guardianRelayPolicySchema`.
- `src/guardian/model.ts`: add `protocol?: "systemone" | "openai-decisions"` to `GuardianModelTarget`, add `openaiDecisionsTarget(apiKey)`, and branch inside `askOnce` to use `askOpenAiDecisionsPredicates` when `protocol === "openai-decisions"`.
- `src/guardian/check.ts`: handle `group.model === "openai-decisions"` in `modelRoute` using `systemDecisionKey("openai-decisions")`.
- `src/bob-master/providers.ts`: let `credential()` resolve `openai-decisions` from `config.secretAccountId` (via `bobDecisionSecretVariable` / `systemSecretVariable`), then System AI `systemDecisionKey("openai-decisions")`, then fallback `process.env.OPENAI_API_KEY`.

- [ ] **Step 6: Update Settings UI (`public/app/system-ai-settings.js`, `public/app/guardian-settings.js`, `public/app/bob-master-settings.js`)**

- `public/app/system-ai-settings.js`: add `['openai-decisions', 'OpenAI Decisions (gpt-6-luna)']` to Decision model select and add `OpenAI secret account` select (`system-ai-openai-account`, filtering for `OPENAI_API_KEY`).
- `public/app/guardian-settings.js`: add `"openai-decisions"` option to Guardian model selector.
- `public/app/bob-master-settings.js`: show secret account picker for `openai-decisions` (`OPENAI_API_KEY`), matching `jev`.

- [ ] **Step 7: Run tests and typecheck**

Run: `npm run typecheck && npm run test:file -- test/openai-decisions-classifier.test.ts test/openai-decisions-integration.test.ts`
Expected: PASS and zero TypeScript errors.

- [ ] **Step 8: Commit**

```bash
git add src/ public/app/system-ai-settings.js public/app/guardian-settings.js public/app/bob-master-settings.js test/openai-decisions-integration.test.ts
git commit -m "feat(decision-model): wire OpenAI Decisions into System AI, Guardian and Bob Master"
```

---

### Task 3: Onboarding persistence and backend API (`/api/onboarding/*`)

**Files:**
- Modify: `src/preferences.ts`
- Modify: `src/server/routes/preferences.ts`
- Create: `src/server/routes/onboarding.ts`
- Modify: `src/server.ts` (register `./server/routes/onboarding.js`)
- Test: `test/onboarding-api.test.ts`

**Interfaces:**
- Consumes: `listHarnesses`, `listProviderProfiles`, `listSubscriptionPools`, `systemAiSettings`, `systemDecisionKey`, `layaStatus`, `getGuardianSettings`, `ACCESS_POLICY`, `INSTANT_POLICY`, `testAccess`, `machineProfiles`, `listSecretAccounts`, `listWorkspaces`, `listProjects`, `aidlcSettings`, `getClusterNode`, `clusterV2Database`, `servingSettings`, `multiUserEnabled`, `listNtfyServices`.
- Produces:
  - `OnboardingPreference` type and `onboarding: OnboardingPreference | null` field on `UserPreferences` in `src/preferences.ts`
  - `GET /api/onboarding/status` -> `{ shouldAutoOpen, isAdmin, platform, nodeName, nodeUrl, preference, harnesses, decisionModel, guardian, pools, aws, cluster, workspaces, projects, githubAccounts, aidlc, bobMaster, notifications }`
  - `PUT /api/onboarding/state` -> validates partial `{ track, lastStep, skippedSteps, completedAt, dismissedAt }` and returns updated `preference`
  - `POST /api/onboarding/aws-test` -> validates `{ credentials, region, bill }`, enforces admin check for `instance-role` / `profile` (Review Focus), runs `testAccess()`, returns `AccessResult`

- [ ] **Step 1: Write failing server tests in `test/onboarding-api.test.ts`**

Cover:
1. Fresh admin user with 0 projects gets `shouldAutoOpen: true` from `GET /api/onboarding/status`, plus `aws.policy` equal to `ACCESS_POLICY`, `aws.instantPolicy` equal to `INSTANT_POLICY`, `decisionModel.laya` hardware status, and `platform: process.platform`.
2. Existing user with at least one project and one ready harness gets `shouldAutoOpen: false` even when `onboarding_state` is null (Review Focus: upgraded existing users are not ambushed).
3. `PUT /api/onboarding/state` persists `track`, `lastStep`, `skippedSteps`, `completedAt`, `dismissedAt`; after `dismissedAt` or `completedAt` is set, `shouldAutoOpen` becomes `false`.
4. Non-admin user receives `isAdmin: false` and `GET /api/onboarding/status` omits admin-only secret lists/cluster internals; `POST /api/onboarding/aws-test` with `{ kind: "instance-role" }` returns 403 for non-admin (Review Focus).
5. Invalid `PUT /api/onboarding/state` body (unknown field or invalid track) returns 400.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:file test/onboarding-api.test.ts`
Expected: FAIL (404 on `/api/onboarding/status`).

- [ ] **Step 3: Add `onboarding_state` column and helpers in `src/preferences.ts`**

Add `OnboardingPreference` interface, `ALTER TABLE user_preferences ADD COLUMN onboarding_state TEXT` migration in `preferencesDatabase()`, normalize helper, and include `onboarding` in `getUserPreferences` / `updateUserPreferences`.

- [ ] **Step 4: Implement `src/server/routes/onboarding.ts` and register in `src/server.ts`**

Implement `GET /api/onboarding/status`, `PUT /api/onboarding/state`, and `POST /api/onboarding/aws-test`. Keep secret handling metadata-only (IDs, labels, variable names, never values). Register `import "./server/routes/onboarding.js";` in `src/server.ts` after auth middleware.

- [ ] **Step 5: Run tests and typecheck**

Run: `npm run typecheck && npm run test:file test/onboarding-api.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/preferences.ts src/server/routes/preferences.ts src/server/routes/onboarding.ts src/server.ts test/onboarding-api.test.ts
git commit -m "feat(onboarding): add onboarding preference storage and status/test API"
```

---

### Task 4: Onboarding dialog shell, styling, Bob FAB entry point, and auto-open wiring

**Files:**
- Create: `public/onboarding.css`
- Create: `public/app/onboarding.js`
- Create: `public/app/onboarding-steps-core.js` (Step 1 Harness + Track/Quick start, Step 6 Workspace/Project/Git, Step 9 Meet Bob & First Question)
- Create: `public/app/onboarding-steps-features.js` (Step 2 Decision model + Guardian, Step 3 Pools, Step 4 AWS Monitoring, Step 5 Team/Cluster, Step 7 AI-DLC, Step 8 Bob Master)
- Modify: `public/index.html` (link `onboarding.css`, add `<dialog id="onboardingDialog" data-testid="onboarding-dialog">`)
- Modify: `public/app/bob-page.js` (add `#onboardingDialog` to `BOB_DIALOGS` or keep Bob reachable; add "Setup guide" button in Bob's floating chat header opened by FAB + pulse hint helper)
- Modify: `public/app/control-chat.js` (empty-state Bob welcome explaining Bob + Setup guide button)
- Modify: `public/app/auth.js` (check `shouldAutoOpen` after `app-signed-in` and open onboarding dialog without calling `setMobileView`)
- Modify: `public/app/spotlight.js` (add "Setup guide / Onboarding" command)
- Modify: `public/app/settings.js` (add "Open setup guide" button in Settings)

**Interfaces:**
- Consumes: `GET /api/onboarding/status`, `PUT /api/onboarding/state`, `POST /api/onboarding/aws-test`, plus existing endpoints (`/api/provider-profiles*`, `/api/secrets/accounts`, `/api/secrets/github-ssh-key`, `/api/system-ai`, `/api/guardian`, `/api/guardian/laya/install`, `/api/clusters`, `/api/clusters/:id/invitations`, `/api/clusters/join`, `/api/workspaces`, `/api/projects`, `/api/aws-costs`, `/api/aidlc/settings`, `/api/projects/:id/aidlc/apply`, `/api/bob-master/settings`).
- Produces:
  - `openOnboarding(options?: { step?: string; force?: boolean }): Promise<void>` exported from `public/app/onboarding.js`
  - `maybeOpenOnboardingOnBoot(): Promise<void>` exported from `public/app/onboarding.js`
  - `updateBobOnboardingBadge(remainingCount: number): void` exported from `public/app/bob-page.js`

- [ ] **Step 1: Add `<dialog id="onboardingDialog">` and `public/onboarding.css` stylesheet link to `public/index.html`**

Keep dialog markup minimal (shell container, header with title + close button, two-column layout: left step rail `<nav>` + right step content `<main>` + footer with Back / Skip / Quick start / Primary action).

- [ ] **Step 2: Create `public/onboarding.css`**

Style the modal dialog cleanly using existing Paper CSS variables (`--paper`, `--surface`, `--ink`, `--muted`, `--border`, `--accent`), responsive on desktop and mobile (`max-width: 920px`), card grids for tracks/decision models/AWS credential options, copyable JSON `<pre>` block, status pills (Ready / Optional / Required), and a subtle FAB callout highlight animation (`.bob-fab-highlight`).

- [ ] **Step 3: Implement `public/app/onboarding-steps-core.js`**

Implement renderers for:
1. `renderHarnessStep(ctx)`:
   - Intro explaining Joint Bob + Bob ("Ask Bob anytime about the app or what you want to do, and reopen this setup guide from Bob's icon in the corner").
   - Live harness cards (Claude, Codex, Pi, Kiro, Antigravity) showing ready status, inline "Add profile & sign in" form calling `/api/provider-profiles` + `/api/provider-profiles/:id/login` (with live status polling & code/URL display), and refresh button.
   - Track selector cards (`Solo developer`, `Team / multiple people`, `Dashboards & Cloud monitor`) + prominent **Quick start** action once at least one harness is ready.
2. `renderWorkspaceStep(ctx)`:
   - Workspace picker or inline create (`POST /api/workspaces`).
   - Project create or local folder import (`POST /api/projects`), plus a 1-click "Cloud Monitoring project" option if AWS was configured in Step 4 (automatically saves initial AWS Control panel board via `POST /api/aws-costs`).
   - Optional Git section (expanded for dev tracks, collapsed `<details>` for non-dev): save GitHub token (`GH_TOKEN`) or generate SSH key (`POST /api/secrets/github-ssh-key` + display copyable public key) into `POST /api/secrets/accounts` (`provider: "github"`), plus optional repo URL.
3. `renderReadyStep(ctx)`:
   - Optional Notifications row (browser notification permission toggle + links to ntfy/Telegram/Relay settings).
   - **Meet Bob** card explaining Bob answers questions about Joint Bob and tasks, and showing Bob's icon with explicit note: *"Reopen this Setup guide anytime from Bob's icon in the bottom corner."*
   - **Ask your first question** composer with track-tailored starter prompt chips; submitting saves `completedAt`, closes dialog, selects the created project, and starts the conversation (or opens Control panel if they chose that CTA).

- [ ] **Step 4: Implement `public/app/onboarding-steps-features.js`**

Implement renderers for:
1. `renderDecisionModelStep(ctx)`:
   - Clear badge: "Recommended (optional for chats, required for Bob Master)".
   - Three provider cards:
     - **TypeSafe Jev** with `<a href="https://typesafe.ai" target="_blank" rel="noopener">typesafe.ai</a>`, key input (`TYPESAFE_AI_API_KEY`) or existing secret selector -> creates secret if new + `PUT /api/system-ai`.
     - **OpenAI Decisions (`gpt-6-luna`)** with `<a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com</a>`, key input (`OPENAI_API_KEY`) or existing secret selector -> creates secret if new + `PUT /api/system-ai` (`model: "openai-decisions"`).
     - **Laya (Open Source)**: reads `ctx.status.decisionModel.laya`; if `allowed`, renders one-click **Install locally** (`POST /api/guardian/laya/install` + polling `GET /api/guardian/laya`) and **Use remote Laya URL** option; if not `allowed`, shows hardware reason and remote URL input.
   - Checkbox "Enable Guardian safety defaults" (calls `PUT /api/guardian` with `enabled: true` and matching model).
2. `renderPoolsStep(ctx)`:
   - Shows signed-in profiles, lets user create a pool inline (`POST /api/provider-profiles/pools`) with name + selected profiles + failover order, or skip.
3. `renderAwsStep(ctx)`:
   - Toggle/choice: "Set up AWS monitoring now" vs "Skip for now".
   - Credential method selector with **IAM Role (Recommended)** selected first:
     - `instance-role`: explains installing Joint Bob where an IAM role is attached (EC2 / host), plus optional cross-account Role ARN + External ID.
     - `account` (IAM Access Key Secret): inline form (`Label`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`) saved directly via `POST /api/secrets/accounts` (`provider: "aws"`), or pick an existing AWS secret.
     - `profile`: shown if `aws.profiles.length > 0`.
   - Lists required credentials for the chosen mode, shows copyable `ACCESS_POLICY` JSON (`Copy JSON` button) and collapsible `INSTANT_POLICY` JSON, and provides **Test access** (`POST /api/onboarding/aws-test`) displaying per-source status.
   - Mentions OpenAI org admin-key monitoring is also available in Control panel.
4. `renderClusterStep(ctx)`:
   - Asks if using with multiple people or multiple machines.
   - Explicit callout: *"Works over VPN, Tailscale, a public HTTPS domain, or Joint Bob Relay."*
   - Inline **Create cluster** (`POST /api/clusters`) -> immediately offers **Create & copy invite link** (`POST /api/clusters/:id/invitations`), inline **Join cluster** (`POST /api/clusters/join`), and note pointing to `Settings -> Users` for single shared server.
5. `renderAidlcStep(ctx)`:
   - Explains AI-DLC briefly; one-click **Enable AI-DLC** saves defaults (`PUT /api/aidlc/settings`) and marks project setup (or opens AI-DLC wizard for the created project).
6. `renderBobMasterStep(ctx)`:
   - On non-macOS (`platform !== "darwin"`): shows Mac-only companion explanation and Skip.
   - On macOS: enforces **Decision model is required** (green check if configured, else inline warning + jump/mini-form to set Jev/OpenAI Decisions/Laya) and **Realtime model is required** (OpenAI Realtime `gpt-realtime-2.1` or Google Realtime `gemini-4-live` / `gemini-3.8-live` with inline secret creation or picker -> saves via `PUT /api/bob-master/settings`), plus macOS Accessibility & Screen Recording permissions note.

- [ ] **Step 5: Implement `public/app/onboarding.js` orchestrator and wire Bob FAB, boot, Spotlight, and Settings**

- `public/app/onboarding.js`: manages `<dialog id="onboardingDialog">`, step rail filtering (`isAdmin`, chosen `track`), step navigation, Quick start jump, Dismiss/Complete persistence via `PUT /api/onboarding/state`, and FAB highlight pulse on close.
- `public/app/bob-page.js`: add **"Setup guide"** button (`data-testid="bob-open-onboarding-button"`) in Bob's floating chat header (opened by clicking Bob's FAB `#openControlCenterButton`) with remaining-steps badge; clicking calls `openOnboarding({ force: true })`.
- `public/app/control-chat.js`: render a friendly welcome hint when Bob's chat is empty explaining Bob + button to open Setup guide.
- `public/app/auth.js`: after `app-signed-in` (when no deep-link action is active), call `maybeOpenOnboardingOnBoot()`. Never call `setMobileView`.
- `public/app/spotlight.js`: add `"Setup guide"` / `"Onboarding"` action calling `openOnboarding({ force: true })`.
- `public/app/settings.js`: add a `"Run setup guide"` button in Settings sidebar footer.

- [ ] **Step 6: Verify build and import integrity**

Run: `npm run typecheck && npm run build`
Expected: PASS, zero unresolved imports under `public/`.

- [ ] **Step 7: Commit**

```bash
git add public/onboarding.css public/app/onboarding.js public/app/onboarding-steps-core.js public/app/onboarding-steps-features.js public/index.html public/app/bob-page.js public/app/control-chat.js public/app/auth.js public/app/spotlight.js public/app/settings.js
git commit -m "feat(onboarding): add first-run onboarding wizard and Bob FAB re-entry"
```

---

### Task 5: End-to-end UI tests and full verification

**Files:**
- Create: `test/ui/ui-onboarding.test.ts`

**Interfaces:**
- Consumes: `launchChrome` from `test/ui/launch-chrome.ts`, seeded test node helpers from `test/dev-nodes.ts`.

- [ ] **Step 1: Write Playwright browser journey tests in `test/ui/ui-onboarding.test.ts`**

Cover:
1. Fresh node with 0 projects auto-opens `#onboardingDialog` after login without leaving the current view (`r-Esc2Out` preserved).
2. Quick start path: with a ready harness fixture, picking a track and clicking Quick start jumps to Workspace & First Project, creates workspace + project, shows Meet Bob callout mentioning Bob's FAB icon, and completes onboarding.
3. Full feature step checks:
   - Decision model step shows TypeSafe Jev (with `https://typesafe.ai` link), OpenAI Decisions (`gpt-6-luna`), and Laya (open source); saving an OpenAI key selects `openai-decisions` in System AI.
   - AWS Monitoring step recommends IAM Role, displays copyable `ACCESS_POLICY` JSON, and allows creating an AWS Secret inline.
   - Cluster step explains VPN, Tailscale, public domain, and Relay, and creates a cluster + invite link inline.
   - Bob Master step (tested via mocked darwin status or on macOS) blocks enabling without both decision model and realtime model.
4. Re-entry from Bob's FAB: after completing/dismissing onboarding and reloading, onboarding does NOT auto-open; clicking Bob's FAB (`[data-testid="projects-open-control-center-button"]`) and clicking `[data-testid="bob-open-onboarding-button"]` reopens `#onboardingDialog` at any point.
5. Non-admin user sees only personal steps (no System AI Decision model, no Cluster creation, no Bob Master).

- [ ] **Step 2: Run UI tests, server tests, and release smoke checks**

Run:
```bash
npm run typecheck
npm run test:file -- test/openai-decisions-classifier.test.ts test/openai-decisions-integration.test.ts test/onboarding-api.test.ts
npm run test:file test/ui/ui-onboarding.test.ts
npm run test:ci
```
Expected: ALL PASS.

- [ ] **Step 3: Commit**

```bash
git add test/ui/ui-onboarding.test.ts
git commit -m "test(onboarding): add UI journey tests for onboarding and Bob FAB re-entry"
```
