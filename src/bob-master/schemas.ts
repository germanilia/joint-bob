import { ModelOutput } from "./output.js";

export type PlannerSchema = "interact" | "guide" | "plan" | "memory" | "learn" | "notes" | "selectLinks" | "readPage" | "readWindow" | "moves" | "table" | "email" | "text" | "export" | "reply" | "appStep" | "asked" | "entries";

const interactKinds = [
  "press", "act", "set", "add", "command", "done", "blocked", "wait", "look", "collect", "find", "report",
  "select", "confirm", "showMenu", "inspectMenu", "increment", "decrement", "scrollDown",
  "scrollUp", "click", "returnKey", "tabKey", "downKey", "upKey", "escapeKey", "raise", "continue",
];

const interactOutcomes = ["observed", "pass", "fail", "inconclusive"];

// What may follow an action in one answer, see `following` in interaction.ts.
const followKinds = ["press", "act", "set", "add", "select", "confirm", "increment", "decrement", "returnKey", "tabKey", "downKey", "upKey", "click"];

// What Bob does with the mouse and the keyboard in a window he only sees, see `sight.ts`.
export const moveKinds = ["click", "doubleClick", "rightClick", "drag", "scroll", "keys", "type", "fill", "menu", "recipe"] as const, moveEnds = ["act", "done", "blocked", "wait"] as const;

function strictObject(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false };
}

// OpenAI /v1/realtime rejects tools[].strict ("Unknown parameter: 'response.tools[0].strict'."), so keep typed parameters without strict.
const openAiSchemas: Record<PlannerSchema, { description: string; parameters: Record<string, unknown> }> = {
  interact: {
    description: "Return the next desktop interaction action, with those that follow from the same list in then, or a report, done, blocked, wait, look, collect, find, or continue.",
    parameters: strictObject({
      kind: { type: "string", enum: interactKinds },
      label: { type: ["string", "null"] },
      index: { type: ["integer", "null"] },
      value: { type: ["string", "null"] },
      reply: { type: ["string", "null"] },
      irreversible: { type: ["boolean", "null"] },
      then: { type: ["array", "null"], items: strictObject({
        kind: { type: "string", enum: followKinds }, label: { type: "string" }, index: { type: "integer" }, value: { type: "string" }, irreversible: { type: "boolean" },
      }, ["kind", "label", "index"]) },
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
    parameters: strictObject({
      kind: { type: "string", enum: ["guide"] },
      reply: { type: "string" },
      index: { type: ["integer", "null"] },
    }),
  },
  plan: {
    description: "Return either steps to execute or a reply string.",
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
  notes: {
    description: "Return what a run showed about how the app or the website works, and the ids of earlier notes it showed to be wrong.",
    parameters: strictObject({
      notes: { type: "array", items: strictObject({ text: { type: "string" }, by: { type: "array", items: { type: "integer" } } }) },
      gone: { type: "array", items: { type: "string" } },
    }),
  },
  selectLinks: {
    description: "Return matching zero-based link indices.",
    parameters: strictObject({
      linkIndices: { type: "array", items: { type: "integer" } },
    }),
  },
  readPage: {
    description: "Return a page answer and optional matching linkIndices.",
    parameters: strictObject({
      reply: { type: "string" },
      linkIndices: { type: ["array", "null"], items: { type: "integer" } },
    }),
  },
  readWindow: {
    description: "Return what the window shows about the question, whether that answers it, and the answer.",
    parameters: strictObject({
      seen: { type: "string" },
      answered: { type: "boolean" },
      reply: { type: "string" },
    }),
  },
  moves: {
    description: "Return what the picture shows about the goal, and what to do there next with the mouse and the keyboard, or a reply.",
    parameters: strictObject({
      seen: { type: "string" },
      asks: { type: "string" },
      kind: { type: "string", enum: moveEnds },
      moves: { type: ["array", "null"], items: strictObject({
        do: { type: "string", enum: moveKinds }, what: { type: "string" }, x: { type: "integer" }, y: { type: "integer" },
        toX: { type: "integer" }, toY: { type: "integer" }, value: { type: "string" }, irreversible: { type: "boolean" },
      }, ["do", "what", "value", "irreversible"]) },
      reply: { type: ["string", "null"] },
    }),
  },
  table: {
    description: "Return a table: the name of each column, and the values of each row in the same order.",
    parameters: strictObject({
      columns: { type: "array", items: { type: "string" } },
      rows: { type: "array", items: { type: "array", items: { type: "string" } } },
    }),
  },
  email: {
    description: "Return an email: its subject, its text, whether the text that is held goes in below it, and who it is for.",
    parameters: strictObject({
      subject: { type: "string" },
      text: { type: "string" },
      held: { type: "boolean" },
      to: { type: "array", items: { type: "string" } },
    }),
  },
  text: {
    description: "Return a text as a whole, the way it is to stand there.",
    parameters: strictObject({ text: { type: "string" } }),
  },
  asked: {
    description: "Return which entries a request is about: their kind, the first and the last day where days are given, and whether it picks them by their number or rank.",
    parameters: strictObject({ what: { type: "string" }, from: { type: ["string", "null"] }, to: { type: ["string", "null"] }, ranked: { type: ["boolean", "null"] } }),
  },
  entries: {
    description: "Return the numbers of the lines of a list that are meant.",
    parameters: strictObject({ lines: { type: "array", items: { type: "integer" } } }),
  },
  export: {
    description: "Return the verbatim search query and optional quantity phrase, or null fields if ambiguous.",
    parameters: strictObject({
      query: { type: ["string", "null"] },
      quantity: { type: ["string", "null"] },
    }),
  },
  reply: {
    description: "Return the requested reply object.",
    parameters: strictObject({
      reply: { type: "string" },
    }),
  },
  appStep: {
    description: "Return the next Joint Bob web UI steps (open, press, type, choose, scroll, key, read), or set finished=true with a concise answer in say.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              do: { type: "string", enum: ["open", "press", "type", "choose", "scroll", "key", "read"] },
              place: { type: ["string", "null"] },
              control: { type: ["string", "null"] },
              text: { type: ["string", "null"] },
              option: { type: ["string", "null"] },
              direction: { type: ["string", "null"], enum: ["down", "up", "top", "bottom", null] },
              find: { type: ["string", "null"] },
              key: { type: ["string", "null"], enum: ["Enter", "Escape", "Tab", null] },
              submit: { type: ["boolean", "null"] },
              append: { type: ["boolean", "null"] },
              dangerous: { type: ["boolean", "null"] },
              unsure: { type: ["boolean", "null"] },
              reason: { type: ["string", "null"] },
            },
            required: ["do"],
            additionalProperties: false,
          },
        },
        finished: { type: "boolean" },
        say: { type: "string" },
      },
      required: ["steps", "finished", "say"],
      additionalProperties: false,
    },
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
  };
}

