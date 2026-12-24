import { realpath } from "node:fs/promises";
import { multiUserEnabled } from "../account-runtime.js";
import { projectFolderConfined, runtimeForProject } from "../project-runtime.js";

// Kept out of routes/: code that loads before the sign-in check needs this, and importing a
// route file from there would register its routes ahead of that check.
export class ProjectFileError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function resolutionRoot(projectId: string, projectPath: string): Promise<string> {
  // In multi-user mode the service serves a folder only while it stays in its owner's home.
  if (multiUserEnabled() && !await projectFolderConfined(await runtimeForProject(projectId), projectPath, projectId)) throw new ProjectFileError(409, "This project's folder is outside its owner's home");
  return await realpath(projectPath);
}
