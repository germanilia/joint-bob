# First-time user onboarding and OpenAI Decisions support

Date: 2027-01-01
Status: Draft for review

## Intent and why

Joint Bob ships many capabilities (harnesses, connection pools, decision models, Guardian safety rules, AWS Control panel monitoring, clusters, AI-DLC, Bob Master, dashboards). New users opening the app for the first time land on an empty workspace with no harnesses, no workspaces, and dozens of Settings sections. Three distinct people arrive here:

1. Solo developer wanting to run coding agents fast.
2. Team developer sharing machines, pools, secrets, or projects across multiple people.
3. Non-developer focused on dashboards, AWS or OpenAI cost monitoring, and asking Bob.

Onboarding must satisfy two opposing needs at once: let anyone reach their first prompt in under two minutes (Quick start), and make configuring deeper features clear, guided, and always returnable.

## Goals

- Guide first-time users from zero configuration to a working harness, workspace, first project, and first prompt.
- Tailor step visibility to the user's goal (solo dev, team dev, dashboards/cloud monitor) with a one-click Quick start path.
- Wire OpenAI Decisions (`gpt-6-luna` on `POST https://api.openai.com/v1/decisions`) as a first-class decision model across System AI, Classifiers, Guardian, Bob Master, and Secrets, alongside TypeSafe Jev and open-source Laya.
- Surface AWS Control panel monitoring setup inline: recommend IAM role (instance role or cross-account AssumeRole), allow creating an AWS access-key Secret inline, state exact required credentials, show the copyable IAM Policy JSON from `ACCESS_POLICY`, and run a live access test.
- Explain Bob (ask questions about Joint Bob and what you want to do) and make onboarding restartable at any point from Bob's floating icon (FAB), making sure the user knows it lives there.
- Keep existing upgraded installations undisturbed while letting existing users open onboarding manually from Bob's FAB anytime.

## Non-goals and anti-goals

- Do not duplicate backend configuration logic: onboarding calls existing APIs (`/api/provider-profiles`, `/api/system-ai`, `/api/guardian`, `/api/clusters`, `/api/workspaces`, `/api/projects`, `/api/secrets/accounts`, `/api/aidlc/*`, `/api/bob-master/settings`, `/api/aws-costs`) plus one lightweight `/api/onboarding/*` status/state route.
- Do not ambush existing users who already have projects and a ready harness after upgrading.
- Never call `setMobileView` automatically from onboarding boot or close handlers (respects `.agents/knowledge/control-center-ui.md` `r-Esc2Out`). Onboarding opens as a modal `<dialog>` (`#onboardingDialog`) over the current view and only navigates on an explicit user click (for example, submitting the first prompt or opening Control panel).
- Never store or log raw API keys, AWS secret keys, or GitHub tokens in onboarding state, preferences, or browser storage. All credentials go straight to encrypted Secrets via `POST /api/secrets/accounts`.
- Always use the name **Control panel** for AWS cost monitoring (`.agents/knowledge/control-panel.md` `r-Cp8nMe`).

## Part 1: First-class OpenAI Decisions support

### Gap found in codebase

`src/bob-master/providers.ts` and `src/control-center/bob-models.ts` already call `POST https://api.openai.com/v1/decisions` with model `gpt-6-luna`, reading `process.env.OPENAI_API_KEY`. The rest of Joint Bob only accepts `typesafe` (Jev) and `laya`:

- `src/classifiers/registry.ts` registers only `typesafe` and `laya`.
- `src/system-ai-config.ts` and `src/system-ai.ts` allow only `'typesafe' | 'laya'`.
- `src/classifiers/conversation-routing.ts`, `src/routing-decision.ts`, `src/routing-decision-relay.ts`, and `src/decision-relay-proxy.ts` narrow to `'typesafe' | 'laya'`.
- `src/guardian/rules.ts`, `src/guardian/model.ts`, and `src/guardian/check.ts` support only `'jev' | 'laya-local' | 'laya-remote'`.
- `public/app/system-ai-settings.js` and `public/app/guardian-settings.js` do not expose OpenAI Decisions.

### Design

