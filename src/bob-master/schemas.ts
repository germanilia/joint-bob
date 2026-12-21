import { ModelOutput } from "./output.js";

export type PlannerSchema = "interact" | "guide" | "plan" | "memory" | "learn" | "selectLinks" | "readPage" | "export" | "reply";

const interactKinds = [
  "press", "set", "add", "done", "blocked", "wait", "look", "collect", "find", "report",
  "select", "confirm", "showMenu", "inspectMenu", "increment", "decrement", "scrollDown",
  "scrollUp", "click", "returnKey", "tabKey", "downKey", "upKey", "raise", "continue",
];

const interactOutcomes = ["observed", "pass", "fail", "inconclusive"];

function strictObject(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false };
}

const openAiSchemas: Record<PlannerSchema, { description: string; parameters: Record<string, unknown>; strict: boolean }> = {
  interact: {
    description: "Return one next desktop interaction action, report, done, blocked, wait, look, collect, find, or continue.",
    strict: true,
    parameters: strictObject({
      kind: { type: "string", enum: interactKinds },
      index: { type: ["integer", "null"] },
      value: { type: ["string", "null"] },
      reply: { type: ["string", "null"] },
      irreversible: { type: ["boolean", "null"] },
      links: { type: ["integer", "null"] },
      outcome: { type: ["string", "null"], enum: [...interactOutcomes, null] },
      expected: { type: ["string", "null"] },
      actual: { type: ["string", "null"] },
      evidence: { type: ["array", "null"], items: { type: "integer" } },
      reason: { type: ["string", "null"] },
    }),
  },
  guide: {
    description: "Return one short read-only on-screen guidance instruction.",
    strict: true,
    parameters: strictObject({
      kind: { type: "string", enum: ["guide"] },
      reply: { type: "string" },
      index: { type: ["integer", "null"] },
    }),
  },
  plan: {
    description: "Return either steps to execute or a reply string.",
    strict: false,
    parameters: {
      type: "object",
      properties: {
        steps: { type: "array", items: { type: "object", additionalProperties: true } },
        reply: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  memory: {
    description: "Return long-term memory changes.",
    strict: true,
    parameters: strictObject({
      changes: {
        type: "array",
        items: strictObject({
          key: { type: "string" },
          value: { type: ["string", "null"] },
        }),
      },
    }),
  },
  learn: {
    description: "Describe a reusable workflow learned from a completed run, or skip.",
    strict: false,
    parameters: {
      type: "object",
      properties: {
        skip: { type: "boolean" },
        say: { type: "string" },
        values: { type: "object", additionalProperties: true },
        same: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  selectLinks: {
    description: "Return matching zero-based link indices.",
    strict: true,
    parameters: strictObject({
      linkIndices: { type: "array", items: { type: "integer" } },
    }),
  },
  readPage: {
    description: "Return a page answer and optional matching linkIndices.",
    strict: true,
    parameters: strictObject({
      reply: { type: "string" },
      linkIndices: { type: ["array", "null"], items: { type: "integer" } },
    }),
  },
  export: {
    description: "Return the verbatim search query and optional quantity phrase, or null fields if ambiguous.",
    strict: true,
    parameters: strictObject({
      query: { type: ["string", "null"] },
      quantity: { type: ["string", "null"] },
    }),
  },
  reply: {
    description: "Return the requested reply object.",
    strict: true,
    parameters: strictObject({
      reply: { type: "string" },
    }),
  },
};

export function openAiToolFor(schema?: PlannerSchema) {
  if (!schema) {
    return {
      type: "function",
      name: "submit_response",
      description: "Return the requested JSON object.",
      parameters: { type: "object", additionalProperties: true },
    };
  }
  const spec = openAiSchemas[schema];
  return {
    type: "function",
    name: "submit_response",
    description: spec.description,
    parameters: spec.parameters,
    strict: spec.strict,
  };
}

const interactFieldsByKind: Record<string, Set<string>> = {
  report: new Set(["kind", "outcome", "expected", "actual", "evidence", "steps"]),
  continue: new Set(["kind", "reason"]),
  look: new Set(["kind"]),
  collect: new Set(["kind", "links"]),
  wait: new Set(["kind"]),
  find: new Set(["kind", "value"]),
  done: new Set(["kind", "reply"]),
  blocked: new Set(["kind", "reply"]),
  set: new Set(["kind", "index", "value", "irreversible"]),
  add: new Set(["kind", "index", "value", "irreversible"]),
};
const defaultInteractFields = new Set(["kind", "index", "irreversible"]);

// Strip top-level null properties emitted by OpenAI strict schemas so Zod .optional() fields pass.
// For interact, also drop fields belonging to other union branches (e.g. gemini-4-live adding "expected" to "set").
// Never strip null inside memory.changes[i].value, where null explicitly forgets a preference.
export function normalizeStructuredArgs(value: unknown, schema?: PlannerSchema): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const allowed = schema === "interact" && typeof record.kind === "string"
    ? (interactFieldsByKind[record.kind] ?? (interactKinds.includes(record.kind) ? defaultInteractFields : undefined))
    : undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (entry === null) continue;
    if (allowed && !allowed.has(key)) continue;
    cleaned[key] = entry;
  }
  return cleaned;
}

const geminiDeclarations = [
  {
    name: "submit_interact",
    description: "Return one next desktop interaction action, report, done, blocked, wait, look, collect, find, or continue.",
    parameters: {
      type: "OBJECT",
      properties: {
        kind: { type: "STRING", enum: interactKinds },
        index: { type: "INTEGER" },
        value: { type: "STRING" },
        reply: { type: "STRING" },
        irreversible: { type: "BOOLEAN" },
        links: { type: "INTEGER" },
        outcome: { type: "STRING", enum: interactOutcomes },
        expected: { type: "STRING" },
        actual: { type: "STRING" },
        evidence: { type: "ARRAY", items: { type: "INTEGER" } },
        reason: { type: "STRING" },
      },
      required: ["kind"],
    },
  },
  {
    name: "submit_guide",
    description: "Return one short read-only on-screen guidance instruction.",
    parameters: {
      type: "OBJECT",
      properties: {
        kind: { type: "STRING", enum: ["guide"] },
        reply: { type: "STRING" },
        index: { type: "INTEGER" },
      },
      required: ["kind", "reply"],
    },
  },
  {
    name: "submit_memory",
    description: "Return long-term memory changes.",
    parameters: {
      type: "OBJECT",
      properties: {
        changes: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              key: { type: "STRING" },
              value: { type: "STRING", nullable: true },
            },
            required: ["key"],
          },
        },
      },
      required: ["changes"],
    },
  },
  {
    name: "submit_links",
    description: "Return matching zero-based link indices.",
    parameters: {
      type: "OBJECT",
      properties: {
        linkIndices: { type: "ARRAY", items: { type: "INTEGER" } },
      },
      required: ["linkIndices"],
    },
  },
  {
    name: "submit_page",
    description: "Return a page answer and optional matching linkIndices.",
    parameters: {
      type: "OBJECT",
      properties: {
        reply: { type: "STRING" },
        linkIndices: { type: "ARRAY", items: { type: "INTEGER" } },
      },
      required: ["reply"],
    },
  },
  {
    name: "submit_json",
    description: "Return the requested JSON object encoded as a JSON string.",
    parameters: {
      type: "OBJECT",
      properties: {
        json: { type: "STRING", description: "The requested JSON object serialized as a valid JSON string." },
      },
      required: ["json"],
    },
  },
];

export function geminiLiveTools() {
  return [{ functionDeclarations: geminiDeclarations }];
}

export function geminiToolNameFor(schema?: PlannerSchema): string {
  switch (schema) {
    case "interact": return "submit_interact";
    case "guide": return "submit_guide";
    case "memory": return "submit_memory";
    case "selectLinks": return "submit_links";
    case "readPage": return "submit_page";
    default: return "submit_json";
  }
}

export function extractGeminiToolArgs(
  call: { name?: string; args?: Record<string, unknown> },
  schema?: PlannerSchema,
  output = new ModelOutput(),
): unknown {
  const args = call.args ?? {};
  if (call.name === "submit_json") {
    if (typeof args.json !== "string") throw new Error("Google Realtime returned an invalid JSON tool payload.");
    return normalizeStructuredArgs(output.finish(args.json), schema);
  }
  if (call.name === "submit_memory" && Array.isArray(args.changes)) {
    return {
      changes: args.changes.map(entry => {
        if (!entry || typeof entry !== "object") return entry;
        const item = entry as Record<string, unknown>;
        return "value" in item ? item : { ...item, value: null };
      }),
    };
  }
  return normalizeStructuredArgs(args, schema);
}
