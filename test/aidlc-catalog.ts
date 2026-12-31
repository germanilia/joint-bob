// A small stand-in for AWS's stage data, in the place an agent's folder has it.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const STAGES = [
  ["0.1", "state-init", "initialization", "State Initialization"],
  ["1.1", "intent-capture", "ideation", "Intent Capture"],
  ["2.3", "requirements-analysis", "inception", "Requirements Analysis"],
  ["3.5", "code-generation", "construction", "Code Generation"],
] as const;

const run = (slugs: string[]) => ({ stages: Object.fromEntries(STAGES.map(([, slug]) => [slug, slugs.includes(slug) ? "EXECUTE" : "SKIP"])) });

export function writeAidlcCatalog(folder: string): void {
  const data = path.join(folder, ".claude", "tools", "data");
  const scopes = path.join(folder, ".claude", "scopes");
  mkdirSync(data, { recursive: true });
  mkdirSync(scopes, { recursive: true });
  writeFileSync(path.join(data, "stage-graph.json"), JSON.stringify(STAGES.map(([number, slug, phase, name]) => ({ number, slug, phase, name, execution: slug === "requirements-analysis" ? "CONDITIONAL" : "ALWAYS" }))));
  writeFileSync(path.join(data, "scope-grid.json"), JSON.stringify({
    feature: run(["state-init", "intent-capture", "requirements-analysis", "code-generation"]),
    bugfix: run(["state-init", "requirements-analysis", "code-generation"]),
    express: run(["state-init", "code-generation"]),
  }));
  writeFileSync(path.join(scopes, "aidlc-feature.md"), "---\nname: feature\ndescription: Full lifecycle for new features\n---\n");
}

export function writeAwsState(folder: string, scope: string, marks: Record<string, string>): void {
  const intent = path.join(folder, "aidlc", "spaces", "default", "intents", "260101-work");
  mkdirSync(intent, { recursive: true });
  const lines = Object.entries(marks).map(([slug, mark]) => `- [${mark}] ${slug} — EXECUTE`);
  writeFileSync(path.join(intent, "aidlc-state.md"), `# AI-DLC State Tracking\n- **Scope**: ${scope}\n- **Depth**: Minimal\n\n## Stage Progress\n${lines.join("\n")}\n`);
}
