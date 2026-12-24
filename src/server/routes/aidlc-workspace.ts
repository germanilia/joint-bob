import { z } from "zod";
import { listProjects, listWorkspaces } from "../../store.js";
import type { ProjectRecord } from "../../types.js";
import { AidlcWorkspaceError, projectProblem, workspaceMembers, workspaceOrchestrator, writeWorkspaceProjects } from "../aidlc-workspace.js";
import { app } from "../state.js";
import { sendError } from "../http-auth.js";
import { broadcastToProject } from "../realtime.js";
import { mayConfigure } from "./aidlc.js";
import { createProjectAsActor } from "./projects.js";

const membersSchema = z.object({ projectIds: z.array(z.string().min(1).max(64)).max(20) }).strict();

async function inWorkspace(workspaceId: string): Promise<ProjectRecord[]> {
  return (await listProjects()).filter((project) => (project.type ?? "personal") === workspaceId);
}

app.get("/api/workspaces/:workspaceId/aidlc", async (request, response, next) => {
  try {
    const { workspaceId } = request.params;
    const orchestrator = await workspaceOrchestrator(workspaceId);
    const selected = new Set(orchestrator ? (await workspaceMembers(orchestrator)).map((project) => project.id) : []);
    const projects = (await inWorkspace(workspaceId)).filter((project) => project.id !== orchestrator?.id);
    response.json({
      orchestrator: orchestrator ? { id: orchestrator.id, name: orchestrator.name } : null,
      projects: await Promise.all(projects.map(async (project) => ({ id: project.id, name: project.name, selected: selected.has(project.id), problem: await projectProblem(project) }))),
    });
  } catch (error) {
    next(error);
  }
});

/** Sets the projects of the workspace's AI-DLC, creating its orchestrator project the first time. */
app.put("/api/workspaces/:workspaceId/aidlc", async (request, response, next) => {
  try {
    const { workspaceId } = request.params;
    const workspace = (await listWorkspaces()).find((item) => item.id === workspaceId);
    if (!workspace) { sendError(response, 404, "Workspace not found"); return; }
    const { projectIds } = membersSchema.parse(request.body);
    let orchestrator = await workspaceOrchestrator(workspaceId);
    const members = (await inWorkspace(workspaceId)).filter((project) => projectIds.includes(project.id) && project.id !== orchestrator?.id);
    if (members.length !== new Set(projectIds).size) { sendError(response, 400, "Choose projects of this workspace"); return; }
    for (const project of members) {
      const problem = await projectProblem(project);
      if (problem) { sendError(response, 409, `${project.name}: ${problem.toLowerCase()}`); return; }
      if (!await mayConfigure(project, request, response)) return;
    }
    if (!orchestrator && !members.length) { sendError(response, 400, "Choose at least one project"); return; }
    const created = !orchestrator;
    orchestrator ??= await createProjectAsActor({ name: `${workspace.label.slice(0, 60)} orchestrator`, type: workspaceId, synced: true });
    if (!await mayConfigure(orchestrator, request, response)) return;
    await writeWorkspaceProjects(orchestrator.path, members);
    broadcastToProject(orchestrator.id, { type: "projectsChanged" });
    response.json({ orchestrator: { id: orchestrator.id, name: orchestrator.name }, created });
  } catch (error) {
    if (error instanceof AidlcWorkspaceError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});
