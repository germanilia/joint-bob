# Automations on AgentCore Runtime

Status: built and tested against the executor image in Docker (see "Built" at the end). Not yet run on real AgentCore. Decisions below were made by the user on 2026-12-12.

## Goal

An automation can run in an AWS AgentCore Runtime microVM instead of on its owner machine. The user cannot tell the difference: same conversation, live progress, Tasks panel, worktree, costs and subscription pools. Only automations move; ordinary conversations stay where they are.

## Decisions

1. **The owner machine keeps everything except the harness process.** Cron, the conversation, transcript, auto-respond, guardian reviews, memory, run records, costs and pool selection stay on the owner (`src/server/cron.ts`, `executeCronRun`). Only `claude -p`, `kiro-cli acp` or the Pi stdio worker (`src/pi-worker.ts`) runs in the microVM.
2. **Model usage does not change.** The same subscription pools work. The microVM never holds a model credential: its `ANTHROPIC_BASE_URL` points at the owner's loopback proxy through the tunnel, and the owner adds the real token.
3. **Dependencies are installed on startup** of each run, inside the microVM.
4. **If the owner connection drops: a few retries, then cancel the run.** The run is recorded as failed with the reason and follows the automation's normal failure policy.
5. **Latency is not a concern.** Every model call and tool call crosses the tunnel.
6. **No new user concept.** "Where it runs" is a setting on the automation. Everything else looks local.

## How a run goes

1. Cron fires on the owner. The owner prepares the worktree as today, then calls `InvokeAgentRuntime` with `runtimeSessionId = run.id`.
2. The microVM executor (port 8080: `/ping`, `/invocations`, `/ws`) receives the worktree, runs the project's install step, and starts a loopback listener that forwards to the owner through the tunnel.
3. The harness is spawned in the microVM. This is a new option in `spawnInRuntime` (`src/account-runtime.ts`). Its stdio travels over the WebSocket, and the owner feeds the events into the same handlers as a local run.
4. `/ping` answers `HealthyBusy` while the harness or a supervised task runs.
5. At the end, the transcript and worktree changes are synced back to the owner. The owner calls `StopRuntimeSession` and finishes the run record.

## Pieces to build

| Piece | Where | Notes |
|---|---|---|
| Executor image and server | new `agentcore/` | Lean image: node, git, gh, curl and the executor. Joint Bob and the harness CLIs install at run start. `/ping`, `/invocations`, `/ws`. |
| Remote spawn | `src/account-runtime.ts` | A third kind of runtime next to the plain and per-account ones. |
| Tunnel | owner and executor | One WebSocket carrying multiplexed HTTP requests. Retries a few times, then the run is cancelled. |
| Loopback forwarder | executor | Serves every `127.0.0.1` capability in `src/agent-capabilities.ts`: guardian, MCP, task API, worktree, memory, title, ntfy, browser. |
| Model proxy for local members | `src/provider-profiles/relay-proxy.ts` | Today only relay members get a placeholder token and `ANTHROPIC_BASE_URL`. Local and twin-borrowed members put the real token in `CLAUDE_CODE_OAUTH_TOKEN` (`selectedClaudeEnvironment`, `execution.ts`). They need the same lease-and-proxy route. |
| Worktree transfer | owner and executor | Ship at the start. Sync back before each forwarded worktree command and at the end, so `merge` and `pr` run natively on the owner. |
| Remote task source | executor supervisor, Tasks panel | Background commands run where the files are. The panel lists the microVM as another task source, extending `--node` listing. |
| Launcher and setup | Settings, next to `src/ec2-nodes.ts` | Uses the user's AWS secret account. One-time creation of the ECR image and runtime. |
| Automation setting | automation editor | "Runs on: this machine / AgentCore". |
| Cost | Costs dashboard | AgentCore `CPUUsed-vCPUHours` and `MemoryUsed-GBHours`, keyed by run ID. |

## Which automations run in the cloud

- Agent runs with their own worktree: yes.
- Command mode: yes.
- Runs in a pinned conversation in the shared project folder: no, they stay local.
- Assistant and team automations: not in the first version.

## Limits to design around

