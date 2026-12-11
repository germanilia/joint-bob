# Native Codex implementation plan

**Goal:** Add OpenAI Codex alongside Pi as a Joint Bob engine, in the same conversation and automation UI.

**Architecture:** Run `codex app-server` over private stdio under the selected execution account. Use its account and model RPCs rather than Pi discovery. Keep a Joint Bob transcript and a separate local native thread checkpoint; a missing checkpoint on another node starts a fresh native thread with handoff context.

**Constraints:** Keep Pi unchanged. Never migrate Pi credentials or sync Codex credentials. Keep the Codex picker option disabled until the node has explicitly opted in and has a usable native sign-in. Do not silently weaken tool policy or sandboxing.

- [x] Register Codex with the shared harness registry and readiness API; verify configured and unconfigured states and picker model options.
- [x] Verify App Server framing, paged model discovery, images, streaming, stop, transcript load, compaction, and fork snapshots with isolated fixtures. Verify discovery, streaming, restart/resume, and interruption against the real CLI with a loopback model endpoint.
- [ ] Add native ChatGPT sign-in initiated from Settings > Harnesses > OpenAI Codex, with progress, cancellation, and confirmation in Joint Bob. Use the provider-hosted authorization page only for approval; no terminal setup or copied Pi credentials. Ship the updated app to the execution node before asking anyone to sign in. Verify account-scoped model discovery after login.
- [ ] Test switching from an existing engine and interrupted-turn recovery.
- [ ] Replace preview tools with managed tool calls that pass through Joint Bob's authorization and supervision before any action. Native hooks alone are insufficient: Codex documents that a PreToolUse hook timeout or error can allow execution. Do not relax Guardian checks for Codex.
- [ ] Route per-project instructions, managed skills, MCP, browser and secrets by ownership, and verify project resource isolation and approval enforcement. Test both signed-out behavior and a permitted tool call with synthetic credentials.
- [ ] Verify automations, worktrees, restart and node handoff, task supervision, and usage accounting. Run the existing harness and picker regression suites before enabling outside the preview.
