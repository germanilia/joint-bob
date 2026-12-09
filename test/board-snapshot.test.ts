import assert from "node:assert/strict";
import test from "node:test";
import { forgetBoardSnapshots, readBoardSnapshot, saveBoardSnapshot } from "../public/app/board-snapshot.js";

function memoryStorage(limit = Infinity) {
  const items = new Map<string, string>();
  return {
    items,
    get length() { return items.size; },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error("QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => { items.delete(key); },
  };
}

const card = (id: string) => ({ projectId: "p1", conversationId: id, column: "running", title: `Conversation ${id}` });

test("a saved board is read back for the same account only", () => {
  const storage = memoryStorage();
  assert.equal(saveBoardSnapshot("account-a", [card("1")], [card("2")], { storage, now: 1_000, force: true }), true);
  assert.deepEqual(readBoardSnapshot("account-a", { storage, now: 2_000 }), { cards: [card("1")], earlier: [card("2")], savedAt: 1_000 });
  assert.equal(readBoardSnapshot("account-b", { storage, now: 2_000 }), null, "another account sees nothing");
  assert.equal(readBoardSnapshot("", { storage, now: 2_000 }), null, "nobody signed in sees nothing");
});

test("a board older than a day is not used", () => {
  const storage = memoryStorage();
  saveBoardSnapshot("account-a", [card("1")], null, { storage, now: 0, force: true });
  assert.ok(readBoardSnapshot("account-a", { storage, now: 23 * 60 * 60_000 }));
  assert.equal(readBoardSnapshot("account-a", { storage, now: 25 * 60 * 60_000 }), null);
});

test("frequent board reads are written down at most every 15 seconds unless forced", () => {
  const storage = memoryStorage();
  assert.equal(saveBoardSnapshot("account-a", [card("1")], null, { storage, now: 100_000, force: true }), true);
  assert.equal(saveBoardSnapshot("account-a", [card("2")], null, { storage, now: 105_000 }), false);
  assert.equal(readBoardSnapshot("account-a", { storage, now: 105_000 })?.cards[0].conversationId, "1");
  assert.equal(saveBoardSnapshot("account-a", [card("3")], null, { storage, now: 106_000, force: true }), true);
  assert.equal(saveBoardSnapshot("account-a", [card("4")], null, { storage, now: 125_000 }), true);
  assert.equal(readBoardSnapshot("account-a", { storage, now: 125_000 })?.cards[0].conversationId, "4");
});

test("signing out removes every account's board and nothing else", () => {
  const storage = memoryStorage();
  storage.setItem("jb.appearance", "{}");
  saveBoardSnapshot("account-a", [card("1")], null, { storage, now: 1, force: true });
  saveBoardSnapshot("account-b", [card("2")], null, { storage, now: 2, force: true });
  forgetBoardSnapshots({ storage });
  assert.equal(readBoardSnapshot("account-a", { storage, now: 3 }), null);
  assert.equal(readBoardSnapshot("account-b", { storage, now: 3 }), null);
  assert.deepEqual([...storage.items.keys()], ["jb.appearance"]);
});

test("a large Earlier list is cut to its newest rows, and full storage keeps nothing instead of failing", () => {
  const storage = memoryStorage();
  const earlier = Array.from({ length: 6_000 }, (_, index) => ({ ...card(String(index)), summary: "x".repeat(300) }));
  assert.equal(saveBoardSnapshot("account-a", [card("board")], earlier, { storage, now: 1, force: true }), true);
  const kept = readBoardSnapshot("account-a", { storage, now: 2 });
  assert.equal(kept?.earlier?.length, 300);
  assert.equal(kept?.earlier?.[0].conversationId, "0");

  const full = memoryStorage(10);
  full.setItem("jb.board-snapshot.v1:account-a", "old");
  assert.equal(saveBoardSnapshot("account-a", [card("1")], null, { storage: full, now: 1, force: true }), false);
  assert.equal(full.getItem("jb.board-snapshot.v1:account-a"), null, "a stale board is not left behind");
  assert.equal(readBoardSnapshot("account-a", { storage: memoryStorage(), now: 1 }), null);
});

test("an unreadable snapshot is ignored", () => {
  const storage = memoryStorage();
  storage.setItem("jb.board-snapshot.v1:account-a", "{not json");
  assert.equal(readBoardSnapshot("account-a", { storage, now: 1 }), null);
  storage.setItem("jb.board-snapshot.v1:account-a", JSON.stringify({ savedAt: 1, cards: "nope" }));
  assert.equal(readBoardSnapshot("account-a", { storage, now: 1 }), null);
});