1. **Classifier and shared decision client (`src/classifiers/openai-decisions.ts`)**
   - Endpoint: `process.env.JOINT_BOB_OPENAI_DECISIONS_ENDPOINT || "https://api.openai.com/v1/decisions"`.
   - Model: `"gpt-6-luna"`.
   - Request/response mapping matching OpenAI's Decisions API:
     - `predicate`: `{ type: "predicate", name, instructions }` -> `{ name, probability }`.
     - `choice`: `{ type: "choice", name, instructions, choices: [{ value, description }] }` -> `{ name, choice, probabilities, confidence }`.
     - `score`: `{ type: "score", name, instructions, levels: [...] }` -> `{ name, score, probabilities, confidence }`.
   - Exports `openaiDecisionsClassifier: DifficultyClassifier` (`id: "openai-decisions"`, `label: "OpenAI Decisions (gpt-6-luna)"`, `variableName: "OPENAI_API_KEY"`), plus `askOpenAiChoices` and `askOpenAiPredicates` (and `classifyConversationChoiceWithOpenAi`).
   - Registers `openaiDecisionsClassifier` in `src/classifiers/registry.ts`.

2. **System AI configuration (`src/system-ai-config.ts`, `src/system-ai.ts`, `src/server/routes/system-ai.ts`)**
   - Extend `DecisionModelId = 'typesafe' | 'laya' | 'openai-decisions'`.
   - Add `openaiAccountId: profile.default(null)` on `systemAiSchema.shape.decision` so older stored rows and twin payloads without `openaiAccountId` still parse cleanly.
   - `systemDecisionKey('openai-decisions')` resolves `OPENAI_API_KEY` from `decision.openaiAccountId` or a unique system secret account holding `OPENAI_API_KEY`.
   - Update `src/decision-relay-proxy.ts`, `src/routing-decision.ts`, `src/routing-decision-relay.ts`, and `src/classifiers/conversation-routing.ts` to accept `DecisionModelId`. Provide a shared `askDecisionChoices(model, state, questions, apiKey)` adapter so callers using `decisionModelTarget` work seamlessly across Jev, Laya, and OpenAI Decisions.

3. **Guardian (`src/guardian/rules.ts`, `src/guardian/model.ts`, `src/guardian/check.ts`)**
   - Add `"openai-decisions"` to `GUARDIAN_MODELS` and `guardianRelayPolicySchema`.
   - In `src/guardian/model.ts`, add `protocol: "systemone" | "openai-decisions"` on `GuardianModelTarget` and `openaiDecisionsTarget(apiKey)` posting `predicate` questions to `OPENAI_DECISIONS_ENDPOINT` and returning `Record<string, number>` probabilities.
   - In `src/guardian/check.ts`, route `group.model === "openai-decisions"` via `systemDecisionKey("openai-decisions")`.

4. **Bob Master secret account support (`src/bob-master/providers.ts`, `public/app/bob-master-settings.js`)**
   - Allow `provider: "openai-decisions"` to resolve `OPENAI_API_KEY` from `config.secretAccountId`, System AI's `openaiAccountId`, or `process.env.OPENAI_API_KEY`, matching how `jev` resolves `TYPESAFE_AI_API_KEY`.

5. **Settings UI (`public/app/system-ai-settings.js`, `public/app/guardian-settings.js`)**
   - Add `OpenAI Decisions (gpt-6-luna)` option to System AI Decision model dropdown with an `OpenAI secret account` picker (`OPENAI_API_KEY`).
   - Add `OpenAI Decisions` option to Guardian model selector.

6. **Test network guard (`test/decision-network-guard.mjs`, `test/setup.mjs`)**
   - Block outbound non-loopback requests to `api.openai.com/v1/decisions` and set `JOINT_BOB_OPENAI_DECISIONS_ENDPOINT` to the loopback trap stub, matching `JOINT_BOB_TYPESAFE_ENDPOINT`.

## Part 2: User onboarding experience

### Persistence and trigger rules

- Add `onboarding_state` JSON column to `user_preferences` in `src/preferences.ts` (default `null`).
  ```ts
  export interface OnboardingPreference {
    track: "solo-dev" | "team-dev" | "cloud-dashboards" | null;
    completedAt: string | null;
    dismissedAt: string | null;
    lastStep: string | null;
    skippedSteps: string[];
  }
  ```
