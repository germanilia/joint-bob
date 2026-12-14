// Automation phase plan. A small LLM splits an automation's instructions into named phases
// automatically or on request; the plan is stored on the automation,
// versioned, and every phase is a checkpoint: during a run, the decision model estimates which
// phase is active; after a run ends, the decision model answers, per phase, whether the run's
// transcript shows it was met, missed, or is uncertain.
import { z } from "zod";

/** One planned phase: a name for people and one question the decision model answers after a run. */
export const automationPhaseSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/, "A phase id is a short lowercase slug").max(40),
  name: z.string().trim().min(1).max(80),
  question: z.string().trim().min(1).max(400),
}).strict();
export type AutomationPhase = z.infer<typeof automationPhaseSchema>;

export const automationPlanSchema = z.object({
  /** Automatically generated checkpoints are observational until edited. */
  automatic: z.boolean().optional(),
  version: z.number().int().min(1),
  phases: z.array(automationPhaseSchema).max(12),
  draftedAt: z.string().datetime().nullable().default(null),
}).strict();
export type AutomationPlan = z.infer<typeof automationPlanSchema>;

export const automationCharacterSchema = z.enum(["alex", "maya", "jonah"]);
export type AutomationCharacter = z.infer<typeof automationCharacterSchema>;

/** Cast of the films, for the picker and the cards; null means auto — Joint Bob spreads the cast. */
export const CHARACTERS: Record<AutomationCharacter, { name: string; blurb: string; skin: string; hair: string; top: string; eye: string; lips: string; glasses: boolean; earring: string | null; style: "short" | "bun" | "curly" }> = {
  alex: { name: "Alex", blurb: "hoodie and round glasses", skin: "#f6cdae", hair: "#5a3a2a", top: "#86d8c0", eye: "#2d211b", lips: "#b5584a", glasses: true, earring: null, style: "short" },
  maya: { name: "Maya", blurb: "jumper, bun, earrings", skin: "#c98f6b", hair: "#2c201b", top: "#f7bd5d", eye: "#22180f", lips: "#9c4a3e", glasses: false, earring: "#37cfab", style: "bun" },
  jonah: { name: "Jonah", blurb: "jumper, curls, beard", skin: "#efc4a2", hair: "#8a4f2c", top: "#9dbcf0", eye: "#2a1d14", lips: "#a85546", glasses: false, earring: null, style: "curly" },
};

/** The face a worker wears when its automation has none of its own: spread across the cast by id. */
export function autoCharacter(automationId: string): AutomationCharacter {
  let hash = 0;
  for (const byte of automationId) hash = (hash * 31 + byte.charCodeAt(0)) >>> 0;
  return (["alex", "maya", "jonah"] as const)[hash % 3];
}

export function characterOf(automationId: string, character: string | null | undefined): AutomationCharacter {
  return character && character in CHARACTERS ? character as AutomationCharacter : autoCharacter(automationId);
}

export function parsePlan(json: unknown): AutomationPlan | null {
  const parsed = automationPlanSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function parsePlanText(text: string | null | undefined): AutomationPlan | null {
  if (!text) return null;
  try { return parsePlan(JSON.parse(text)); } catch { return null; }
}

/** The verdict the decision model may give per phase after a run. */
export type PhaseVerdict = { choice: "met" | "missed" | "uncertain" | "not_applicable"; confidence: number; reason?: string };

export function parseVerdict(value: unknown): PhaseVerdict | null {
  if (!value || typeof value !== "object") return null;
  const { choice, confidence, reason } = value as Record<string, unknown>;
  if ((choice !== "met" && choice !== "missed" && choice !== "uncertain" && choice !== "not_applicable") || typeof confidence !== "number") return null;
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { choice, confidence, ...(typeof reason === "string" && reason.trim() ? { reason } : {}) };
}

/** Turns a phase name into a valid lowercase slug id, ensuring uniqueness against existing ids. */
export function slugifyPhaseId(name: string, used: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "") || "phase";
  const trimmed = base.slice(0, 34);
  if (!used.has(trimmed)) { used.add(trimmed); return trimmed; }
  for (let i = 2; i < 100; i++) {
    const candidate = `${trimmed}_${i}`;
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
  const fallback = `phase_${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

/** Formats an automation's phase plan as a clear checklist to guide execution when present. */
export function formatPlanGuidance(plan: AutomationPlan | null | undefined): string {
  // Unreviewed checkpoints describe progress and must never add instructions to a run.
  if (!plan?.phases.length || plan.automatic) return "";
  const lines = plan.phases.map((phase, index) => `${index + 1}. ${phase.name} — ${phase.question}`);
  return `Follow these planned phases in order (plan v${plan.version}):\n${lines.join("\n")}`;
}
