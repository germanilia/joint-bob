// AWS's stages and its Stage-by-Scope Matrix, which says which of them each track runs. Both are read from AWS's own data,
// so a new AWS release brings its own matrix along.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIDLC_WORK_TYPES } from "./schema.js";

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

/** AWS runs its setup stages whatever the track, so a person cannot leave them out. */
export const isSetupStage = (stage: { phase: string }) => stage.phase === "initialization";

/** The matrix's column for a track: the stages it runs, in order. */
export function trackStages(data: Catalog, track: string): string[] {
  const column = data.grid[scopeOf(track)]?.stages ?? {};
  return data.stages.filter((stage) => column[stage.slug] === "EXECUTE").map((stage) => stage.slug);
}

/** What the new conversation dialog offers: every stage, and which of them each kind of work starts with. */
export function stageChoices(data: Catalog) {
  return {
    stages: data.stages.map((stage) => ({ slug: stage.slug, name: stage.name, phase: stage.phase, conditional: stage.execution === "CONDITIONAL", required: isSetupStage(stage) })),
    tracks: Object.fromEntries(AIDLC_WORK_TYPES.filter((type) => type.id !== "auto").map((type) => [type.id, trackStages(data, type.id)])),
  };
}

/** A person's ticks as the stages that run, in order. Null when they are the track's own. */
export function chosenStages(data: Catalog, track: string, ticked: string[]): string[] | null {
  const unknown = ticked.filter((slug) => !data.stages.some((stage) => stage.slug === slug));
  if (unknown.length) throw new AidlcStageChoiceError(`Unknown stages: ${unknown.join(", ")}`);
  const run = data.stages.filter((stage) => isSetupStage(stage) || ticked.includes(stage.slug));
  if (run.every(isSetupStage)) throw new AidlcStageChoiceError("Choose at least one stage");
  const chosen = run.map((stage) => stage.slug);
  return chosen.join() === trackStages(data, track).join() ? null : chosen;
}

export class AidlcStageChoiceError extends Error {}

/** Stages as lines of a launch message, by phase. A `*` marks one AWS leaves out when its condition does not hold. */
export function stageLines(data: Catalog, slugs: string[]): string {
  const run = data.stages.filter((stage) => slugs.includes(stage.slug));
  return [...new Set(run.map((stage) => stage.phase))].map((phase) => {
    const names = run.filter((stage) => stage.phase === phase).map((stage) => `\`${stage.slug}\`${stage.execution === "CONDITIONAL" ? "*" : ""}`);
    return `   - ${phase}: ${names.join(", ")}`;
  }).join("\n");
}
