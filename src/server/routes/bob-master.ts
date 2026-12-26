import { builtInFlows } from "../../bob-master/app-flows.js";
import { flowCatalog } from "../../bob-master/flows.js";
import { forgetLearned, learnedPlaces } from "../../bob-master/learned.js";
import { deleteMasterSession, masterHistory, masterSessions } from "../../bob-master/history.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { googleRealtimeAccounts, realtimeAccounts } from "../../secrets.js";
import { masterJevAccounts } from "../../bob-master/providers.js";
import { masterSources, masterSourceModels } from "../../bob-master/connections.js";
import { fileURLToPath } from "node:url";
import { bundledMasterAvailable, openBundledMaster, reopenOutdatedMaster } from "../../../scripts/bob-master/launch.mjs";
import { resolveDataDirectory } from "../../data-directory.js";
import { masterSettings, masterSettingsSchema, saveMasterSettings, verifyMasterModels } from "../../bob-master/core.js";
import { requireAdmin } from "../admin.js";
import { sendError } from "../http-auth.js";
import { app } from "../state.js";

const shortcutStatusSchema = z.object({
  release: z.string().optional(), pid: z.number().int().positive(), show: z.string(), failed: z.array(z.string()).max(3),
});

function installedShortcutStatus() {
  if (process.platform !== "darwin") return;
  try {
    const status = shortcutStatusSchema.parse(JSON.parse(readFileSync(path.join(resolveDataDirectory(), "bob-master-shortcuts.json"), "utf8")));
    process.kill(status.pid, 0);
    return { release: status.release, show: status.show, failed: status.failed };
  } catch (error) {
    if (["ENOENT", "ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
    throw error;
  }
}

app.get("/api/bob-master/settings", requireAdmin, (_request, response) => {
  response.json({ available: process.platform === "darwin", bundled: bundledMasterAvailable(), shortcut: installedShortcutStatus(), settings: masterSettings() });
});

app.get("/api/bob-master/flows", requireAdmin, (request, response) => {
  const query = z.string().max(160).safeParse(request.query.q ?? "");
  if (!query.success) { sendError(response, 400, "Invalid flow search."); return; }
  response.set("Cache-Control", "no-store").json({ flows: [...flowCatalog(masterSettings(), query.data), ...builtInFlows(query.data)] });
});

app.get("/api/bob-master/learned", requireAdmin, (_request, response) => {
  response.set("Cache-Control", "no-store").json({ places: learnedPlaces() });
});

// Drops one note or flow with `item`, and without it all that Bob learned in that place.
app.delete("/api/bob-master/learned", requireAdmin, (request, response) => {
  const input = z.strictObject({ place: z.string().min(1).max(253), item: z.string().min(1).max(40).optional() }).safeParse(request.query);
  if (!input.success) { sendError(response, 400, "Choose what Bob should forget."); return; }
  forgetLearned(input.data.place, input.data.item);
  response.json({ places: learnedPlaces() });
});

app.get("/api/bob-master/sources", requireAdmin, (_request, response) => {
  response.json({ sources: masterSources(), jevAccounts: masterJevAccounts(), realtimeAccounts: realtimeAccounts(), googleRealtimeAccounts: googleRealtimeAccounts() });
});

app.get("/api/bob-master/models", requireAdmin, async (request, response) => {
  const input = z.strictObject({ type: z.enum(["connection", "pool"]), id: z.uuid() }).safeParse(request.query);
  if (!input.success) { sendError(response, 400, "Choose a connection or pool."); return; }
  try { response.json({ models: await masterSourceModels(input.data) }); }
  catch (error) { sendError(response, 422, error instanceof Error ? error.message : "Could not load models."); }
});

app.put("/api/bob-master/settings", requireAdmin, (request, response) => {
  const parsed = masterSettingsSchema.safeParse(request.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    sendError(response, 400, `${issue.path.join(".")} ${issue.message}`);
    return;
  }
  saveMasterSettings(parsed.data);
  response.json({ settings: parsed.data });
});

app.post("/api/bob-master/test-model", requireAdmin, async (request, response) => {
  const kind = request.body?.kind;
  if (kind !== "planner" && kind !== "decision" && kind !== "memory") { sendError(response, 400, "Choose a model to test."); return; }
  try { response.json({ message: await verifyMasterModels(masterSettings(), kind) }); }
  catch (error) { sendError(response, 502, error instanceof Error ? error.message : "Model test failed."); }
});


const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));

// An update leaves a running Bob Master on the release before it.
export function reopenMasterAfterUpdate(port: number): void {
  reopenOutdatedMaster(packageRoot, `http://127.0.0.1:${port}`, resolveDataDirectory())
    .catch((error) => console.warn("Bob Master could not be opened again after the update", error));
}

app.post("/api/bob-master/open", requireAdmin, async (request, response) => {
  if (!bundledMasterAvailable()) {
    sendError(response, 409, "The Bob Master companion is missing from this installation.");
    return;
  }
  const port = request.socket.localPort;
  if (!port) { sendError(response, 503, "Could not determine the local Joint Bob port."); return; }
  try {
    const version = await openBundledMaster(packageRoot, `http://127.0.0.1:${port}`, resolveDataDirectory());
    response.json({ message: `Bob Master v${version} opened on this Mac.` });
  } catch (error) {
    sendError(response, 502, error instanceof Error ? error.message : "Could not open Bob Master.");
  }
});

app.get("/api/bob-master/history", requireAdmin, (request, response) => {
  const cursor = z.coerce.number().int().positive().safeParse(request.query.before ?? Number.MAX_SAFE_INTEGER);
  if (!cursor.success) { sendError(response, 400, "Invalid history cursor."); return; }
  response.set("Cache-Control", "no-store").json({ sessions: masterSessions(cursor.data) });
});

app.get("/api/bob-master/history/:sessionId", requireAdmin, (request, response) => {
  const id = z.uuid().safeParse(request.params.sessionId);
  if (!id.success) { sendError(response, 400, "Invalid call ID."); return; }
  response.set("Cache-Control", "no-store").json({ turns: masterHistory(id.data) });
});

app.delete("/api/bob-master/history/:sessionId", requireAdmin, (request, response) => {
  const id = z.uuid().safeParse(request.params.sessionId);
  if (!id.success) { sendError(response, 400, "Invalid call ID."); return; }
  deleteMasterSession(id.data);
  response.json({ ok: true });
});