const interactFieldsByKind: Record<string, Set<string>> = {
  report: new Set(["kind", "outcome", "expected", "actual", "evidence", "steps"]),
  continue: new Set(["kind", "reason"]),
  look: new Set(["kind"]),
  collect: new Set(["kind", "links"]),
  wait: new Set(["kind"]),
  find: new Set(["kind", "value"]),
  command: new Set(["kind", "value", "irreversible"]),
  done: new Set(["kind", "reply"]),
  blocked: new Set(["kind", "reply"]),
  act: new Set(["kind", "label", "index", "value", "irreversible", "then"]),
  set: new Set(["kind", "label", "index", "value", "irreversible", "then"]),
  add: new Set(["kind", "label", "index", "value", "irreversible", "then"]),
  scrollDown: new Set(["kind", "label", "index", "value"]),
  scrollUp: new Set(["kind", "label", "index", "value"]),
};
const defaultInteractFields = new Set(["kind", "label", "index", "irreversible", "then"]);

// Strip top-level null properties emitted by OpenAI strict schemas so Zod .optional() fields pass.
// For interact, also drop fields belonging to other union branches (e.g. gemini-4-live adding "expected" to "set").
// The actions in `then` are cleaned the same way.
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
    cleaned[key] = schema === "interact" && key === "then" && Array.isArray(entry)
      ? entry.map(item => normalizeStructuredArgs(item, schema))
      : schema === "appStep" && key === "steps" && Array.isArray(entry)
        ? entry.map(item => normalizeStructuredArgs(item))
        : entry;
  }
  return cleaned;
}

