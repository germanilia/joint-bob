import { text } from "node:stream/consumers";
import { loadEnvFile } from "node:process";
import path from "node:path";
import { z } from "zod";
import { resolveDataDirectory } from "../data-directory.js";
import { decideInteraction, interactionSchema, plannerKey } from "./interaction.js";
import { bundleId, desktopAppsSchema, masterSettingsSchema, browserStepSchema, historySchema, masterSettings, masterStepsSchema, rememberMasterWorkflow, resolveMasterRequest, saveMasterSettings } from "./core.js";

const inputSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("config") }),
  z.strictObject({ op: z.literal("allowApp"), text: bundleId }),
  z.strictObject({ op: z.literal("interact"), interaction: interactionSchema }),
  z.strictObject({ op: z.literal("plan"), apps: desktopAppsSchema.optional(), lastApp: bundleId.optional(), text: z.string().trim().min(1).max(6000), history: historySchema.optional(), lastBrowser: browserStepSchema.optional() }),
  z.strictObject({ op: z.literal("remember"), text: z.string().trim().min(1).max(160), steps: masterStepsSchema }),
]);

const stop = new AbortController();
const streamFlag = process.argv.indexOf("--stream");
const streamId = streamFlag < 0 ? undefined : z.uuid().parse(process.argv[streamFlag + 1]);
let signal = stop.signal;
function frame(data: object) {
  const json = JSON.stringify(data);
  process.stdout.write(streamId ? `BOB_MASTER ${streamId} ${json}\n` : json);
}
process.once("SIGTERM", () => stop.abort());

async function run() {
  const input = inputSchema.parse(JSON.parse(await text(process.stdin)));
  signal = AbortSignal.any([stop.signal, AbortSignal.timeout(25_000)]);
  const settings = masterSettings();
  if (input.op === "allowApp" && !settings.allowedApps.includes(input.text)) {
    settings.allowedApps.push(input.text);
    saveMasterSettings(masterSettingsSchema.parse(settings));
  }
  const { voice, language, speak, readInbox, shortcuts, allowAllApps, allowedApps } = settings;
  const config = { voice, language, speak, readInbox, shortcuts, allowAllApps, allowedApps,
    planner: settings.planner.model ? settings.planner.provider + " · " + settings.planner.model : undefined,
    verifier: settings.decision.provider === "local" ? undefined : [settings.decision.provider, settings.decision.model].filter(Boolean).join(" · "),
    plannerKey: plannerKey(settings) };
  if (input.op === "config" || input.op === "allowApp") return { config };
  if (input.op === "remember") {
    saveMasterSettings(rememberMasterWorkflow(settings, input.text, input.steps));
    return { reply: `Saved workflow "${input.text}".` };
  }
  try { loadEnvFile(path.join(resolveDataDirectory(), "env")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (input.op === "interact") return { decision: await decideInteraction(settings, input.interaction, undefined, signal) };
  if (streamId) frame({ progress: "Planning…" });
  return { ...await resolveMasterRequest(input.text, settings, input.history, undefined, signal, input.lastBrowser, input.apps, input.lastApp), config };
}

try {
  frame(await run());
} catch (error) {
  frame({ error: signal.aborted && !stop.signal.aborted
    ? "The model took too long to answer. Try again or choose a different model."
    : error instanceof Error ? error.message : "Bob Master could not process the request." });
}
