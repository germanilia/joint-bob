import { masterSettings, masterSettingsSchema, saveMasterSettings, verifyMasterModels } from "../../bob-master/core.js";
import { requireAdmin } from "../admin.js";
import { sendError } from "../http-auth.js";
import { app } from "../state.js";

app.get("/api/bob-master/settings", requireAdmin, (_request, response) => {
  response.json({ available: process.platform === "darwin", settings: masterSettings() });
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
