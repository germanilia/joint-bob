// The team's report link: Settings shows it once when made, and anything can POST a report to it.
// The address carries one secret segment, which is what the relay forwards: /hooks/teamreport-<secret>.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { app, requestInterceptors } from '../state.js';
import { requireTeamMember } from '../../assistant-teams/access.js';
import { TeamError } from '../../assistant-teams/store.js';
import { createTeamReportLink, reportToTeam, takeTeamReturnSecret, revokeTeamReportLink, teamOfReportSecret, teamReportLinkCreatedAt, REPORT_MAX_CHARS } from '../../assistant-teams/reports.js';
import { urlBases } from './webhooks.js';

const PREFIX = 'teamreport-';
const HOOK_PATH = /^\/hooks\/teamreport-([A-Za-z0-9_-]{43})$/;
const MAX_BODY = 64 * 1024;

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  void fn(req, res).then(value => res.json(value)).catch(error => { if (error instanceof TeamError) res.status(error.status).json({ error: error.message }); else next(error); });
};
const member = (req: Request, res: Response) => requireTeamMember(res.locals.authSession, String(req.params.id));

app.get('/api/assistant-teams/:id/report-link', wrap(async (req, res) => ({ createdAt: await teamReportLinkCreatedAt((await member(req, res)).teamId) })));
// Makes a new link, shown this once with each address this machine is reached at; the link before stops working.
app.post('/api/assistant-teams/:id/report-link', wrap(async (req, res) => {
  const actor = await member(req, res);
  const secret = await createTeamReportLink(actor.teamId);
  const links = (await urlBases()).map(base => ({ label: base.label, url: `${base.base}/${PREFIX}${secret}` }));
  return { links, createdAt: await teamReportLinkCreatedAt(actor.teamId) };
}));
app.delete('/api/assistant-teams/:id/report-link', wrap(async (req, res) => ({ revoked: await revokeTeamReportLink((await member(req, res)).teamId) })));

const reportBody = z.object({
  message: z.string().min(1).max(REPORT_MAX_CHARS),
  from: z.string().max(120).optional(),
  id: z.string().min(1).max(200).optional(),
}).strict();

/** JSON `{ "message": "…", "from": "…", "id": "…" }`, or the message as plain text. */
async function readReport(request: IncomingMessage): Promise<z.infer<typeof reportBody>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > MAX_BODY) throw new TeamError('The report is too large', 413); chunks.push(chunk); }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!String(request.headers['content-type'] ?? '').includes('json')) return reportBody.parse({ message: text.trim() });
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new TeamError('The report is not valid JSON', 400); }
  return reportBody.parse(parsed);
}

function reply(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
}

// Ahead of the webhook handler, which would answer any /hooks/ address itself.
requestInterceptors.unshift((request, response) => {
  const match = HOOK_PATH.exec((request.url ?? '').split('?', 1)[0]);
  if (!match) return false;
  void (async () => {
    if (request.method !== 'POST') { request.resume(); reply(response, 405, { error: 'Reports are sent with POST' }); return; }
    const report = await readReport(request);
    const from = report.from ? { from: report.from } : {};
    const teamId = await teamOfReportSecret(match[1]);
    if (teamId) {
      const view = await reportToTeam(teamId, { text: report.message, ...from, ...(report.id ? { id: report.id } : {}) });
      reply(response, 202, { accepted: true, requestId: view.id });
      return;
    }
    // A report-back link the Chief handed out: it takes one report, after which it is gone.
    const back = await takeTeamReturnSecret(match[1]);
    if (!back) { reply(response, 404, { error: 'Not found' }); return; }
    const view = await reportToTeam(back.teamId, { text: `${report.message}\n\n(This answers work you passed on: ${back.about})`, ...from });
    reply(response, 202, { accepted: true, requestId: view.id });
  })().catch((error: unknown) => {
    if (response.headersSent) { response.destroy(); return; }
    if (error instanceof TeamError) reply(response, error.status, { error: error.message });
    else if (error instanceof z.ZodError) reply(response, 400, { error: error.issues[0]?.message ?? 'Invalid report' });
    else { console.warn('Team report failed:', error instanceof Error ? error.message : error); reply(response, 500, { error: 'The report was not taken' }); }
  });
  return true;
});
