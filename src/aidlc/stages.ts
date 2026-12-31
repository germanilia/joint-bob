// AWS's stages and its Stage-by-Scope Matrix, which says which of them each track runs. Both are read from AWS's own data,
// so a new AWS release brings its own matrix along.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** AWS has no hotfix scope (its lightest run that still deploys is "express") and spells security patch with a dash. */
const SCOPE_OF: Record<string, string> = { hotfix: "express", security_patch: "security-patch" };
export const scopeOf = (track: string) => SCOPE_OF[track] ?? track;

export interface Catalog {
  stages: Array<{ slug: string; number: string; name: string; phase: string; execution: string }>;
  grid: Record<string, { stages: Record<string, string> }>;
  folder: string;
}

/** AWS's data as an agent's folder has it, else as the AWS tool installed on this machine has it. */
export function catalog(folder: string): Catalog | null {
  const candidates = [".claude", ".codex", ".kiro"].map((agent) => path.join(folder, agent));
  const installed = path.join(os.homedir(), ".local", "share", "aidlc");
  const active = path.join(installed, "active-version");
  if (existsSync(active)) candidates.push(path.join(installed, "versions", readFileSync(active, "utf8").trim(), "runtime", "claude", ".claude"));
  for (const candidate of candidates) {
    const graph = path.join(candidate, "tools", "data", "stage-graph.json");
    const grid = path.join(candidate, "tools", "data", "scope-grid.json");
    if (!existsSync(graph) || !existsSync(grid)) continue;
    return { stages: JSON.parse(readFileSync(graph, "utf8")) as Catalog["stages"], grid: JSON.parse(readFileSync(grid, "utf8")) as Catalog["grid"], folder: candidate };
  }
  return null;
}

export function scopeDescription(data: Catalog, scope: string): string | null {
  const file = path.join(data.folder, "scopes", `aidlc-${scope}.md`);
  if (!existsSync(file)) return null;
  return /^description:\s*"?(.*?)"?\s*$/m.exec(readFileSync(file, "utf8"))?.[1] ?? null;
}

/** The matrix's column for a track, as lines of a launch message: what runs, in order, by phase. */
export function trackStageLines(data: Catalog, track: string): string {
  const column = data.grid[scopeOf(track)]!.stages;
  const run = data.stages.filter((stage) => column[stage.slug] === "EXECUTE");
  return [...new Set(run.map((stage) => stage.phase))].map((phase) => {
    const names = run.filter((stage) => stage.phase === phase).map((stage) => `\`${stage.slug}\`${stage.execution === "CONDITIONAL" ? "*" : ""}`);
    return `   - ${phase}: ${names.join(", ")}`;
  }).join("\n");
}
