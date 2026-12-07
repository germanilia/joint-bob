// The conversation namer every test node uses unless a test passes its own (see test/setup.mjs and conversation-naming.ts):
// naming a conversation after each turn must not open agent sessions a test did not ask for. It names nothing.
export default async () => "{}";
