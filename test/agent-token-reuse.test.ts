import assert from "node:assert/strict";
import test from "node:test";
import { ReusedAgentTokens } from "../src/agent-token-reuse.js";

test("agent tokens are reused for a day per key and forgotten with their conversation or project", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const tokens = new ReusedAgentTokens();
  let minted = 0;
  const mint = () => `token-${++minted}`;
  assert.equal(tokens.token("p", "c", "p/c", mint), "token-1");
  assert.equal(tokens.token("p", "c", "p/c", mint), "token-1");
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.equal(tokens.token("p", "c", "p/c", mint), "token-2", "a day later the conversation mints again");
  assert.equal(tokens.token("p", "d", "p/d", mint), "token-3");
  tokens.forget("p", "c");
  assert.equal(tokens.token("p", "c", "p/c", mint), "token-4");
  assert.equal(tokens.token("p", "d", "p/d", mint), "token-3", "other conversations keep theirs");
  tokens.forget("p");
  assert.equal(tokens.token("p", "d", "p/d", mint), "token-5");
});
