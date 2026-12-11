import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { conversationDraftPath } from "../../conversation-records.js";
import { parseCompletedJsonl } from "../../jsonl.js";
import { codexTranscriptRoot, ownsCodexTranscript } from "../codex.harness.js";
import { HarnessForkError, type HarnessFork } from "../fork.js";

export const snapshotCodexFork: HarnessFork = (options) => {
  if (options.draft) return { sessionPath: conversationDraftPath("codex", options.newSessionId), files: [] };
  const source = options.sessionPath.slice("codex:".length);
  const root = codexTranscriptRoot();
  const destination = path.join(root, `${options.newSessionId}.jsonl`);
  if (!options.sessionPath.startsWith("codex:") || !ownsCodexTranscript(source) || !ownsCodexTranscript(destination)
    || path.basename(destination, ".jsonl") !== options.newSessionId || !lstatSync(root).isDirectory() || !lstatSync(source).isFile()) {
    throw new HarnessForkError(409, "Codex fork requires a regular local transcript.");
  }
  const [header, ...entries] = parseCompletedJsonl(readFileSync(source, "utf8")).map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new HarnessForkError(409, "Invalid Codex transcript entry.");
    return value as Record<string, unknown>;
  });
  if (header?.type !== "joint-bob-codex" || header.id !== options.sessionId) throw new HarnessForkError(409, "Invalid Codex fork source transcript.");
  const records = [{ ...header, id: options.newSessionId, cwd: options.project.path, createdAt: options.timestamp },
    ...entries.filter((entry) => entry.type !== "thread" && entry.type !== "title"), { type: "title", title: options.title }];
  // The fork owns a new native thread. It starts with the saved Joint Bob history, not a link to the source thread.
  return { sessionPath: `codex:${destination}`, files: [{ destination, contents: records.map((record) => JSON.stringify(record)).join("\n") + "\n" }] };
};
