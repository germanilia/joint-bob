import { searchWorkspace } from "../../search.js";
import { app } from "../state.js";

/* One bar over the whole workspace: every project, and every conversation inside them. */
app.get("/api/search", async (request, response, next) => {
  try {
    const query = typeof request.query.q === "string" ? request.query.q : "";
    const { activeFrom, activeUntil, kind } = request.query;
    if (kind !== undefined && kind !== "project" && kind !== "conversation") {
      response.status(400).json({ error: "Search for projects or conversations." });
      return;
    }
    if (activeFrom === undefined && activeUntil === undefined) {
      response.json({ results: await searchWorkspace(query, kind) });
      return;
    }
    const from = Number(activeFrom), until = Number(activeUntil);
    if (kind === "conversation" || typeof activeFrom !== "string" || typeof activeUntil !== "string" || !activeFrom || !activeUntil ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(until) || from < 0 || until <= from) {
      response.status(400).json({ error: "Choose a valid activity interval." });
      return;
    }
    response.json({ results: await searchWorkspace(query, { from, until }) });
  } catch (error) {
    next(error);
  }
});
