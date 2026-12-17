import { fileURLToPath } from "node:url";
import { bundledMasterAvailable, openBundledMaster } from "../../../scripts/bob-master/launch.mjs";
import { resolveDataDirectory } from "../../data-directory.js";
import { masterSettings, masterSettingsSchema, saveMasterSettings, verifyMasterModels } from "../../bob-master/core.js";
import { requireAdmin } from "../admin.js";
import { sendError } from "../http-auth.js";
import { app } from "../state.js";

app.get("/api/bob-master/settings", requireAdmin, (_request, response) => {
  response.json({ available: process.platform === "darwin", bundled: bundledMasterAvailable(), settings: masterSettings() });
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
  if (kind !== "planner" && kind !== "decision") { sendError(response, 400, "Choose a model to test."); return; }
  try { response.json({ message: await verifyMasterModels(masterSettings(), kind) }); }
  catch (error) { sendError(response, 502, error instanceof Error ? error.message : "Model test failed."); }
});


const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));

app.post("/api/bob-master/open", requireAdmin, async (request, response) => {
  if (!bundledMasterAvailable()) {
    sendError(response, 409, "The Bob Master companion is missing from this installation.");
    return;
  }
  const port = request.socket.localPort;
  if (!port) { sendError(response, 503, "Could not determine the local Joint Bob port."); return; }
  try {
    await openBundledMaster(packageRoot, `http://127.0.0.1:${port}`, resolveDataDirectory());
    response.json({ message: "Bob Master opened on this Mac." });
  } catch (error) {
    sendError(response, 502, error instanceof Error ? error.message : "Could not open Bob Master.");
  }
});
