# Bob Floating Personal Assistant Implementation Plan

> **For agentic workers:** Execute task-by-task with TDD and real verification. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Turn the floating Bob chat window into a fast, accurate personal assistant that operates every accessible part of Joint Bob using a decision model to select flows and a realtime/LLM operator to run them, answers live status and conversation requests via a configurable LLM, remembers preferences and learned flows, and exposes all configuration inside Bob's floating window.

**Architecture:** Reuse Bob Master's unified provider stack (`src/bob-master/providers.ts`, `realtime.ts`, `google-realtime.ts`, `connections.ts`) with per-account permission scoping, store the four role model configs (`decisionModel`, `uiModel`, `assistantModel`, `memoryModel`) node-locally outside cluster sync, add a Joint Bob UI flow engine (built-in + encrypted per-account learned flows) and upgraded DOM hands (`public/app/bob-hands.js`), expand live status collection across all Joint Bob subsystems, and expose a compact 3-section settings/memory/flows drawer directly inside `#controlChat` in floating mode.

**Tech Stack:** TypeScript (Node.js, Express, `node:sqlite`, Zod, WebSocket), vanilla ES modules + CSS (`public/app/*.js`, `public/*.css`), Node test runner (`npm run test:file`), Playwright (`test/ui/*.test.ts`).

