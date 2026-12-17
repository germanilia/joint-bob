# Bob Master implementation plan

Bob Master is an opt-in Mac companion that accepts spoken and typed commands, runs saved workflows, and opens Joint Bob.

- Add validated, machine-local settings and an admin settings form. Include model connection tests, hotkeys, voice, authorized apps, and editable workflows.
- Resolve exact commands locally. Let a decision model choose among saved workflows and answer bounded verification questions. Validate every proposed plan against the same action schema before the companion receives it.
- Build the signed Mac companion on demand. Register global show, mute, and kill shortcuts. Use macOS speech recognition and Accessibility, recheck targets before applying input, and leave browser interaction inside Joint Bob's browser.
- Test model payloads with fixtures and test workflow resolution, input validation, cancellation, native compilation and packaging. Release through the existing versioned package workflow after verification.
