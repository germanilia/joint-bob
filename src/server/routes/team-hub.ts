import { randomUUID } from 'node:crypto';
import { teamAppFileSchema, TEAM_APP_FILES } from '../../assistant-teams/app-files.js';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthSession } from '../../auth.js';
import { canonicalLocalHome } from '../../accounts.js';
import { getClusterNode } from '../../cluster.js';
import { isTrustedTwin } from '../../cluster-sharing-policy.js';
import { clusterV2Database } from '../../cluster-v2-store.js';
import { TeamError } from '../../assistant-teams/store.js';
import { hubAccessRequests, hubAssign, hubAutomations, hubRoute, hubCancel, hubDecideAutomation, hubDecideProposal, hubDelete, hubOverview, hubProposals, hubRequests, hubChat, hubSay, hubRetry } from '../team-hub.js';
import { app } from '../state.js';
import { bobSessionFor } from '../control-center-session.js';
import { mayShareProject } from '../sharing-files.js';
import { inboxTeamLabels } from '../team-follows.js';

// The app's view of the teams of the person's clusters, wherever they run: see ../team-hub.ts.

const teamId = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/);
const ref = z.object({ ref: z.string().max(64).nullable() }).strict();

function route(handler: (request: Request, session: AuthSession) => Promise<unknown>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const session = response.locals.authSession as AuthSession | undefined;
    if (!session) { response.status(401).json({ error: 'Authentication required' }); return; }
    handler(request, session).then(result => response.json(result)).catch(error => {
      if (error instanceof TeamError) { response.status(error.status).json({ error: error.message }); return; }
      if (error instanceof z.ZodError) { response.status(400).json({ error: 'Invalid team request' }); return; }
      next(error);
    });
  };
}

// Only a trusted twin can read the home account's labels, and only for projects shared with that twin.
const labelsRequest = z.object({ accountId: z.string().min(1).max(300) }).strict();
app.post('/api/cluster/v2/twins/inbox-team-labels', async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { response.status(401).json({ error: 'Machine authentication required' }); return; }
    const db = await clusterV2Database(), local = (await getClusterNode()).id, peer = response.locals.machineNodeId as string;
    if (!isTrustedTwin(db, local, peer) || canonicalLocalHome(db) !== local) {
      response.status(403).json({ error: 'Inbox team labels are only available from the account home to its twins' });
      return;
    }
    const input = labelsRequest.safeParse(request.body);
    if (!input.success) { response.status(400).json({ error: 'Invalid Inbox team labels request' }); return; }
    const session = bobSessionFor(input.data.accountId, 'twin-inbox');
    if (!session) { response.status(403).json({ error: 'Unknown local account' }); return; }
    const labels = await inboxTeamLabels(session);
    response.json(labels.filter(label => mayShareProject(db, local, peer, label.projectId)));
  } catch (error) { next(error); }
});

app.get('/api/team-hub', route(async (request, session) => {
  const { teams, unreachable } = await hubOverview(session, request.query.fresh === '1');
  return { teams, unreachable };
}));
app.get('/api/team-hub/:teamId/requests', route(async (request, session) => hubChat(session, teamId.parse(request.params.teamId))));
app.post('/api/team-hub/:teamId/assign', route(async (request, session) => {
  const body = z.object({ role: z.string().nullable(), message: z.string().trim().min(1).max(20000), subjectId: teamId.optional(), chat: z.literal(true).optional(), files: z.array(teamAppFileSchema).max(TEAM_APP_FILES).optional() }).strict().parse(request.body);
  return hubSay(session, teamId.parse(request.params.teamId), body.role, body.message, randomUUID(), body.subjectId ?? null, body.chat === true, body.files);
}));
app.post('/api/team-hub/:teamId/route', route(async (request, session) => {
  const body = z.object({ assignmentId: teamId, route: z.discriminatedUnion('kind', [z.object({ kind: z.literal('new') }).strict(), z.object({ kind: z.literal('continue'), subjectId: teamId }).strict()]) }).strict().parse(request.body);
  await hubRoute(session, teamId.parse(request.params.teamId), body.assignmentId, body.route);
  return { ok: true };
}));
app.post('/api/team-hub/:teamId/cancel', route(async (request, session) => hubCancel(session, teamId.parse(request.params.teamId), ref.parse(request.body).ref)));
app.post('/api/team-hub/:teamId/retry', route(async (request, session) => hubRetry(session, teamId.parse(request.params.teamId), ref.parse(request.body).ref)));
app.get('/api/team-hub/:teamId/proposals', route(async (request, session) => ({ proposals: await hubProposals(session, teamId.parse(request.params.teamId)) })));
app.post('/api/team-hub/:teamId/proposals/:proposalId/decide', route(async (request, session) => {
  const body = z.object({ decision: z.enum(['approve', 'reject']) }).strict().parse(request.body);
  return hubDecideProposal(session, teamId.parse(request.params.teamId), z.string().uuid().parse(request.params.proposalId), body.decision);
}));
app.get('/api/team-hub/:teamId/access-requests', route(async (request, session) => ({ requests: await hubAccessRequests(session, teamId.parse(request.params.teamId)) })));
app.get('/api/team-hub/:teamId/automations', route(async (request, session) => hubAutomations(session, teamId.parse(request.params.teamId))));
app.post('/api/team-hub/:teamId/automations/requests/:requestId/decide', route(async (request, session) => {
  const body = z.object({ decision: z.enum(['approve', 'reject']) }).strict().parse(request.body);
  return hubDecideAutomation(session, teamId.parse(request.params.teamId), z.string().uuid().parse(request.params.requestId), body.decision);
}));
app.delete('/api/team-hub/:teamId', route(async (request, session) => hubDelete(session, teamId.parse(request.params.teamId))));
