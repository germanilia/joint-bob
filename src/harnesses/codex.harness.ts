import path from "node:path";
import { defineHarness } from "./contract.js";
import { runtimeHome } from "../account-runtime.js";
import { configuredSessionPath, localizeTranscript } from "./runtime-configuration.js";
import { codexProvider } from "./codex/models.js";
import { managedCodexExecutable } from "../codex-install.js";

export function codexDefaults(home: string) {
  return { executable: managedCodexExecutable(), configPath: path.join(home, ".joint-bob/codex/native"), sessionPath: path.join(home, ".joint-bob/codex/sessions") };
}

export function codexTranscriptRoot() {
  return configuredSessionPath("codex", codexDefaults(runtimeHome()).sessionPath);
}

export const codexTranscriptName = /^[a-zA-Z0-9_-]+\.jsonl$/;
export function ownsCodexTranscript(file: string): boolean {
  return path.dirname(path.resolve(file)) === path.resolve(codexTranscriptRoot()) && codexTranscriptName.test(path.basename(file));
}

function transcriptFile(value: string) {
  const file = value.slice("codex:".length);
  if (!value.startsWith("codex:") || !ownsCodexTranscript(file)) throw new Error("Invalid Codex session path.");
  return file;
}

export default defineHarness({
  id: "codex", label: codexProvider.label, order: 50,
  defaults: { provider: codexProvider.id, modelId: "default", thinkingLevel: "medium" },
  configuration: {
    defaults: codexDefaults, fixedProvider: codexProvider.id,
    update: { type: "codex" },
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    restartFields: ["executable", "configPath"],
  },
  runtime: async () => (await import("./codex/runtime.js")).default,
  models: async () => (await import("./codex/runtime.js")).codexPickerModels(),
  resources: async () => (await import("./codex/skills.js")).codexResources,
  fork: async () => (await import("./codex/fork.js")).snapshotCodexFork,
  paths: {
    newSession: "codex:new",
    ownsSession: (value) => value.startsWith("codex:") || value.startsWith("draft:codex:"),
    ownsTranscript: ownsCodexTranscript,
    transcriptFile,
    localize: (value, home) => localizeTranscript(value, home, ".joint-bob", "codex:", "OpenAI Codex"),
    sessionId: (value) => value.startsWith("codex:") && value.endsWith(".jsonl") ? path.basename(value, ".jsonl") : undefined,
  },
  sync: {
    transcriptRoot: codexTranscriptRoot,
    watchDirs: () => [codexTranscriptRoot()],
    transcriptCwd: async (file) => (await import("./codex/storage.js")).codexTranscriptCwd(file),
    sentByPerson: (entry) => entry.type === "message" && (entry.message as { role?: string } | undefined)?.role === "user",
  },
  sessions: {
    files: async (project) => (await (await import("./codex/storage.js")).listCodexSessions(project)).map(({ path: value }) => transcriptFile(value)),
    list: async (project) => (await import("./codex/storage.js")).listCodexSessions(project),
    refresh: async (project) => (await import("./codex/storage.js")).listCodexSessions(project),
    loadMessages: async (_project, value) => (await (await import("./codex/storage.js")).readCodexTranscript(transcriptFile(value))).messages,
  },
});
