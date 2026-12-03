# Conversation waits implementation plan

**Goal:** A confirmed, cancellable command wait resumes the original conversation once, even with its browser closed.

**Approved design:** `wait` takes a label, timeout, and command. The supervisor runs it on the conversation's execution node. Completion, failure, timeout, or interruption queues one internal result. A person can keep chatting or cancel just the wait; cancellation drops a pending result and never cancels the external CI run. Ordinary tasks never resume the agent.

- [ ] Add an integration test for a supervised wait, a headless resume with bounded result data, a timeout, and a queued result cancelled from the chat socket. Run it red.
- [ ] Add `wait --name LABEL --timeout SECONDS -- COMMAND ARGS` to the scoped task CLI and register the wait on the node before launching the supervisor task. Keep its deadline in the supervisor, independently of the chat server's lifecycle.
- [ ] Recover registered waits from the supervisor state, enqueue an idempotent result through the existing system prompt queue, and open the owner chat on loopback when no viewer is attached. Show the reply without a fake user message. Skip other automatic continuations while a wait is armed.
- [ ] Show the wait and its Cancel wait button in chat. Fence cancellation at the queue's starting boundary and wait for the supervisor's stop acknowledgement. Keep ordinary tasks silent.
- [ ] Verify integration, CLI, queue and supervisor behavior, typecheck, and integrate and push the verified change.
