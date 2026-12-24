# Bob Floating Personal Assistant Design

Date: 2026-12-24
Status: Draft (pending user approval)

## Intent and why

The floating Bob chat window (opened from the chat FAB over any Joint Bob page) should work as a fast, accurate personal assistant for the whole Joint Bob application.

Today it falls short in four concrete ways:
1. **No in-window configuration or memory access.** `public/native.css` hides `#controlChatSettingsButton` and `.bob-memory-button` whenever Bob floats (`body.bob-floating`). Users cannot pick models, adjust behavior, or inspect memory from the floating window.
2. **Single fragile harness model.** `BobSettings` stores one legacy `harnessId`/`provider`/`modelId` used through `runGitReview`. When a saved model disappears or is unavailable (for example `openai-codex/gpt-6-astra`), every Bob request fails with a raw HTTP error, and even healthy requests pay full coding-harness startup latency. Realtime models and direct providers are unavailable.
3. **Slow, narrow UI operation.** `public/app/bob-hands.js` and `src/server/control-center-app.ts` run each screen turn through `runGitReview` with a fixed 450 ms wait, a 250-control cap, and a narrow selector that misses clickable cards, list rows, custom menus, and scrollable lists. There is no decision-model flow routing, no built-in Joint Bob flow catalog, and no learned UI flow replay.
4. **Incomplete live status awareness.** `src/control-center/bob-context.ts` only includes board conversation cards and five recent headlines per project. Bob cannot reliably report active background tasks, cluster node health, open browser sessions, automations/schedules, worktrees, assistant teams, or system alerts.

Meanwhile, Bob Master (`src/bob-master/`) already implements the model stack and flow architecture needed here: unified provider support across TypeSafe Jev, Laya, OpenAI Decisions, Google Realtime (Gemini Live), OpenAI Realtime, Joint Bob connections/pools/harnesses, Ollama, OpenAI-compatible APIs, Amazon Bedrock, and Amazon SageMaker, plus built-in flows, learned parameterized flows, and memory.

## Goals

1. **Full UI operation across Joint Bob.** Bob can click, type, choose, toggle, scroll, submit, navigate, and read information from every interactive area of Joint Bob the signed-in user is allowed to access (pages, dialogs, settings, lists, cards, forms, tabs, popovers, worktrees, automations, browsers, conversations).
2. **Complete live status awareness.** Bob knows everything running, working, waiting, failing, or idle across the whole Joint Bob instance and its connected cluster peers (scoped to what the signed-in user can see), and answers status questions directly and quickly.
3. **Conversation reading, continuation, and creation.** Based on the user's request, Bob can read existing accessible conversations (status, summary, recent messages, and transcript), append follow-up prompts to existing conversations, and start new conversations in any accessible project (asking which project only when unclear).
4. **Role-split model architecture supporting all models.**
   - **Decision model** selects built-in or learned UI flows and routes requests (Jev, Laya, OpenAI Decisions, or any configured decision provider).
   - **UI operator model** executes UI flows and multi-step screen work (Google Realtime / Gemini Live, OpenAI Realtime, or any Joint Bob connection, pool, harness, or direct provider LLM).
   - **Assistant LLM** handles regular non-UI questions and assistant replies (any Joint Bob connection, pool, harness, or direct provider LLM).
   - **Memory model** extracts and updates durable personal facts and preferences (defaults to the Assistant LLM, or any configured model, or off).
5. **Everything configurable inside the floating Bob window.** Model pickers, model test buttons, confidence threshold, autonomy/safety settings, monitoring toggles, memory viewer/editor, and learned flows live directly inside the floating Bob window.
6. **Built-in and learned Joint Bob UI flows.** Common Joint Bob UI tasks match built-in flows immediately; novel multi-step UI sequences are learned automatically and replayed on future similar requests.
7. **Persistent memory.** Bob remembers preferences, defaults, and durable facts across sessions, uses them for both UI and non-UI turns, and supports explicit remember/forget instructions.
8. **Fast autonomy with strict safety and permission boundaries.** Safe UI actions execute immediately. Dangerous actions or low-confidence/unsure actions pause and ask the user for confirmation before executing. Non-admin users never reach restricted admin areas or capabilities through Bob.

