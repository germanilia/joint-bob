// The last board this browser read, kept per account so Home and the Inbox draw at once when the page opens,
// instead of "Loading…" while the machine answers (on a busy machine after a restart that took 15 seconds).
// The board read that follows replaces it. It is removed when the person signs out or is signed out, is not
// used after a day, and keeps at most EARLIER_LIMIT of the older conversations when the whole list is large.

const SNAPSHOT_KEY_PREFIX = "jb.board-snapshot.v1:";
const MAX_AGE_MS = 24 * 60 * 60_000;
/** Above this many characters, Earlier is cut to its newest conversations. */
const LARGE = 1_500_000;
const EARLIER_LIMIT = 300;
/** A board read many times a minute is written down at most this often. */
const SAVE_EVERY_MS = 15_000;

const SNAPSHOT_KEY = (accountId) => `${SNAPSHOT_KEY_PREFIX}${accountId}`;
const defaultStorage = () => { try { return globalThis.localStorage; } catch { return undefined; } };
let savedAt = 0;

/** The snapshot of this account, or null when there is none, it is too old or it cannot be read. */
export function readBoardSnapshot(accountId, { storage = defaultStorage(), now = Date.now() } = {}) {
  if (!accountId || !storage) return null;
  try {
    const raw = storage.getItem(SNAPSHOT_KEY(accountId));
    if (!raw) return null;
    const snapshot = JSON.parse(raw);
    if (!snapshot || !Array.isArray(snapshot.cards) || typeof snapshot.savedAt !== "number" || now - snapshot.savedAt > MAX_AGE_MS) return null;
    return { cards: snapshot.cards, earlier: Array.isArray(snapshot.earlier) ? snapshot.earlier : null, savedAt: snapshot.savedAt };
  } catch { return null; }
}

/** Writes down what a board read gave, at most every SAVE_EVERY_MS unless `force`. `earlier` null keeps none. */
export function saveBoardSnapshot(accountId, cards, earlier, { storage = defaultStorage(), now = Date.now(), force = false } = {}) {
  if (!accountId || !storage || (!force && now - savedAt < SAVE_EVERY_MS)) return false;
  savedAt = now;
  try {
    let text = JSON.stringify({ savedAt: now, cards, earlier });
    if (text.length > LARGE && Array.isArray(earlier)) text = JSON.stringify({ savedAt: now, cards, earlier: earlier.slice(0, EARLIER_LIMIT) });
    storage.setItem(SNAPSHOT_KEY(accountId), text);
    return true;
  } catch {
    // Full or private storage: the page just reads the board as before.
    try { storage.removeItem(SNAPSHOT_KEY(accountId)); } catch { /* nothing kept */ }
    return false;
  }
}

/** Removes every account's snapshot: on sign-out nothing of the person's conversations stays in this browser. */
export function forgetBoardSnapshots({ storage = defaultStorage() } = {}) {
  savedAt = 0;
  if (!storage) return;
  try {
    const keys = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(SNAPSHOT_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key); // each a SNAPSHOT_KEY
  } catch { /* storage unavailable: nothing was kept */ }
}