- A microVM lives at most 8 hours and idles out after 15 minutes. Longer automations would need the Instances compute type.
- Session storage is preview and 1 GB. Installing dependencies on startup keeps the microVM stateless, so it is not needed.
- Secret accounts attached to the automation (`GH_TOKEN`, AWS keys) enter the microVM, as on any machine that runs the automation. Only model sign-ins stay on the owner.
- The owner must stay online for the whole run.

## Spike

Prove the loop before building the rest: a container with the executor, one existing worktree automation routed through it with a hand-made `spawnInRuntime` change, and the tunnel with the model proxy. Measure startup plus install time, check the event stream matches a local run, and check one pool member end to end.

Checks:
- the owner disconnects mid-run: retries, then cancel
- one guardian review that waits for a person
- one background task shown in the Tasks panel
- transcript and worktree come back correctly
- real cost of one run

## Built

Code: `agentcore/` (Dockerfile, `executor/server.mjs`), `src/agentcore/` (`executor-link.ts`, `target.ts`, `runs.ts`), a direct-proxy lease in `src/provider-profiles/relay-proxy.ts`, a remote hook in `runClaudePrompt` and `stopProcessGroup`, a `withAgentcoreRun` wrapper in `executeCronRun`, an `executionTarget` field on automations ("Runs on" in the editor), and `scripts/agentcore-deploy.mjs` (image, ECR, role, runtime, `<data dir>/agentcore.json`; `--image-only`, `--teardown`).

Tests: `test/agentcore-link.test.ts` (link, reconnect, cancel, files), `test/agentcore-environment.test.ts` (the real token never reaches the microVM), `test/agentcore-docker.test.ts` (real image, real Claude CLI, mock model API: tunnel, lease proxy, file and transcript round trip).

### All five harnesses
Claude, Codex, Kiro, Antigravity and Pi all run in the microVM (decided 2026-12-12). Each keeps its conversation, transcript, guardian and pool selection on the owner; only the process moves, through `spawnRemote(run, command, args, options, stage)` in `src/agentcore/runs.ts`. The `stage` names the owner files a harness needs and where they go in the microVM; paths in the environment and arguments are rewritten to match.

Sign-ins stay on the owner wherever the harness can take a different model address (owner-side loopback proxy, tunnelled to the microVM, adds the real token to each model request):