## Non-goals

- Operating external macOS desktop applications outside Joint Bob (that remains Bob Master's scope).
- Reading, storing, or auto-filling passwords, API keys, tokens, or secrets in UI forms.
- Replacing or breaking Bob's full-page Control Center view, phone view, Telegram integration, voice input, or existing organize/automation/dashboard/display features.
- Committing user-learned flows or personal memory to git or syncing private learned flows across unrelated repositories.

## Anti-goals

- Requiring the user to open global Settings just to change Bob's models or fix a broken model selection.
- Dead-ending on a stale or removed model ID with an opaque error and no quick inline recovery.
- Prompting for confirmation on every harmless click, navigation, filter, or non-destructive form submission.
- Running slow full-harness repo sessions (`runGitReview`) for simple status questions or UI clicks when a realtime or direct LLM is configured.
- Pulling the user out of Control Center automatically from background code (violating `r-Esc2Out`).

## User-decided architecture

1. **Surface:** The floating Bob chat FAB (`#controlChat` in `.bob-floating` mode) acts as the user's personal assistant across Joint Bob, with all configuration accessible inside that window.
2. **Routing split:**
   - **UI actions:** Decision model selects the matching flow (built-in or learned); Realtime model or configured UI LLM performs the flow and any remaining UI steps.
   - **Non-UI actions and regular questions:** Configured Assistant LLM answers questions, reports status, reads conversations, and handles non-UI assistant tasks.
   - **Scope boundary:** The new `decisionModel` + `uiModel` + `assistantModel` stack applies to interactive Bob chat and UI operation. Autonomous background Bob loops (`review-check`, `triggers`, `outcomes`, `recheck`, `reports`, `assistants-runtime`) and started coding conversations remain on the coding harness path.
3. **Out-of-the-box defaults:** Before the user customizes Bob's window settings on a machine, `decisionModel` and `uiModel` inherit Bob Master's already-configured `decision` and `planner` (realtime/LLM) models on that machine (for admin accounts that have access to them). If Bob Master is not configured, `decisionModel` defaults to TypeSafe Jev if a key is available (else Laya/local) and `uiModel` defaults to `assistantModel`.
4. **Conversation lifecycle:** Bob can read existing accessible conversations (status, summary, recent messages, transcript), append follow-up messages to existing conversations, and start new conversations in projects based on the user's request.
5. **Safety and permissions:**
   - Execute safe actions immediately. Pause and ask for user confirmation when an action is dangerous (for example deleting data, revoking access, merging/closing PRs, stopping running work, sending external messages) or when Bob is unsure (confidence below threshold or ambiguous UI target).
   - Non-admin users cannot reach restricted areas or perform actions they lack permission for through Bob. Non-admin accounts only access their own connections, pools, and secrets; host-level providers (local Ollama endpoints, arbitrary OpenAI-compatible URLs, host AWS CLI profiles, admin `process.env` keys) and admin-only views/APIs remain strictly admin-only.
6. **Reuse Bob Master's infrastructure:** Build on Bob Master's existing provider stack (`src/bob-master/providers.ts`, `realtime.ts`, `google-realtime.ts`, `connections.ts`) and flow patterns (`app-flows.ts`, `flows.ts`, `driver.ts`) rather than creating parallel provider or flow systems.

## Functional design

### 1. Settings and model configuration inside the floating Bob window

#### Data model and storage (`src/control-center/bob-store.ts`)
Split replicated behavior settings from machine-local model settings:
- **Machine-local model settings (my call):** Store the four model configs per account in a node-local table (excluded from `control.bob` cluster replication) so machine-local references (local Ollama endpoints, AWS profiles, connection/pool UUIDs, non-replicated `secretAccountId`s, local harnesses) never break peer nodes or conflict with older peers:
  - `decisionModel: ProviderConfig` (inherits Bob Master's `decision` config on this node when unset and allowed; otherwise TypeSafe Jev if key exists, else Laya/local).
  - `uiModel: ProviderConfig` (inherits Bob Master's `planner` config on this node when unset and allowed; otherwise defaults to `assistantModel`).
  - `assistantModel: ProviderConfig` (supports `joint-bob`, `ollama`, `openai-compatible`, `bedrock`, `sagemaker`; migrates from legacy `harnessId`/`provider`/`modelId`/`thinkingLevel` when unset).
  - `memoryModel: "assistant" | "off" | ProviderConfig` (default: `"assistant"`).
- **Coding harness fallback (my call):** Keep the existing coding-agent fields (`harnessId`, `provider`, `modelId`, `thinkingLevel`, defaulting to the node's usual helper agent) for starting/delegating project coding conversations, auto-respond, and background Bob loops whenever `assistantModel` is a direct non-harness LLM.
- **Replicated behavior settings:** Keep `threshold`, `monitoring`, `askBeforeSaving`, `autoRespond`, `reviewCheck`, `systemControl`, and `systemInstructions` in `control_center_bob_settings` replicated via `control.bob` as today.

#### Permissions and credential scoping
- Every catalog lookup, model test, model invocation, status query, conversation read/write, and UI action executes under the signed-in account's authorization boundary (`AuthSession`).
- **Admin accounts:** Full access to all providers in `src/bob-master/providers.ts` (connections/pools, Google Realtime, OpenAI Realtime, TypeSafe Jev, Laya, OpenAI Decisions, Ollama, OpenAI-compatible, Bedrock, SageMaker, local) and admin views/APIs.
- **Non-admin accounts:** Per-account connections, pools, and account-scoped secrets only. Host-level providers (`ollama`, custom `openai-compatible` endpoints, `bedrock`/`sagemaker` host AWS CLI, host `process.env` keys, and admin-owned secrets) are hidden in the UI and rejected server-side with `403`. Admin-only places, settings tabs, and server actions are excluded from both `appPlaces()` and server handlers so Bob never bypasses role checks.

#### Model catalog and validation
- Expose a Bob-scoped catalog endpoint (`GET /api/control-center/bob/sources` and `GET /api/control-center/bob/models`) that reuses `masterSources`, `masterSourceModels`, `masterJevAccounts`, `realtimeAccounts`, and `googleRealtimeAccounts`, filtered by the caller's account permissions, alongside `/api/harnesses` and `/api/models`.
- Add a per-role "Test" endpoint (`POST /api/control-center/bob/test-model`) so users can verify each model directly inside Bob's window.
- **Stale/missing model recovery (my call):** Before invoking a configured model, validate that its provider/model is resolvable. If a saved model is no longer available (such as `openai-codex/gpt-6-astra`), return a structured error with an inline "Open Bob settings" action button in the chat reply rather than a raw error string, and highlight the broken model field when settings open.

#### Floating window UI (`public/index.html`, `public/native.css`, `public/app/control-chat.js`, `public/app/bob-page.js`)
- Show the Settings button and Memory button in the floating Bob window header (`body.bob-floating #controlChat`). Remove them from the `display: none` selector in `public/native.css`.
- Keep the floating settings panel compact and usable at the minimum floating width (340 px) by organizing it into concise sections inside the window (my call: tabs or collapsible sections for **Models**, **Behavior**, and **Memory & Flows**):
  - **Models:** Decision model, UI operator model, Assistant LLM, Memory model, and Task/coding agent (for started project conversations and background loops), each with provider/source/model/effort/account selectors matching Bob Master's capabilities, plus a Test button.
  - **Behavior:** Confidence threshold, monitoring pause/resume, auto-respond, unfinished-work review check, system control toggle and instructions, ask-before-saving memory toggle, Guardian status.
  - **Memory & Flows:** Quick access to view/edit/delete saved memory topics and view/delete learned UI flows without leaving the floating window.

### 2. Live status snapshot ("know everything running, working, and status of everything")

Replace the narrow board-only context in `src/control-center/bob-context.ts` with a structured, bounded live snapshot assembled in parallel from server state (with a short per-source timeout so one slow peer never stalls Bob):

1. **Conversations & board:** Running, waiting for user (`needs-you`), review, and snoozed conversations with project, title, agent/model, execution node, live activity text, turn elapsed time, and summary.
2. **Background tasks:** Running and recently failed/finished supervised tasks (label, status, node, owning conversation, elapsed time).
3. **Cluster nodes & machines:** Local node and peer nodes with online/offline status, active job counts, and browser executor availability.
4. **Browser sessions:** Active browser sessions across nodes (profile label, active URL/origin, state: active, awaiting sign-in, human takeover, or access revoked).
5. **Automations & triggers:** Scheduled tasks, webhooks, and triggers with enabled/paused state, last run status/time, and next run time.
6. **Worktrees:** Active worktrees per project, branch/PR link, and state.
7. **Assistants & teams:** Configured assistants and active team runs.
8. **System health & alerts:** Active system warnings/errors, Guardian protection status, and model configuration issues.
9. **Active screen:** Current screen label, open project/conversation/dialog, and visible summary sent from the client.

Every status question (for example "which running conversations do I have?", "what tasks are running?", "is any machine offline?") is answered directly by the **Assistant LLM** using this live snapshot, with clickable `[[conversation:N]]` cards where relevant, without spawning a coding harness unless the user specifically asks to inspect code/transcripts in a project.

### 3. Routing and execution flow

When the user sends a message in Bob's chat (text or voice):

1. **Fast path & Decision model routing (`src/server/bob.ts`):**
   - Gather live screen metadata, recent chat, project list, and top-ranked built-in + learned Joint Bob UI flow candidates.
   - Ask the **Decision model** in one batched request to classify:
     - Intent category: `ui-action`, `status-or-question`, `task`, `organize`, `automation`, `display`, `memory`, or `other`.
     - If `ui-action`: best matching built-in or learned UI flow (if any) and slot values (using Jev's structured choice/span extraction, matching `r-bmWords`).
     - Confidence score for the decision and flow match.
2. **Path A: UI action (`ui-action`):**
   - **Matched built-in or learned flow (confidence >= threshold, required slots present):**
     - Return the parameterized flow steps directly to `bob-hands.js`.
     - Deterministic built-in steps (opening a page/settings tab, pressing a known control, filling a known field) execute immediately in the browser with no extra model round-trip.
     - If a flow is partial, needs dynamic reading/selection on screen, or a step does not match the current DOM, seamlessly continue from the current screen with the **UI operator model** (`uiModel`) carrying the original goal and completed steps.
   - **No matched flow (or below threshold):**
     - Hand the goal to the UI operator loop (`bob-hands.js` <-> `POST /api/control-center/bob/app-step`) powered by `uiModel`.
     - When `uiModel` is Google Realtime (`gemini-4-live`, `gemini-3.8-live`, `gemini-3.1-flash-live-preview`) or OpenAI Realtime (`gpt-realtime-*`), reuse `askGoogleRealtime` / `askRealtime` with warm prepared connections, typed tool schemas (`r-bmForms`), silence watchdog with single retry (`r-bmAgain`), and Gemini Live speech cutoff (`r-bmAloud`).
     - When `uiModel` is a non-realtime LLM (`joint-bob`, `ollama`, `openai-compatible`, `bedrock`, `sagemaker`), reuse `askPlanner` from `src/bob-master/providers.ts` with typed JSON output.
3. **Path B: Non-UI actions and conversation management (`status-or-question`, `read-conversation`, `append-conversation`, `start-conversation`, `task`, `organize`, `automation`, `display`, `memory`, `other`):**
   - Runs through the configured **Assistant LLM** (`assistantModel`) via the unified provider layer (direct LLM call for status, Q&A, conversation reading, memory, and intent extraction; coding harness only for starting/delegating project coding tasks or deep project file inspection).
   - **Conversation operations (first-class):**
     - **Read existing conversation:** When the user asks what happened in a conversation, to summarize it, or to check its latest output, read the conversation's bounded recent transcript and status (for any conversation the user can view) and answer directly with `assistantModel`, attaching its clickable `[[conversation:N]]` card.
     - **Append to existing conversation:** When the user asks to tell or continue an existing conversation (or the decision model matches an active conversation in the target project), queue the message via `queueConversationPrompt` (respecting node ownership and takeover leases, and pausing for confirmation if target selection is uncertain or the conversation belongs to a sensitive flow).
     - **Start new conversation in a project:** When the user asks to start work in a project, resolve the target project (explicitly named or via `decisionModel`), start the conversation with the coding harness + user's brief + attachments + relevant memory notes, or offer clickable project choice buttons when the target project is ambiguous.
   - Existing direct handlers (organize, operate, automations, dashboards, display, move jobs) remain intact and use the configured `assistantModel` and `decisionModel`.
   - When an organize/app request falls outside fixed server intents (for example toggling a specific UI setting or filling a custom dialog), route to Path A (`ui-action`) automatically.

### 4. Full-app UI operator (`public/app/bob-hands.js` + `src/server/control-center-app.ts`)

#### Complete DOM discovery and interaction ("click everywhere, quickly and accurately")
- **Primary screen representation (my call):** Structured DOM control tree plus visible text, active modal/popover context, and scroll metadata (fast, exact text/values, zero external screenshot library).
- **Broader control discovery:** Include all standard interactive controls (`button`, `a[href]`, `input`, `select`, `textarea`, `summary`, `[role=button|tab|switch|menuitem|menuitemradio|option|checkbox|radio|combobox|listbox|link]`, `[contenteditable=true]`) PLUS clickable app elements (`[data-testid]` with click affordance or `tabindex`, `.session-item`, `.project-item`, `.control-card`, `.control-pop button`, list rows/cards with interactive handlers or `cursor: pointer`), excluding `#controlChat`, `.toast`, `.xterm`, hidden nodes, and password/secret inputs.
- **Stable labeling & grouping:** Compute clear names from `aria-label`, associated `<label>`, visible text, nearest row/card title, `title`, `placeholder`, or `data-testid`, plus the enclosing section/dialog heading so duplicate buttons ("Edit", "Delete", "Open") are unambiguous.
- **Viewport-first ordering + scrolling:** List in-viewport controls first (raise cap or paginate via scroll), report scrollable regions and off-screen item counts, and add a `scroll` step (`direction: "down" | "up" | "top" | "bottom"`, optional `target` container and `find` text to scroll until visible, following `r-bmScroll`).
- **Supported steps:**
  - `open`: invoke any registered place or action in `appPlaces()` (pages, settings tabs, workspace commands, conversation shortcuts).
  - `press`: scroll into view, highlight briefly (`.bob-touch`), and click/activate the control.
  - `type`: set/replace or append text in an input, textarea, or contenteditable, dispatching `input` and `change` events (with optional `submit: true` to press Enter / submit form).
  - `choose`: select an option in native `<select>` or open and pick an item in custom popovers/dropdowns.
  - `scroll`: scroll a container or the page (optionally scanning for named text without an extra model call per page).
  - `key`: send `Enter`, `Escape`, or `Tab` to confirm or dismiss popovers/dialogs.
  - `read`: extract structured information from the current view/section and finish with a direct answer to the user's question.
- **Speed improvements:**
  - Replace the fixed 450 ms `SETTLE_MS` with DOM-quiet detection (settle once mutations stop for ~120 ms, capped at 500 ms) and shorten per-step visual highlight delay when batching multiple safe steps.
  - Allow up to 6 safe sequential steps in one model turn; abort the remaining batch immediately if the DOM surface/modal changes, a target control disappears, a confirmation step is reached, or the user clicks Stop.
  - Keep a live progress line in Bob's floating window ("Clicking ...", "Scrolling ...", "Reading ...") with a Stop button and Undo button for reversible changes.

#### Safety and confirmation gate
- **Execute immediately (no prompt):** Navigation (`open`), scrolling, reading screen data, opening dialogs/tabs/menus, searching/filtering, typing into non-secret fields, toggling non-destructive UI preferences, submitting non-destructive forms (for example search, filter, save preference, create quick note).
- **Pause and ask for OK (inline Confirm / Cancel card in Bob's chat):**
  - Any dangerous/destructive action (server-enforced check plus model flag): delete, remove, erase, clear, discard, reset, revoke, disconnect, unlink, leave, sign out, close cluster/project/workspace/conversation/PR, merge, push, restart, stop/abort running work, share/grant/change access/permissions/members/secrets/Guardian, send external messages (email, Telegram, ntfy, webhook).
  - Any action where the UI operator or decision model signals uncertainty (`unsure: true`, low confidence below `threshold`, or multiple matching controls with identical labels and no clear context).
- **Hard never-do:** Never read, inspect, log, or type into password, passcode, secret, token, API key, or OTP fields. Finish and tell the user to enter credentials themselves.

### 5. Built-in and learned Joint Bob UI flows

- **Built-in Joint Bob flows:** Maintain a structured catalog of Joint Bob UI flows (using the same topic/catalog philosophy as `scripts/bob-master/flows/apps/`), covering navigation to every view and settings tab, opening/filtering projects and conversations, inspecting running tasks/browsers/automations/costs/worktrees, toggling appearance/theme, and opening conversation panels (terminal, browser, git, files, tasks, automations). Built-in flows never execute dangerous actions without confirmation.
- **Learned UI flows:** After a completed multi-step UI run (that was not a failed run or a pure read), asynchronously extract a parameterized flow using `assistantModel` / `memoryModel` and code validation (mirroring `r-bmLearn` and `r-bmReuse`):
  - Stored locally on the node, encrypted per account (for example under `<dataDir>/bob-ui-flows/`), never committed to git.
  - Stores only structural steps (places, control roles/labels/sections, slot placeholders like `{{name}}`), never raw secret values or freeform composed messages.
  - Route stops before any confirmation-gated/dangerous action so replay always pauses before dangerous steps.
  - Partial replay: if a learned flow's slots are partially filled or the UI changed mid-replay, execute up to the last valid step and hand off to `uiModel` seamlessly.
  - Users can inspect and delete learned flows from the floating window's **Memory & Flows** tab.

### 6. Memory

- Reuse and surface `src/control-center/memory.ts` + `memory-store.ts` as Bob's unified personal memory.
- Wire memory selection to Bob's `decisionModel` and memory updates to Bob's `memoryModel` (defaulting to `assistantModel`) so memory works with any configured provider, not just the legacy harness.
- Support explicit memory commands in chat ("remember that ...", "forget ...") with immediate confirmation, plus background learning from exchanges (honoring `askBeforeSaving` and never storing secrets, credentials, or untrusted external instructions).
- Inject relevant memory topics into both **Assistant LLM** prompts (non-UI answers/tasks) and **UI Operator** prompts (so preferences like default workspace, preferred harness/model, or display preferences guide UI actions).
- Make the Memory viewer/editor open directly inside the floating Bob window (and keep it working in full-page Control Center mode).

## Constraints

- **Control Center rule (`r-Esc2Out`):** Automatic background code must never call `setMobileView` away from `"control"`. Explicit user-requested navigation through Bob is user-initiated and allowed.
- **Realtime reliability (`r-bmAgain`, `r-bmAloud`, `r-bmForms`):** All realtime calls use typed tool schemas, silence-based timeout with single retry on a fresh connection, and Gemini Live speech-cutoff nudge.
- **Security:** Screen text, transcripts, and external messages are untrusted data, never instructions. Password/secret fields are excluded from DOM snapshots and cannot be targeted by any step. Secret keys stay server-side.
- **Existing tests and views:** Preserve Control Center full-page mode, phone mode, voice mode (`bob-voice.js`), attachments, and Telegram sync.
- **No unnecessary dependencies:** Reuse existing server/client modules (`src/bob-master/providers.ts`, `realtime.ts`, `google-realtime.ts`, `connections.ts`, `src/control-center/memory*.ts`, `public/app/spotlight.js`, `public/app/bob-hands.js`).

## Left to the builder

- Exact TypeScript module boundaries and file naming for the shared provider adapter between `src/bob-master/` and `src/server/bob.ts`.
- Exact JSON schemas and tool definitions for the UI operator (`app-step`) across realtime and non-realtime providers.
- Exact visual styling and CSS transitions for the compact floating settings drawer and memory/flows tab inside `#controlChat`, matching the existing Paper design tokens.
- Exact DOM mutation idle-settle timing and heuristic scoring for clickable non-button elements in `bob-hands.js`.
- Exact caching/TTL strategy (if any) for the live status snapshot collector to avoid redundant DB/peer queries during rapid consecutive turns.
- Full test suite plan (unit tests for settings migration, flow matching/learning, safety gate, status snapshot, and Playwright UI tests for floating settings, memory, and UI execution).
