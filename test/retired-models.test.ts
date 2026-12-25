import assert from "node:assert/strict";
import test from "node:test";
import { currentClaudeModel, isRetiredModel } from "../src/retired-models.js";

 test("old model releases are retired across providers, but current tiers and aliases remain", () => {
  for (const [provider, id] of [
    ["anthropic", "claude-opus-4-8"], ["github-copilot", "claude-opus-5"],
    ["claude", "claude-sonnet-5"], ["anthropic", "claude-fable-5-1"],
    ["claude", "claude-opus-5-5"], ["anthropic", "claude-sonnet-5-5"], ["openai-codex", "gpt-6.2-astra"],
    ["anthropic", "claude-haiku-4-5"], ["claude", "claude-haiku-4-5-20251001"],
    ["openai-codex", "gpt-6.1-sol"], ["openai", "gpt-5.4-mini"], ["openai", "gpt-5-pro"],
    ["openai", "gpt-5.6-terra"], ["google", "gemini-3.8-flash"],
    ["zai", "glm-5.3-flash"], ["xai", "grok-4.6"],
    ["kimi-coding", "k3-256k"], ["github-copilot", "kimi-k3"], ["minimax", "MiniMax-M2.7-highspeed"],
  ]) assert.equal(isRetiredModel(provider, id), true, `${provider}/${id}`);
  for (const [provider, id] of [
    ["claude", "claude-opus-5-6"], ["anthropic", "claude-sonnet-5-6"], ["claude", "claude-haiku-5-5"], ["kiro", "claude-haiku-4.5"],
    ["kiro", "claude-opus-5.5"], ["kiro", "claude-sonnet-5.5"], ["kiro", "gpt-6.2-astra"], ["openai-codex", "gpt-6.3-astra"],
    ["claude", "opus"], ["openai-codex", "gpt-6.2-sol"],
    ["openai-codex", "gpt-6-luna"], ["openai-codex", "gpt-6.1-terra"], ["github-copilot", "gpt-6-luna-decisions"],
    ["openai", "gpt-6.2-astra-healthcare"], ["google", "gemini-4-neon"],
    ["google", "gemini-flash-latest"], ["zai", "glm-5.4"],
    ["xai", "grok-4.7"], ["kimi-coding", "k3.1-pro"],
    ["minimax", "MiniMax-M3"], ["kiro", "default"],
  ]) assert.equal(isRetiredModel(provider, id), false, `${provider}/${id}`);
});

test("a retired Claude release runs as its family alias; current releases and other IDs are kept", () => {
  for (const [saved, current] of [
    ["claude-opus-5-5", "opus"], ["claude-sonnet-5-5", "sonnet"], ["claude-opus-5", "opus"], ["claude-fable-5-1", "fable"],
    ["claude-opus-4-8", "opus"], ["claude-sonnet-5-5-20261201", "sonnet"],
    ["claude-haiku-4-5", "haiku"], ["claude-haiku-4-5-20251001", "haiku"],
    ["claude-opus-5-6", "claude-opus-5-6"], ["claude-fable-5-2", "claude-fable-5-2"], ["claude-haiku-5-5", "claude-haiku-5-5"],
    ["opus", "opus"], ["default", "default"], ["claude-opus-5.5", "claude-opus-5.5"], ["gpt-6.2-astra", "gpt-6.2-astra"],
  ]) assert.equal(currentClaudeModel(saved), current, saved);
});