// Every field a step of a plan can have. The values of a flow come as pairs: Gemini takes no object with free names.
const planStep = { type: "OBJECT", required: ["kind"], properties: {
  kind: { type: "STRING" }, target: { type: "STRING" }, value: { type: "STRING" }, goal: { type: "STRING" }, browser: { type: "STRING" },
  site: { type: "STRING" }, query: { type: "STRING" }, address: { type: "STRING" }, app: { type: "STRING" }, order: { type: "STRING" },
  count: { type: "INTEGER" }, counts: { type: "BOOLEAN" }, from: { type: "STRING" }, id: { type: "STRING" },
  values: { type: "ARRAY", items: { type: "OBJECT", required: ["name", "value"], properties: { name: { type: "STRING" }, value: { type: "STRING" } } } },
} };

const geminiDeclarations = [
  // Each answer has a form of its own. Written as JSON inside a string, an answer that held an apostrophe was often lost
  // on the way: the turn ended with nothing in it, and asking again took seconds.
  {
    name: "submit_plan",
    description: "Return either the steps to carry out, in order, or a reply.",
    parameters: { type: "OBJECT", properties: { steps: { type: "ARRAY", items: planStep }, reply: { type: "STRING" } } },
  },
  {
    name: "submit_interact",
    description: "Return the next desktop interaction action, with those that follow from the same list in then, or a report, done, blocked, wait, look, collect, find, or continue.",
    parameters: {
      type: "OBJECT",
      properties: {
        kind: { type: "STRING", enum: interactKinds },
        label: { type: "STRING" },
        index: { type: "INTEGER" },
        value: { type: "STRING" },
        reply: { type: "STRING" },
        irreversible: { type: "BOOLEAN" },
        then: { type: "ARRAY", items: { type: "OBJECT", required: ["kind", "label", "index"], properties: {
          kind: { type: "STRING", enum: followKinds }, label: { type: "STRING" }, index: { type: "INTEGER" }, value: { type: "STRING" }, irreversible: { type: "BOOLEAN" },
        } } },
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
    name: "submit_flow",
    description: "Describe a reusable workflow learned from a completed run, or skip.",
    parameters: { type: "OBJECT", properties: {
      skip: { type: "BOOLEAN" }, say: { type: "STRING" }, same: { type: "STRING" },
      values: { type: "ARRAY", items: { type: "OBJECT", required: ["name", "said", "ask"], properties: {
        name: { type: "STRING" }, said: { type: "STRING" }, ask: { type: "STRING" }, by: { type: "ARRAY", items: { type: "STRING" } } } } },
    } },
  },
  {
    name: "submit_notes",
    description: "Return what a run showed about how the app or the website works, and the ids of earlier notes it showed to be wrong.",
    parameters: { type: "OBJECT", required: ["notes"], properties: {
      notes: { type: "ARRAY", items: { type: "OBJECT", required: ["text", "by"], properties: { text: { type: "STRING" }, by: { type: "ARRAY", items: { type: "INTEGER" } } } } },
      gone: { type: "ARRAY", items: { type: "STRING" } },
    } },
  },
  {
    name: "submit_export",
    description: "Return the verbatim search query and optional quantity phrase, or neither if ambiguous.",
    parameters: { type: "OBJECT", properties: { query: { type: "STRING" }, quantity: { type: "STRING" } } },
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
    name: "submit_window",
    description: "Return what the window shows about the question, whether that answers it, and the answer.",
    parameters: { type: "OBJECT", required: ["seen", "answered", "reply"], properties: {
      seen: { type: "STRING" },
      answered: { type: "BOOLEAN" },
      reply: { type: "STRING" },
    } },
  },
  {
    name: "submit_moves",
    description: "Return what the picture shows about the goal, and what to do there next with the mouse and the keyboard, or a reply.",
    parameters: { type: "OBJECT", required: ["seen", "asks", "kind"], properties: {
      seen: { type: "STRING" },
      asks: { type: "STRING" },
      kind: { type: "STRING", enum: moveEnds },
      moves: { type: "ARRAY", items: { type: "OBJECT", required: ["do", "what", "value", "irreversible"], properties: {
        do: { type: "STRING", enum: moveKinds }, what: { type: "STRING" }, x: { type: "INTEGER" }, y: { type: "INTEGER" },
        toX: { type: "INTEGER" }, toY: { type: "INTEGER" }, value: { type: "STRING" }, irreversible: { type: "BOOLEAN" },
      } } },
      reply: { type: "STRING" },
    } },
  },
  {
    name: "submit_table",
    description: "Return a table: the name of each column, and the values of each row in the same order.",
    parameters: { type: "OBJECT", required: ["columns", "rows"], properties: {
      columns: { type: "ARRAY", items: { type: "STRING" } },
      rows: { type: "ARRAY", items: { type: "ARRAY", items: { type: "STRING" } } },
    } },
  },
  {
    name: "submit_email",
    description: "Return an email: its subject, its text, whether the text that is held goes in below it, and who it is for.",
    parameters: { type: "OBJECT", required: ["subject", "text", "held", "to"], properties: {
      subject: { type: "STRING" },
      text: { type: "STRING" },
      held: { type: "BOOLEAN" },
      to: { type: "ARRAY", items: { type: "STRING" } },
    } },
  },
  {
    name: "submit_asked",
    description: "Return which entries a request is about: their kind, the first and the last day where days are given, and whether it picks them by their number or rank.",
    parameters: { type: "OBJECT", required: ["what", "from", "to"], properties: { what: { type: "STRING" }, from: { type: "STRING" }, to: { type: "STRING" }, ranked: { type: "BOOLEAN" } } },
  },
  {
    name: "submit_entries",
    description: "Return the numbers of the lines of a list that are meant.",
    parameters: { type: "OBJECT", required: ["lines"], properties: { lines: { type: "ARRAY", items: { type: "INTEGER" } } } },
  },
  {
    name: "submit_text",
    description: "Return a text as a whole, the way it is to stand there.",
    parameters: { type: "OBJECT", required: ["text"], properties: { text: { type: "STRING" } } },
  },
  {
    name: "submit_app_step",
    description: "Return the next Joint Bob web UI steps, or set finished=true with a concise answer in say.",
    parameters: {
      type: "OBJECT",
      properties: {
        steps: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            required: ["do"],
            properties: {
              do: { type: "STRING", enum: ["open", "press", "type", "choose", "scroll", "key", "read"] },
              place: { type: "STRING" },
              control: { type: "STRING" },
              text: { type: "STRING" },
              option: { type: "STRING" },
              direction: { type: "STRING", enum: ["down", "up", "top", "bottom"] },
              find: { type: "STRING" },
              key: { type: "STRING", enum: ["Enter", "Escape", "Tab"] },
              submit: { type: "BOOLEAN" },
              append: { type: "BOOLEAN" },
              dangerous: { type: "BOOLEAN" },
              unsure: { type: "BOOLEAN" },
              reason: { type: "STRING" },
            },
          },
        },
        finished: { type: "BOOLEAN" },
        say: { type: "STRING" },
      },
      required: ["finished"],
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

// A session gets the one form its answer needs: Google counts every form it is given towards the limit per minute, and with
// all of them a request counted 2,400 tokens more.
export function geminiLiveTools(schema?: PlannerSchema) {
  const name = geminiToolNameFor(schema);
  return [{ functionDeclarations: geminiDeclarations.filter(form => form.name === name) }];
}

export function geminiToolNameFor(schema?: PlannerSchema): string {
  switch (schema) {
    case "plan": return "submit_plan";
    case "learn": return "submit_flow";
    case "notes": return "submit_notes";
    case "export": return "submit_export";
    case "interact": return "submit_interact";
    case "guide": return "submit_guide";
    case "memory": return "submit_memory";
    case "selectLinks": return "submit_links";
    case "readPage": return "submit_page";
    case "readWindow": return "submit_window";
    case "moves": return "submit_moves";
    case "table": return "submit_table";
    case "email": return "submit_email";
    case "text": return "submit_text";
    case "asked": return "submit_asked";
    case "entries": return "submit_entries";
    case "appStep": return "submit_app_step";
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
  if (call.name === "submit_plan" && Array.isArray(args.steps)) {
    return normalizeStructuredArgs({ ...args, steps: args.steps.map(step => Array.isArray(step?.values)
      ? { ...step, values: Object.fromEntries(step.values.map(({ name, value }: { name: string; value: string }) => [name, value])) } : step) }, schema);
  }
  if (call.name === "submit_flow") {
    const { skip, values, ...flow } = args;
    return skip ? { skip } : { ...flow, ...(Array.isArray(values) ? { values: Object.fromEntries(values.map(({ name, ...value }) => [name, value])) } : {}) };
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