| Harness | Process in the microVM | Sign-in |
|---|---|---|
| Claude | `claude -p` | Placeholder token, `ANTHROPIC_BASE_URL` to the owner proxy |
| Codex | `codex app-server` | Custom model provider (`-c model_providers.joint-bob=...`) whose key is a placeholder; the real ChatGPT token is added by the proxy. No `auth.json` in the microVM |
| Pi | `node dist/pi-worker.js` (the app's own worker) | Claude and ChatGPT sign-ins become placeholders plus the proxy address, as for a relay pool member; other providers' keys are what Pi asked for and go as they are |
| Kiro | `kiro-cli acp` | The profile's folder or API key goes to the microVM: no model address override |
| Antigravity | `agy acp` | The profile's home or `~/.gemini` sign-in files go to the microVM: no model address override known |

Kiro and Antigravity cannot be brokered without their private protocols, so their sign-in material is in the microVM for the run. A refresh token rotated there can invalidate the owner's copy.

### Supervisor and Tasks panel
The executor starts the same supervisor a machine runs (`scripts/joint-bob-supervisor.mjs`, with `agentcore/idle.mjs` as its app). Agent processes get its shell shim and task variables (`task-env` request), so Bash, background tasks and the task CLI behave as at home. The owner's Tasks panel (`localBackgroundTaskOperation`) asks the microVM's supervisor through the link (`task-op` request) for list, task, output and stop while the conversation's run is live. Tasks disappear from the panel when the run ends because their processes die with the microVM.

### Image
Lean: node, git, gh, curl and the executor (398 MB). At run start the executor installs what the run needs, with
Joint Bob's own installers: the owner's exact release (download, checksum, `npm ci`, compile — the same install
`scripts/install-service.sh` performs; the owner's version arrives in the link's hello frame), and only the harness CLIs
this run uses (`agentcore/install-harnesses.mjs`). A run whose owner runs an unpublished version has no archive to
install and fails naming the missing release. The AgentCore microVM's 8 GB cover the compiler (tsc peaks near 2 GB).
Startup before the agent answers, measured in Docker on a home connection: release download 3 s, dependencies 1–2 min,
compile 20–60 s, Claude CLI 44 s — faster inside AWS.

The image tag is the hash of the `agentcore/` files, so a rebuild is needed only when `agentcore/` changes; a Joint Bob
release or harness update never rebuilds it. `scripts/agentcore-deploy.mjs` checks ECR for the tag and builds, pushes
and updates the runtime only when it is missing. Run it by hand, or as a daily command automation on the Mac (the Mac
builds arm64 natively; the homeserver would emulate).

### Version 1 limits
- Symlinks and deletions are not synced back. `node_modules` is installed in the microVM and not synced.
- Dependencies are installed from a pnpm, yarn or npm lockfile only.
- Kiro needs a profile; Claude needs a profile or pool. Their machine-only sign-ins stay on the machine.
- Attached secret accounts (`GH_TOKEN`, AWS keys) are environment values the agent uses itself, so they reach the microVM as on any machine that runs the automation.
- Skills and resources that live outside the worktree and outside a harness's staged folder are not available in the microVM. Pi extensions and packages installed on the owner are not copied.
- Tasks started in the microVM are not kept in the panel after the run ends.
- Command-mode and assistant automations stay local.

## Live verification (real AgentCore, us-east-1, 2026-12-12)

`test/agentcore-live.test.ts` (run with `LIVE_AGENTCORE=1 LIVE_AGENTCORE_CONFIG=<agentcore.json>` and the account's keys) passes against the deployed runtime: SigV4 WebSocket, process in the microVM, `withAgentcoreRun` (alias, folder staged, install), a background task started inside the microVM listed in the owner's Tasks panel, the Pi worker present, and a file written in the microVM pulled back. Not live-tested: model turns for each harness (need real sign-ins/pools; Docker tests cover them against a mock model).

### Real automations, one per harness (2026-12-12)

`scripts/agentcore-live-e2e.ts` runs a real scheduled automation (`executeCronRun`, `executionTarget: agentcore`) in a copy of this machine's data directory (`cp -cR`, peers removed, own supervisor, `PORT` set), with this machine's real pool/profile sign-ins. Results on the prod runtime:

| Harness | Result |
| --- | --- |
| Claude | succeeded: shell ran in the microVM (`Linux aarch64`), model via the owner's lease proxy |
| Codex | succeeded: model via proxy; sandbox is `danger-full-access` in a microVM (Codex's Linux sandbox cuts the loopback tunnel to the worktree bridge) |
| Antigravity | succeeded: only the sign-in files are staged (a profile home is over 1 GB of history), worktree bridge and merge worked |
| Pi | worker boots and reaches the provider; the only available key (zai) answered 429 "usage limit reached" |
| Kiro | not run: no Kiro profile exists on this machine |

Found only by running live: AgentCore closes a WebSocket on a frame over 64 KB or more than 250 frames/s (data now travels in 32 KB pieces, paced to 200/s; `test/agentcore-link.test.ts` checks both); the image lacked `ps` (supervised shell reported "could not inspect command process group"); Pi's worker asked for a model credential thousands of times (answers are reused for 5 s on AgentCore); a deploy rewrote `agentcore.json` without `awsAccountId` (pass `--account-id`).
Also: a WebSocket on AgentCore lasts at most 60 minutes (streaming maximum); runs longer than that depend on the link's reconnect and replay.

## Git is a prerequisite (runner mode, Phase 1)

An automation that runs on AgentCore needs a project with an `origin` remote that can be reached over https. Saving such an automation is refused (409) without one.

- The owner sends the worktree's files, as before, but never its `.git`. In the microVM `attachGit` (`src/agentcore/git.ts`, `runs.ts`) turns them into a clone of `origin` at the worktree's base commit (`gitBase`), with `gh auth git-credential` as the credential helper and the project's `GH_TOKEN`.
- The prompt tells the agent the run is deleted when it ends, so anything that must outlive it has to be pushed. What comes back to the owner is the worktree's files, as before.
- Schedules and webhooks both go through `runOnAgentcore` (`src/agentcore/automation.ts`).
- `GIT_ASKPASS` and `GIT_SSH_COMMAND` name files on the owner and are removed from every microVM spawn.

### Verified
- Unit tests, an attach-script test against a bare origin, and a Docker test that clones, commits and pushes from the real image (`test/agentcore-git.test.ts`); save-time refusal in `test/automations-api.test.ts`.
- Live on prod AgentCore against a private GitHub repo (deleted afterwards): **Claude** (scheduled and webhook-triggered), **Antigravity** and **Codex** cloned at the base commit, ran in the microVM and pushed their commit with `proof.txt` to the remote. Codex refuses to push a new branch (Joint Bob's git policy forbids agents creating branches), so it was pushed to an existing one.
- Live bug found and fixed: the owner's `GIT_ASKPASS`/`GIT_SSH_COMMAND` named files that do not exist in the microVM; they are removed from every microVM spawn. Pi's shell also failed because the owner's `JOINT_BOB_SECRET_TOKEN` reached the microVM; it is removed from Pi's capability environment, as it already was for Claude.

### Not verified live
- Pi model turn plus shell after the token fix, and Kiro: no working login (the owner will add auth later).
- `test/cron.test.ts` "cron validates schedule and required user input" failed once on a `reasoning: "high"` assertion; not examined.

### Running the live driver (`scripts/agentcore-live-e2e.ts`)
- Run it against a **partial** data-directory copy, never `cp -R` of a live `~/.joint-bob` (47 GB, and live WAL databases come out corrupt): snapshot `node.db` and `cluster-v2.db` with `VACUUM INTO`, copy `secret.key`, `cluster.json`, `agentcore.json`, `secret-files`, the profile's `provider-profiles/<id>` and `provider-profile-auth/<id>`, and symlink `harnesses`, `pi-sdk` and `pi-runtime-extension.ts`.
- Unset `JOINT_BOB_SECRET_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, `PI_GITHUB_TOKEN` and `GIT_ASKPASS` for the driver: an ambient value equal to the project's is treated as the host's own and dropped.
- Run one driver at a time (fixed port); start it detached, because a backgrounded shell call is killed when the shell supervisor times out.

### Also verified
- Owner vanishing mid-run, live on prod: the owner was killed during a running turn; the executor logged "owner connection lost" one second later and "owner did not return; cancelling" exactly 120 s after that.
- The "Runs on" select in a real browser (`test/ui/ui-automation-agentcore.test.ts`): defaults to This machine, refuses AgentCore for a project without a git origin with the reason shown, and keeps AgentCore after reopening once an origin exists, for schedules and webhooks. The other automation UI tests in `test/ui/` cannot click the project menu at the default window size in this environment (same failure in the main checkout); the new test sets a larger viewport.
- `test/cron.test.ts` "cron validates schedule and required user input" fails identically in the main checkout, so it does not come from this work.

## Phase 2 (cluster-member thin node): findings, not built

Phase 1 gives everything the user sees except one thing: the run still dies if its owner stays offline
for more than 120 s. Phase 2 would remove that by making the runner a cluster member that owns a synced
copy of the run. Reading the join code shows it is not a small slice:

- **Joining** needs a manager-issued invitation (`redeemV2Membership`, `src/server/cluster-v2.ts`), signed
  posts both ways, and a reachable HTTPS URL or an admitted relay on the joiner. The machine link
  (`src/server/machine-link.ts`) lasts 15 minutes and is single use. A microVM has no inbound URL, so it
  would need a relay pass too.
- **Every join is a membership change** that the manager republishes to all members (`flushV2MembershipOutbox`).
  Dead members are never evicted, so one member per run would pile up in membership and the outboxes.
- **Nothing it needs is replicated**: automation definitions, `cron_runs` and `automation_executions` stay on
  their node; profiles, pools and secrets reach only twins; no cluster flow clones a project (`importProject`
  has no production caller). All of these would need new sync paths.
- **Server startup** runs many schedulers with no skip flag, so a runner would have to be a reduced server.
- **Recovery** needs a timeout sweep on `cron_runs` for a runner that dies, and ownership handover rules
  that fit the project's ownership knowledge files.

A smaller route to the same goal, without joining a cluster: let the runner finish and hold its transcript and
result for up to N hours, and let the owner pull both when it returns (the executor already buffers frames).
That keeps ownership on the owner and needs no membership changes.
