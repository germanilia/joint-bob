# Model pools, recovery and delivery alerts

A successful automation on Contigos could leave its report waiting indefinitely or post an empty Chief reply. Joint Bob must track the delivery until the chat accepts the actual answer. All scheduling, probes, recovery and notifications run inside Joint Bob. Ship one change set against the TypeScript source and web UI. No external workers or live account changes.

## Choose a model

Use one ordered editor and API shape for pools, assistants including team members, scheduled and webhook automations, auto-respond, conversation defaults and projects. Allow project, workspace and cluster defaults. Show the inherited source and resolved order. My proposed precedence is explicit turn or automation, conversation, assistant, project, workspace, cluster. Preserve explicit fixed choices. An inline preferredModels list replaces the selected or inherited pool order. Without a pool use only profiles already authorized for that execution. Never broaden cluster grants or move ownership. If multiple cluster defaults conflict require an explicit choice.

Store preferred_models as ordered JSON entries with provider, modelId and optional reasoning. Validate on write, sync through pool manifests and return through provider-profiles and automations. For one release accept fallbackModels and retain a compatibility projection. Migrate once in member order, putting each current model before its legacy fallback, removing duplicates. Members store profile IDs and positions only, so resolve missing current choices from the turn or harness default at runtime. Preserve legacy provider/model identifiers. Warn on save about Pi providers missing from a profile and recheck at execution.

Resolve harness from the member and model catalog. Permit Pi including Z.ai and Codex, Claude, Antigravity and Kiro under their existing local or relay constraints. Visit entries in order, then matching members in pool order. Apply nearestReasoning on every selection. Auto stays within healthy entries and respects order. Skip unavailable models, missing sign-ins, known limits and silent entries. My proposed silence rule excludes a model after two consecutive empty results until a successful probe or cooldown expiry.

## Attempt and recovery boundaries

Track text and tools per attempt, including failures delivered as terminal events. Whitespace without tools or assistant text counts as empty. Ignore empty final events when deciding whether work started. On quota, auth, unavailability or empty, try the next eligible candidate. Handle interrupted quota the same way. Preserve stale-token refresh. Treat 1308, usage or monthly limits, hit-your-N-hour limits, insufficient_quota and billing_error as quota before generic 429 handling. Parse explicit reset timestamps with their offset or UTC+8 for unlabeled Z.ai times. A window length alone gives no exact reset. Use configurable cooldown (proposed 1 hour). Retry 1302, request rate limits, too many requests and generic 429 on the same candidate after 20, 60 and 180 seconds with jitter, cancellable on Stop. Move on after exhaustion. Alert on missing/deleted profiles, auth and network failures.

Keep a durable limit per account or model as indicated by provider, scoped to the authorized profile. Check before each attempt. Every 10 minutes by default the owning service probes limited entries with a trivial prompt in isolation, without tools or conversation history. Only nonblank success clears a limit early. Record probe outcome. Expiry permits normal use. Reevaluate preferred order on the next turn.

Before starting work, restore the checkpoint and replay original input if needed. After work starts, preserve progress and use checkpointPoolAttempt and POOL_CONTINUATION_PROMPT only on a destination that can consume that context. A new harness needs its own session, event subscription, cancellation and correctly bound profile. Never pass opaque checkpoints between incompatible harnesses. If no safe continuation exists, record and alert the failure. Persist possible writes before tool dispatch. My recommendation is to treat uncertain writes as unsafe to replay, including arbitrary shell commands. Clear uncertainty only with evidence of no effect.

Persist one logical delivery ID and counters through restart. Requeue failed or interrupted automation deliveries for quota, exhausted transient retries, restart or empty at most twice, only when safe. Deduplicate claims on the execution owner. Keep original input and destination. Emit one final report per logical delivery. Give normal failed or interrupted queued items one safe retry, then mark failed, alert and drain the next item. Automation and report budgets replace generic queue retries for those items. Preserve explicit human Stop across restart, show paused reason and time, and distinguish it from update interruption. For old pauses without reliable provenance, surface the ambiguity and alert instead of silently undoing a possible Stop.

## Report ledger

Keep automation_team_reports as destination configuration. Create one durable ledger record per logical report at run completion with original final text from that run, timestamps, team, intended chats, request, work, turn and outbox links. Reconcile missed completion callbacks on startup. Advance from run finished through handed to assistant, assistant answered, sent to chat and confirmed. Record skips for bypass. Reuse stable team request and outbox IDs. Sent means dispatch attempted. Confirm only after Telegram returns a message ID for every part in every intended chat. This proves API acceptance, not human reading. Leave uncertain sends visible and never blindly resend. Retry definite rejections through existing outbox handling.

For an empty Chief answer try the next usable model once. If absent or still unsuccessful, send the original final text directly. The per-automation “post the run's answer as written” option goes straight to the same outbox without any model, prefix or rewriting. Preserve exact text across message splits. Never send placeholder text or substitute an earlier turn. Missing source text or destination remains an explicit delivery failure.

Show a warning alongside report instructions that raw run output can reach the configured chats after an empty Chief reply, even when instructions request summarization or redaction. Respect existing destination permissions on every dispatch. Do not expand a selected chat to the whole team.

## Alerts and visibility

For shared pools my proposed routing sends profile details only to the owner's authorized channels. Affected operators see the model, pool and impact on their own runs through their own channels. Deduplicate within each audience on its responsible node.

Settings → Alerts selects authorized Telegram groups, ntfy topics and in-app notifications. Use existing server credentials and direct channel clients independently of models. Persist episodes keyed by owner, condition, subject and first failure since success. Enqueue one opening and one resolution per channel, survive restarts, retry definite delivery failures and expose uncertain results. Sanitize error text and omit secrets and prompt bodies. Evaluate transitions immediately and reconcile timers every minute on the responsible node.

| Condition | Include |
| --- | --- |
| Enabled automation's last three finished runs failed within 30 minutes | Name, count, last error, model and pool |
| Queued over 30 minutes without a subsequent start | Name, waiting count and last start |
| Limit recorded | Provider, model, reset and replacement or none |
| Preferred entry displaced or restored | From, to and time |
| Team queue paused over 15 minutes | Assistant, reason and waiting count |
| Report unconfirmed 15 minutes after finish | Automation, run and last step |
| Two consecutive empties by assistant or model | Assistant and model |
| Dispatched or running over 60 minutes | Assistant and start time |

Resolve when the underlying condition clears. Use the return to preferred as the failover resolution. Also alert on exhausted queue retries and unavailable members. Show effective order, pool, selected entry, skipped entries with reasons and retries on each run and turn in the list and transcript header. Show ready, limited until local time, signed out and latest probe in pool details. Export the same effective settings as permission-scoped JSON per automation.

## Verification

Use isolated fixtures, synthetic profiles, fake clocks and stub transports. Cover legacy migration and sync, every override surface, GLM reasoning, cross-harness cancellation and partial work, interrupted quota, transient backoff, silence and restoration, durable retry caps, Stop versus restart, all alert thresholds and resolutions across restart. Exercise a successful run through empty Chief retry, direct fallback, multipart receipts and uncertain delivery. Verify bypass and alerts with all models offline. Run typecheck, build and relevant server and UI suites. Implementation file layout and internal storage details remain builder choices.
