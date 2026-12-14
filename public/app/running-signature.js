/**
 * What the running list says, without when each conversation last wrote. The page reads /api/running every 5 s and on every
 * change notice, and announced each read as `running-refreshed`. Eight parts of the page took that as "something changed":
 * the board, the Inbox, the system strip and the moves check each read the server again, every 5 s, on every open page. On
 * 2026-12-12 that was 80–150 board builds a minute on the Mac, and each /api/running built every project's list (about 20).
 * Those readers follow `running-changed` now, announced only when this signature differs. A running turn's `updatedAt` moves
 * with every line it writes, so it is left out: what a turn is doing is read on the board's and the Inbox's own slower pace.
 */
export function runningSignature(projects) {
  const rows = [];
  for (const project of projects ?? []) {
    for (const session of project.sessions ?? []) {
      rows.push([project.projectId, project.projectName, session.harnessId, session.id, session.path, session.title, session.agentId, session.agentLabel,
        session.agentModel, session.executionNodeId, session.turnRunning, session.backgroundRunning, session.cronTaskId, session.doneAt, session.color].map((value) => value ?? "").join("\u0001"));
    }
    rows.push(`project\u0001${project.projectId}\u0001${(project.sessions ?? []).length}`);
  }
  return rows.sort().join("\u0002");
}

/** What waits for review across projects, so the Inbox only re-reads the board when pending reviews actually changed. */
export function pendingReviewsSignature(projects) {
  const rows = [];
  for (const project of projects ?? []) {
    for (const session of project.sessions ?? []) {
      rows.push([project.projectId, project.projectName, session.id, session.path, session.title, session.agentId, session.agentLabel,
        session.updatedAt, session.cronTaskId, session.doneAt].map((value) => value ?? "").join("\u0001"));
    }
    rows.push(`project\u0001${project.projectId}\u0001${(project.sessions ?? []).length}`);
  }
  return rows.sort().join("\u0002");
}