- Expose `GET /api/onboarding/status` (authenticated) returning live node/user readiness in one round trip:
  - `shouldAutoOpen`: `true` only when `completedAt === null && dismissedAt === null` AND (`readyHarnessCount === 0 || projectCount === 0`).
  - `isAdmin`: whether the current user is node admin (non-admin users see personal steps only).
  - `platform`: `process.platform` (`"darwin"` enables Bob Master step; others show Mac-companion note).
  - `harnesses`: summary from harness discovery + provider profile sign-in status.
  - `decisionModel`: configured model (`typesafe` | `laya` | `openai-decisions`), ready boolean, Laya hardware status (`layaStatus()`), available system secret accounts (labels/IDs/variable names only, never values).
  - `pools`: count and list of pools.
  - `aws`: `ACCESS_POLICY` JSON, `INSTANT_POLICY` JSON, whether machine has an instance role / AWS CLI profiles, existing AWS secret accounts, and whether any project already monitors AWS.
  - `cluster`: existing clusters, local node URL, relay serving status, multi-user enabled flag.
  - `workspaces` and `projects`: counts and lists, plus existing GitHub secret accounts.
  - `aidlc`: whether defaults/projects have AI-DLC configured.
  - `bobMaster`: whether configured, whether decision model and realtime model secrets exist.
  - `notifications`: ntfy/Telegram configured counts.
  - `preference`: current user's `OnboardingPreference`.
- Expose `PUT /api/onboarding/state` to save partial `OnboardingPreference` updates (`track`, `lastStep`, `skippedSteps`, `completedAt`, `dismissedAt`).
- Expose `POST /api/onboarding/aws-test` (admin or secret-owner) to run `testAccess(credentials, region, bill)` before a project exists so the user can verify their IAM role or newly created AWS Secret right inside onboarding.

### Always-accessible re-entry from Bob's FAB icon

- **In Bob's floating chat (`public/app/bob-page.js` / `public/app/control-chat.js`)**, which opens directly from Bob's floating action button (`#openControlCenterButton`, the FAB):
  - Add a compact **"Setup guide"** button (`data-testid="bob-open-onboarding-button"`) in Bob's chat header (always visible, with a subtle remaining-count dot when optional onboarding steps are still unconfigured or Quick start was used).
  - Show a short welcome hint in Bob's empty chat state: *"Ask Bob anything about Joint Bob or what you want to do. Need to set up harnesses, AWS monitoring, clusters, or Bob Master? Open Setup guide."*
- **First-time awareness**:
  - Onboarding Step 1 (Welcome) and the final "Meet Bob & First Question" step both explicitly explain:
    1. Bob answers questions about Joint Bob and helps you do things across projects.
    2. You can reopen this Setup guide at any time from Bob's floating icon in the corner.
  - Closing or completing onboarding triggers a brief pulse/tooltip highlight on `#openControlCenterButton` pointing out "Reopen Setup guide anytime from Bob".
- Also register "Open setup guide / onboarding" in Spotlight (`public/app/spotlight.js`) and add a "Run setup guide" button in Settings.

### Step-by-step flow

Onboarding renders in `<dialog id="onboardingDialog">` (styled in `public/onboarding.css` matching Paper UI tokens) with a left step rail (clickable to jump between unlocked steps), a Quick start escape after Step 1, and Back / Skip / Next controls.

#### Step 1: Welcome and Harness (mandatory start)
- Short intro explaining Joint Bob and Bob (your built-in helper for questions about the app and actions).
- **Harness setup (required)**: lists Claude, OpenAI Codex, Pi, Kiro, and Google Antigravity with live ready/signed-in status.
  - If any harness is already ready on the machine, shows green "Ready" badge immediately.
  - Lets the user add a profile and sign in inline (reusing `/api/provider-profiles` OAuth/device/API-key flow) or copy/run install guidance for missing CLIs.
  - Primary "Continue" button unlocks as soon as at least one harness is ready. A quiet "Explore without a harness" link lets someone inspect Settings if needed, with a clear warning that agents cannot run until a harness is configured.