**Spec:** [2026-12-24-bob-ui-assistant-design.md](file:///Users/iliagerman/JointBob/worktrees/IOfATtRL0L/cb8819a6-ef91-40db-9522-03abda0d79d0/docs/superpowers/specs/2026-12-24-bob-ui-assistant-design.md)

## Global Constraints

- `r-Esc2Out`: Automatic background code never calls `setMobileView` away from `"control"`; explicit user-requested UI actions may navigate.
- `r-bmAgain`, `r-bmAloud`, `r-bmForms`: Realtime calls use typed tool schemas, silence-based timeout with single retry, and Gemini Live speech cutoff.
- `r-bmLearn`, `r-bmReuse`: Learned UI flows are stored encrypted locally on the node per account, never committed to git, stop before dangerous actions, and degrade gracefully to the UI operator model.
- Non-admin authorization: Non-admin accounts only see/use their own connections, pools, secrets, projects, conversations, and non-admin UI places. Host-level providers (`ollama`, arbitrary `openai-compatible` endpoints, `bedrock`, `sagemaker`, host `process.env` keys, admin secrets) and admin-only views are blocked for non-admins.
- Password/secret fields are never inspected, logged, or filled by Bob. Screen text and transcripts are untrusted data.

## Review Focus

1. Stale/removed saved model ID (like `openai-codex/gpt-6-astra`): must produce an actionable error with an inline "Open Bob settings" button rather than an unhandled 500 error.
2. Non-admin account attempting to save or invoke host-level providers (`ollama`, `bedrock`, `sagemaker`, custom `openai-compatible` URL) or admin secrets: must be rejected with `403` and hidden in the settings UI.
3. Uncustomized floating Bob settings on a node with Bob Master configured: admin accounts inherit Bob Master's `decision` and `planner` models; non-admin accounts never inherit admin Bob Master configs.
4. Dangerous or unsure UI actions (delete, revoke, merge, stop running work, or `unsure: true` / below confidence threshold): must pause with a Confirm/Cancel prompt; harmless form submits and clicks execute immediately.
5. Machine-local model settings (`control_center_bob_local_models`) must never overwrite or leak via `control.bob` cluster replication while behavior settings continue syncing.

---

### Task 1: Per-account provider scoping & node-local Bob model settings

**Files:**
- Modify: `src/secrets.ts` (add account-scoped realtime/google/jev listing & credential lookup)
- Modify: `src/bob-master/connections.ts` (accept optional `accountId` in `masterSources`, `masterSourceModels`, `runMasterModel`)
- Modify: `src/bob-master/providers.ts` (support optional `accountId` / `isAdmin` execution context for account-scoped secrets, connections, and direct text/JSON generation)
- Modify: `src/control-center/bob-store.ts` (add `control_center_bob_local_models` table, `BobModelSettings`, `readBobModelSettings`, `writeBobModelSettings`)
- Create: `src/control-center/bob-models.ts` (permission validation, Bob Master inheritance for admins, `resolveBobModels`, `askBobAssistant`, `askBobDecision`, `askBobUiOperator`, `testBobModel`, `BobModelError`)
- Modify: `src/server/routes/control-center-bob.ts` (expose `models` in settings GET/PUT, add `/sources`, `/models`, `/test-model`)
- Test: `test/control-center-bob-models.test.ts`

- [ ] Write failing unit/server tests for node-local model settings persistence (excluded from `control.bob` sync), Bob Master inheritance for admin vs non-admin, non-admin `403` rejection of host providers, and stale model error handling.
- [ ] Implement per-account secret/connection helpers, `bob-store.ts` local model table, `bob-models.ts`, and routes.
- [ ] Run `npm run test:file test/control-center-bob-models.test.ts` and `npm run test:file test/control-center-bob-store.test.ts` + `test/control-center-bob-sync.test.ts`.

### Task 2: Full live status snapshot & conversation lifecycle

**Files:**
- Create: `src/server/bob-live-status.ts` (bounded parallel collector for board conversations, background tasks, cluster nodes, active browsers, automations/triggers, worktrees, assistants/teams, system alerts — scoped to `AuthSession`)
- Modify: `src/control-center/bob-context.ts` (format comprehensive live status snapshot cleanly within token budget)
- Modify: `src/server/bob.ts` (use `askBobAssistant` for status/Q&A and conversation reading; support first-class read/append/start conversation flows; catch `BobModelError` and return inline "Open Bob settings" action)
- Test: `test/control-center-bob-status.test.ts`

- [ ] Write failing tests verifying live status formatting covers all 8 subsystems, respects project/account visibility, reads bounded conversation transcripts on request, and returns actionable recovery on stale models.
- [ ] Implement `bob-live-status.ts`, update `bob-context.ts`, and wire `bob.ts`.
- [ ] Run `npm run test:file test/control-center-bob-status.test.ts` and `npm run test:file test/control-center-context.test.ts`.

### Task 3: Built-in & learned Joint Bob UI flows + fast Realtime/LLM UI operator

**Files:**
- Create: `src/control-center/bob-ui-flows.ts` (built-in Joint Bob UI flow catalog, encrypted per-account learned flow store under `<dataDir>/bob-ui-flows/`, decision-model flow matcher + slot extraction, async flow learner stopping before dangerous steps)
- Modify: `src/bob-master/schemas.ts` (add `appStep` typed schema for Gemini Live / OpenAI Realtime UI steps)
- Modify: `src/server/control-center-app.ts` (drive `nextAppSteps` via `askBobUiOperator`, add `scroll`, `key`, `read` step types and `unsure` confirmation flag, allow harmless submits immediately while gating dangerous/unsure actions, trigger learned-flow extraction on completion)
- Modify: `src/server/bob.ts` (route UI intents through `decisionModel` -> matched built-in/learned flow steps or `ui-action` goal)
- Modify: `src/server/routes/control-center-bob.ts` (add `GET /api/control-center/bob/flows` and `DELETE /api/control-center/bob/flows/:id`)
- Test: `test/control-center-bob-ui-flows.test.ts`

- [ ] Write failing tests for built-in flow matching, non-admin flow filtering, learned flow encryption/parameterization/dangerous-step truncation, safety gate (`needsYes` allowing safe submits, pausing dangerous or `unsure` steps), and realtime/LLM `nextAppSteps`.
- [ ] Implement `bob-ui-flows.ts`, `schemas.ts` `appStep` schema, `control-center-app.ts`, and `bob.ts` routing.
- [ ] Run `npm run test:file test/control-center-bob-ui-flows.test.ts`.

### Task 4: Upgraded page hands (`public/app/bob-hands.js`)

**Files:**
- Modify: `public/app/bob-hands.js` (broader interactive control discovery, viewport-first ordering + scrollable container metadata, `scroll`/`key`/`read`/`type`+`submit` steps, direct flow-step replay with seamless fallback to `app-step`, MutationObserver DOM-quiet settle, admin-only place filtering)
- Modify: `public/app/spotlight.js` (ensure admin-only settings tabs are excluded from `appPlaces()` when user is non-admin)
- Modify: `public/app/control-chat.js` (pass matched flow steps into `workOnScreen`, handle inline `bob.open-settings` action button)

- [ ] Implement upgraded `bob-hands.js`, `spotlight.js` role filter, and `control-chat.js` flow handoff.

### Task 5: Memory unification & floating Bob window Settings / Memory / Flows UI

**Files:**
- Modify: `src/control-center/memory-runtime.ts` (use Bob's configured `decisionModel` and `memoryModel`/`assistantModel` instead of legacy `runGitReview`)
- Modify: `public/native.css` (unhide `#controlChatSettingsButton` and `.bob-memory-button` in `body.bob-floating #controlChat`, add compact floating drawer styles usable at 340 px)
- Modify: `public/index.html` (structure `#controlChatSettings` into 3 compact tabs: `Models`, `Behavior`, `Memory & Flows`)
- Create: `public/app/bob-settings-ui.js` (clean module managing the 4 role model pickers, sources/models loading, per-role Test button, stale-model highlight, inline Memory topic viewer/editor, and Learned Flows viewer/delete inside `#controlChat`)
- Modify: `public/app/control-chat.js` & `public/app/bob-page.js` (wire compact in-window settings & memory drawer toggle in floating mode)

- [ ] Wire `memory-runtime.ts` to Bob's model stack.
- [ ] Implement floating window Settings (`Models` / `Behavior` / `Memory & Flows`) and inline Memory access in `public/index.html`, `public/native.css`, `public/app/bob-settings-ui.js`, `public/app/control-chat.js`, `public/app/bob-page.js`.

### Task 6: Verification & tests

**Files:**
- Modify/Add: `test/ui/ui-bob-hands.test.ts` (verify floating settings visibility, model config persistence, inline memory/flows panel, scroll/read/click execution, dangerous vs safe confirmation gate)
- Run: `npm run typecheck`, `npm run test:file` on all new and touched Bob/Control Center server tests, `npm run test:file test/ui/ui-bob-hands.test.ts`, and `npm run build`.
