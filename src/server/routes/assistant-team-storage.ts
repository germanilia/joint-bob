// A team's memory storage (Storage tab) and its members' short-term memory.
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthSession } from '../../auth.js';
import { localTeamScope, requireClusterMember, requireTeamMember } from '../../assistant-teams/access.js';
import { addTeamBackup, removeTeamBackup, runTeamBackup, runTeamIndexCheck, saveShortTermLimits, saveTeamStore, teamStorageView, testTeamStore } from '../../assistant-teams/memory-storage.js';
import { addShortTermNote, dropShortTermNote, listShortTermNotes } from '../../assistant-teams/short-term-memory.js';
import { listTeamAgents, TEAM_ROLE_PATTERN, TeamError } from '../../assistant-teams/store.js';
import { app } from '../state.js';
import { isNodeAdmin } from '../admin.js';

const teamId = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/);
const role = z.string().regex(TEAM_ROLE_PATTERN);

function route(handler: (request: Request, session: AuthSession) => Promise<unknown>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const session = response.locals.authSession as AuthSession | undefined;
    (session ? handler(request, session) : Promise.reject(new TeamError('Authentication required', 401))).then(result => response.json(result)).catch(error => {
      if (error instanceof TeamError) { response.status(error.status).json({ error: error.message }); return; }
      if (error instanceof z.ZodError) { response.status(400).json({ error: error.issues[0]?.message || 'Invalid storage request' }); return; }
      next(error);
    });
  };
}
const member = (request: Request, session: AuthSession) => requireTeamMember(session, teamId.parse(request.params.id));
/** A chosen folder path writes files on this machine, so only its administrator may pick one. */
function storeFor(session: AuthSession, store: unknown): unknown {
  const folder = store as { kind?: unknown; path?: unknown } | null;
  if (folder?.kind === 'folder' && typeof folder.path === 'string' && !isNodeAdmin(session)) throw new TeamError("Only this machine's administrator can choose a folder path", 403);
  return store;
}
async function teamRole(id: string, value: unknown): Promise<string> {
  const parsed = role.parse(value);
  if (!(await listTeamAgents(id)).some(agent => agent.role === parsed)) throw new TeamError(`/${parsed} is not in this team`, 404);
  return parsed;
}

export function registerAssistantTeamStorageRoutes(): void {
  // A new team's place is tested before the team exists, by a member of the cluster that will host it.
  app.post('/api/assistant-teams/storage-test', route(async (request, session) => {
    const body = z.object({ clusterId: z.string().uuid().optional(), store: z.unknown() }).strict().parse(request.body);
    await requireClusterMember(session, body.clusterId ?? localTeamScope(session.accountId));
    return { message: await testTeamStore(null, storeFor(session, body.store)) };
  }));
  app.get('/api/assistant-teams/:id/storage', route(async (request, session) => teamStorageView((await member(request, session)).teamId)));
  app.post('/api/assistant-teams/:id/storage/test', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    return { message: await testTeamStore(id, storeFor(session, z.object({ store: z.unknown() }).strict().parse(request.body).store)) };
  }));
  app.put('/api/assistant-teams/:id/storage/store', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    await saveTeamStore(id, storeFor(session, z.object({ store: z.unknown() }).strict().parse(request.body).store));
    return teamStorageView(id);
  }));
  app.put('/api/assistant-teams/:id/storage/short-term', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    await saveShortTermLimits(id, request.body);
    return teamStorageView(id);
  }));
  app.post('/api/assistant-teams/:id/storage/backups', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    await addTeamBackup(id, request.body);
    return teamStorageView(id);
  }));
  app.delete('/api/assistant-teams/:id/storage/backups/:backupId', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    await removeTeamBackup(id, z.string().uuid().parse(request.params.backupId));
    return teamStorageView(id);
  }));
  app.post('/api/assistant-teams/:id/storage/backups/:backupId/run', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    return { backup: await runTeamBackup(id, z.string().uuid().parse(request.params.backupId)) };
  }));
  app.post('/api/assistant-teams/:id/storage/check', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    return { check: (await runTeamIndexCheck(id)).check };
  }));

  app.get('/api/assistant-teams/:id/memory/short-term', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    return { notes: await listShortTermNotes(id, await teamRole(id, request.query.role)) };
  }));
  app.post('/api/assistant-teams/:id/memory/short-term', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    const body = z.object({ role, text: z.string() }).strict().parse(request.body);
    return { note: await addShortTermNote(id, await teamRole(id, body.role), body.text) };
  }));
  app.delete('/api/assistant-teams/:id/memory/short-term/:noteId', route(async (request, session) => {
    const { teamId: id } = await member(request, session);
    const body = z.object({ role }).strict().parse(request.body);
    await dropShortTermNote(id, body.role, z.string().max(40).parse(request.params.noteId));
    return { ok: true };
  }));
}