- **Persona and Quick start choice** (shown right after a harness is ready, or as compact cards at the bottom of Step 1):
  - **Solo developer**: emphasizes Decision model, Pools, Git, AI-DLC, Workspace & First question.
  - **Team / multiple people**: emphasizes Cluster & Sharing, Decision model, Pools, Git, AI-DLC, Workspace & First question.
  - **Dashboards & Cloud monitor**: emphasizes AWS Monitoring, Decision model, Workspace & First dashboard/question; keeps Git and AI-DLC collapsed as optional.
  - **Quick start button**: jumps straight to Workspace & First question; skipped optional steps remain listed in Bob's Setup guide.

#### Step 2: Decision model (admin only; recommended, optional unless Bob Master)
- Plain explanation: *"Optional for basic chats, strongly recommended. Powers smart model routing, Guardian safety checks, Bob summaries, and is required for Bob Master."*
- Three selectable provider cards:
  1. **TypeSafe Jev (Recommended)** with external link to `https://typesafe.ai`. Inline input to save `TYPESAFE_AI_API_KEY` as a System Secret (`POST /api/secrets/accounts`) or pick an existing one, then `PUT /api/system-ai`.
  2. **OpenAI Decisions (`gpt-6-luna`)** with link to `https://platform.openai.com/api-keys`. Inline input to save `OPENAI_API_KEY` (or pick an existing OpenAI secret), then `PUT /api/system-ai` with `model: "openai-decisions"`.
  3. **Laya (Open Source)** with hardware check from `layaStatus()`. If the machine qualifies (`>= 8 GB RAM`, `>= 4 cores`, `>= 10 GB` free disk, `Python 3.10+`), shows one-click **Install locally** (`POST /api/guardian/laya/install` + live polling) OR **Remote Laya URL** input (`layaUrl` + optional `LAYA_API_KEY`). If hardware does not qualify, explains why and offers Remote Laya URL.
- **Guardian quick toggle**: once a decision model is active, offers a checkbox "Enable Guardian safety defaults (redacts secrets and asks before dangerous commands)" which calls `PUT /api/guardian` with the selected decision model.

#### Step 3: Connection pools (optional)
- Explains pools in one line (fail over automatically across accounts when rate limits hit, or share a pool for automations/clusters).
- Shows existing signed-in profiles; lets the user name a pool, pick 1+ profiles, and create it inline (`POST /api/provider-profiles/pools`), or click "Add another profile" or "Skip".

