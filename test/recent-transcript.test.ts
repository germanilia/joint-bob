import assert from "node:assert/strict";
import { test } from "node:test";
import { completedTurnsDuration, recentTranscriptMessages } from "../src/conversation-segments.js";
import { completedConversationDuration } from "../public/app/chat-time.js";
import type { ChatMessage } from "../src/types.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString();
function turns(count: number, toolsPerTurn = 2): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let turn = 0; turn < count; turn++) {
    const base = turn * 10;
    messages.push({ id: `u${turn}`, role: "user", text: `question ${turn}`, timestamp: at(base) } as ChatMessage);
    for (let tool = 0; tool < toolsPerTurn; tool++) messages.push({ id: `t${turn}.${tool}`, role: "toolResult", text: "x".repeat(10), timestamp: at(base + 1 + tool) } as ChatMessage);
    messages.push({ id: `a${turn}`, role: "assistant", text: `answer ${turn}`, timestamp: at(base + 5) } as ChatMessage);
  }
  return messages;
}

test("a conversation opens on its newest messages, from the start of a turn, and says how many came before", () => {
  const messages = turns(50); // 200 messages, 4 a turn
  const opening = recentTranscriptMessages(messages, { messages: 30, characters: 1_000_000 });
  assert.equal(opening.messages[0].role, "user", "it starts with the question of a turn");
  assert.ok(opening.messages.length <= 30 && opening.messages.length > 24, `${opening.messages.length} messages`);
  assert.equal(opening.earlier + opening.messages.length, messages.length);
  assert.deepEqual(opening.messages.at(-1), messages.at(-1));
  // The page adds the earlier turns' time to the conversation's: together they are the whole conversation's.
  assert.equal(opening.earlierDurationMs + completedConversationDuration(opening.messages), completedConversationDuration(messages));
});

test("a conversation within the limits opens whole, and the characters limit counts too", () => {
  const short = turns(3);
  assert.deepEqual(recentTranscriptMessages(short), { messages: short, earlier: 0, earlierDurationMs: 0 });
  const long = turns(10).map((message) => ({ ...message, text: "y".repeat(1_000) }));
  const opening = recentTranscriptMessages(long, { messages: 1_000, characters: 9_000 });
  assert.ok(opening.messages.length <= 9 && opening.earlier > 0);
  assert.equal(opening.messages[0].role, "user");
});

test("one turn longer than the limits opens where the limits end", () => {
  const messages = turns(1, 300);
  const opening = recentTranscriptMessages(messages, { messages: 50, characters: 1_000_000 });
  assert.equal(opening.messages.length, 50);
  assert.equal(opening.earlier, messages.length - 50);
});

test("the server counts a conversation's time the way the page does", () => {
  const messages = [...turns(4), { id: "late", role: "assistant", text: "", timestamp: "not a time" } as ChatMessage];
  assert.equal(completedTurnsDuration(messages), completedConversationDuration(messages));
  assert.equal(completedTurnsDuration([]), 0);
});