#### Step 4: AWS and cloud monitoring (admin or user; optional)
- Asks: *"Monitor an AWS account (costs, resources, anomalies, security) in Control panel?"*
- Credential choices:
  1. **IAM Role (Recommended)**: explains installing Joint Bob on an EC2 instance / host with an attached IAM role (`instance-role`), or assuming an IAM Role ARN (`role` with optional External ID) from a base credential.
  2. **AWS IAM Access Key Secret**: inline form (`label`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`) that saves directly to encrypted Secrets (`POST /api/secrets/accounts`, `provider: "aws"`).
  3. **Local AWS CLI profile**: dropdown shown when `machineProfiles()` finds profiles.
- Lists clearly which credentials are needed for the chosen option.
- **Copyable IAM Policy JSON**: renders live `ACCESS_POLICY` JSON in a scrollable `<pre>` with a one-click **Copy JSON** button, plus a collapsed `<details>` with the optional "within seconds" `INSTANT_POLICY` JSON.
- **Test access** button calling `POST /api/onboarding/aws-test` showing per-source checkmarks (billing, resources, usage, activity, security, GuardDuty).
- Remembers the verified credential choice in onboarding session state so Step 6 can immediately wire Control panel monitoring onto the created project (or a dedicated AWS Monitoring project). Also notes OpenAI organization admin-key monitoring is supported in Control panel.

#### Step 5: Team, sharing and cluster (admin only; optional)
- Asks: *"Using Joint Bob with multiple people or across multiple machines?"*
- Explicit connectivity note: *"Clusters and sharing work over any network path: VPN, Tailscale, a public HTTPS domain, or Joint Bob Relay."*
- Three clear actions:
  - **Create a cluster now**: name input + `POST /api/clusters`, immediately offers **Generate invite link** (`POST /api/clusters/:id/invitations`) with Copy button. (Also suggests creating a personal cluster even for one person with a Mac + server/phone.)
  - **Join an existing cluster**: paste invite link -> `POST /api/clusters/join`.
  - **Single shared server**: short note linking to `Settings -> Users` (multi-user OS isolation) for teams sharing one machine.

#### Step 6: Workspace, first project and optional Git
- **Workspace**: pick an existing workspace or create the first one (pre-filled sensible default like `Personal` or `Team` -> `POST /api/workspaces`).
- **First project**: create a new managed project folder (default name + color) or import an existing local folder (`POST /api/projects`). For non-devs who set up AWS monitoring, offers a 1-click "Create Cloud Monitoring project" preset that automatically attaches the Step 4 AWS credentials to Control panel.
- **Optional Git setup** (expanded for dev tracks, collapsed `<details>` for non-dev track):
  - Configure GitHub access inline: paste a Personal Access Token (`GH_TOKEN`), OR generate an SSH keypair (`POST /api/secrets/github-ssh-key`, showing the public key to copy to GitHub), saved to `POST /api/secrets/accounts` (`provider: "github"`) and attached to the new project.
  - Optional repository URL to clone/link when creating the project.

#### Step 7: AI-DLC (optional, highlighted for dev tracks)
- Plain explanation: *"AI-DLC runs AWS's structured planning, review, and merge workflow (`awslabs/aidlc-workflows`) on your projects."*
- Toggle/button: **Enable AI-DLC with recommended defaults** -> saves node defaults (`PUT /api/aidlc/settings`) if admin and applies recommended local-only or automated setup on the new project (or offers "Customize in AI-DLC wizard" button). Skippable in one click.

#### Step 8: Bob Master (admin only; optional; Mac-focused)
- On non-macOS (`platform !== "darwin"`): explains Bob Master is the macOS voice and screen companion app and shows how to pair a Mac later.
- On macOS (`platform === "darwin"`):
  - Explains Bob Master (voice commands and screen automation across Mac apps).
  - **Decision model gate (mandatory)**: shows green checkmark if Step 2 configured TypeSafe Jev / OpenAI Decisions / Laya; otherwise embeds an inline Decision Model mini-form and disables "Enable Bob Master" until a decision model is configured.
  - **Realtime model (mandatory)**: pick **OpenAI Realtime** (`gpt-realtime-2.1`) or **Google Realtime / Gemini Live** (`gemini-4-live` / `gemini-3.8-live`), select an existing secret or paste the API key inline (`openai-realtime` or `google-ai` secret), and save via `PUT /api/bob-master/settings`.
  - Shows a clear macOS Accessibility + Screen Recording permissions note.

#### Step 9: Meet Bob, notifications and first question
- **Notifications (quick optional row)**: one-click "Enable browser notifications" button + short links to configure ntfy / Telegram / Relay later.
- **Meet Bob callout**: explains what Bob does (*"Ask Bob anything about Joint Bob, how to configure a feature, or tasks to run"*) and highlights Bob's floating icon in the corner (*"Click Bob's icon anytime to reopen this Setup guide"*).
- **Ask your first question**: prompt box with 3 starter chips matched to their track (e.g. dev: "Inspect this project and summarize its architecture"; non-dev: "Build a dashboard for my project" / "Open Control panel for AWS costs"). Submitting marks onboarding complete (`completedAt`), closes the dialog, and launches their first conversation (or opens Control panel).

### Non-admin users on a shared node

When `isAdmin === false`, onboarding hides node-admin steps (Decision model, Cluster creation, Bob Master) and runs a streamlined 4-step personal flow: **Harness / Profile check -> Workspace & Project (optional Git) -> Optional AWS secret (project-scoped) -> Meet Bob & First Question**.

## Calls left to builder

- Exact CSS animations/colors inside `public/onboarding.css` following existing Paper tokens (`--paper`, `--ink`, `--accent`, `--border`).
- Exact copy refinements keeping plain language, no jargon, and exact feature names (`Control panel`, `Bob`, `Bob Master`, `AI-DLC`, `TypeSafe Jev`, `Laya`, `OpenAI Decisions`).
