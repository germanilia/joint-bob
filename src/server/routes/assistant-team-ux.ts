import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { asNode } from '../../account-context.js';
import type { AuthSession } from '../../auth.js';
import { browserWebUrlSchema, type BrowserActor, type BrowserSessionView } from '../../browser-types.js';
import { getClusterNode } from '../../cluster.js';
import { clusterV2Database } from '../../cluster-v2-store.js';
import { ensureConversationRecord } from '../../conversation-records.js';
import { ensureSessionTitle } from '../../names.js';
import { assistantLoginProfileIds, getPersonalAssistantById, personalAssistantDatabase, savePersonalAssistant, type PersonalAssistant } from '../../personal-assistants.js';
import { resourceInventory } from '../../resource-inventory.js';
import { saveSecretAccount } from '../../secrets.js';
import { KOKORO_VOICES, voiceLabel } from '../../story-settings.js';
import { OPENAI_VOICES } from '../../voice-settings.js';
import { getProject } from '../../store.js';
import { requireTeamMember } from '../../assistant-teams/access.js';
import { startTeamVoiceRequest, teamReplySpeech, TEAM_VOICE_MAX_BYTES } from '../../assistant-teams/voice.js';
import {
  attachOrDetachAssistantSecret,
  invalidateAssistantLiveSessions,
  listAssistantAttachedSecrets,
  executionSettingsSchema,
  listNodeSecretCatalog,
  readAssignmentExecutionDetail,
  readTeamNodeCatalog,
  validateExecutionSettingsChoice,
} from '../../assistant-teams/proposals.js';
import { decideTeamAutomationRequest, listTeamAutomations } from '../../assistant-teams/automations.js';
import { getTeamAccessRequest, listTeamAccessRequests, resolveTeamAccessRequest, type TeamAccessRequest } from '../../assistant-teams/access-requests.js';
import { announceTeamChange, getTeam, listTeamAgents, saveTeamMembers, TEAM_ROLE_PATTERN, TeamError } from '../../assistant-teams/store.js';
import { WebhookResourceError } from '../../webhook-resources.js';
import { announceAssistantChanges } from '../../assistant-collaboration/twin-sync.js';
import { browserOperation, browserRuntime } from '../browser.js';
import { publicDir } from '../state.js';
import { ensureSecretSharingSchema, secretGrants, setSecretGrants } from '../scoped-credentials.js';
import { app } from '../state.js';
import { localVoiceStatus } from '../story-voice.js';
import { assistantResourcePreferences, saveResourcePreferences, syncAssistantLoginGrants } from './assistant-resources.js';

const teamIdSchema = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/);
const roleSchema = z.string().regex(TEAM_ROLE_PATTERN);
const resourceNameList = z.array(z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/)).max(1000);

const catalogInFlight = new Map<string, ReturnType<typeof readTeamNodeCatalog>>();

function authSession(response: Response): AuthSession {
  const value = response.locals.authSession as AuthSession | undefined;
  if (!value) throw new TeamError('Authentication required', 401);
  return value;
}

function sendTeamError(error: unknown, response: Response, next: NextFunction): void {
  if (error instanceof TeamError) { response.status(error.status).json({ error: error.message }); return; }
  if (error instanceof WebhookResourceError) { response.status(error.statusCode).json({ error: error.message }); return; }
  if (error instanceof z.ZodError) { response.status(400).json({ error: error.issues[0]?.message || 'Invalid team request' }); return; }
  next(error);
}

function teamRoute(handler: (request: Request, response: Response) => Promise<unknown>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    handler(request, response).then(result => response.json(result)).catch(error => sendTeamError(error, response, next));
  };
}

async function resolveTeamMemberProfile(teamId: string, role: string): Promise<{ team: Awaited<ReturnType<typeof getTeam>>; profile: PersonalAssistant }> {
  const team = await getTeam(teamId);
  const agent = (await listTeamAgents(teamId)).find(item => item.role === role);
  if (!agent) throw new TeamError(`Role /${role} is not in this team`, 404);
  const profile = await getPersonalAssistantById(agent.assistantId);
  if (!profile) throw new TeamError(`Assistant for /${role} no longer exists`, 404);
  return { team, profile };
}

function assertMemberEditable(session: AuthSession, team: Awaited<ReturnType<typeof getTeam>>, profile: PersonalAssistant): void {
  if (profile.accountId !== session.accountId && team.executorAccountId !== session.accountId) {
    throw new TeamError('Only this assistant\'s owner or team host can edit its connections', 403);
  }
}

/** Two keys with the same variable names are never loaded automatically, so a new one given through a card takes the
    earlier card's place. The earlier key is only detached from the member; it stays in Secrets. */
async function detachReplacedSecrets(auth: AuthSession, request: TeamAccessRequest, secretId: string): Promise<void> {
  const names = (item: TeamAccessRequest) => [...(item.variableNames ?? [])].sort().join(',');
  const replaced = (await listTeamAccessRequests(request.teamId, 100)).filter(item => item.kind === 'secret' && item.state === 'granted'
    && item.targetRole === request.targetRole && names(item) === names(request) && item.resourceId && item.resourceId !== secretId);
  if (!replaced.length) return;
  const { team, profile } = await resolveTeamMemberProfile(request.teamId, request.targetRole);
  assertMemberEditable(auth, team, profile);
  for (const item of replaced) await attachOrDetachAssistantSecret(profile, item.resourceId!, 'detach');
  await invalidateAssistantLiveSessions(profile, false, true);
  announceAssistantChanges();
}

async function humanActor(session: AuthSession): Promise<BrowserActor> {
  return { kind: 'human', id: `${(await getClusterNode()).id}:${session.userId}` };
}

async function loginState(profileId: string, entry: PersonalAssistant) {
  const runtime = browserRuntime();
  const profile = runtime.profile(profileId);
  const holder = runtime.profileHolder(profileId);
  let state: 'idle' | 'in-use' | 'needs-sign-in' = 'idle';
  let session: BrowserSessionView | null = null;
  if (holder) {
    session = await runtime.get(holder.id);
    state = session.loginRequest ? 'needs-sign-in' : 'in-use';
  }
  return { profileId, label: profile.label, sites: profile.sites ?? [], state, sessionId: session?.id ?? null, sourceConversation: holder?.conversationId === entry.sessionId };
}

async function syncMemberLoginGrants(profile: PersonalAssistant, teamProjectId: string): Promise<void> {
  await syncAssistantLoginGrants(profile.id, profile.accountId);
  const profileIds = await assistantLoginProfileIds(profile.id);
  if (!profileIds.length) return;
  const db = await personalAssistantDatabase();
  const runtime = browserRuntime();
  const local = (await getClusterNode()).id;
  const teamConvs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_team_conversations'").get()
    ? db.prepare('SELECT project_id projectId, conversation_id conversationId FROM assistant_team_conversations WHERE assistant_id=?').all(profile.id) as Array<{ projectId: string; conversationId: string }>
    : [];
  for (const profileId of profileIds) {
    const grants = runtime.profileGrants(profileId);
    for (const conv of [{ projectId: teamProjectId, conversationId: profile.sessionId }, ...teamConvs]) {
      if (grants.some(grant => grant.scope === 'conversation' && grant.projectId === conv.projectId && grant.conversationId === conv.conversationId)) continue;
      runtime.grantProfileAccess(profileId, { scope: 'conversation', projectId: conv.projectId, conversationId: conv.conversationId }, local);
    }
  }
}

/** Deleting the member's own conversation drops its grants while the logins stay attached, so a person opening
    an attached login there grants it again. */
export async function grantMemberOwnConversation(profile: PersonalAssistant, teamProjectId: string, profileId: string): Promise<void> {
  browserRuntime().grantProfileAccess(profileId, { scope: 'conversation', projectId: teamProjectId, conversationId: profile.sessionId }, (await getClusterNode()).id);
}

const DEFAULT_CHIEF_INSTRUCTIONS =
  'You are the Chief (user-facing coordinator) of this Assistant Team. You are the single point of contact for the user: design, split, add, update, or remove specialist roles with team_node_catalog and team_propose_changes (with human approval), keep agents in Auto mode unless a specific model is requested, delegate specialist tasks via team_delegate, review every completed specialist result and execution trace immediately, review and approve/reject specialist automation and scheduled task requests with team_decide_automation, and update collective team memory (scope "team") when durable rules or workflows emerge.';

const chiefSetupSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('existing'),
    assistantId: teamIdSchema,
    role: roleSchema.default('chief'),
  }).strict(),
  z.object({
    mode: z.literal('create'),
    name: z.string().trim().min(1).max(80),
    role: roleSchema.default('chief'),
    instructions: z.string().max(20_000).optional(),
    harnessId: z.string().min(1).max(50).optional(),
    executionSettings: z.object({
      harnessId: z.string().min(1).max(50),
      provider: z.string().min(1).max(100),
      modelId: z.string().min(1).max(200),
      reasoning: z.string().min(1).max(100),
    }).strict().nullable().optional(),
  }).strict(),
]);

const memberConnectionsUpdateSchema = z.object({
  allowBrowser: z.boolean().optional(),
  allowTerminal: z.boolean().optional(),
  mcpServerNames: z.array(z.string().min(1).max(200)).max(100).nullable().optional(),
  disabledSkills: resourceNameList.optional(),
  disabledPlugins: resourceNameList.optional(),
  secretAccountIds: z.array(z.string().uuid()).max(50).optional(),
  // The member's harness, model and effort; null leaves the choice to Bob's routing (Auto).
  executionSettings: executionSettingsSchema.nullable().optional(),
}).strict();

const memberSecretCreateSchema = z.object({
  label: z.string().trim().min(1).max(100),
  provider: z.enum(['custom', 'google', 'elevenlabs', 'github', 'jira', 'aws', 'openai', 'cloudflare', 'stripe', 'gitlab']).default('custom'),
  variables: z.array(z.object({
    name: z.string().trim().min(1).max(120).regex(/^[A-Z][A-Z0-9_]*$/, 'Use UPPER_SNAKE_CASE variable names'),
    value: z.string().min(1).max(200_000),
  }).strict()).min(1).max(20),
}).strict();

const newLoginSchema = z.object({ label: z.string().trim().min(1).max(80), url: browserWebUrlSchema }).strict();

const voiceRequestSchema = z.object({
  audio: z.string().min(1).max(Math.ceil(TEAM_VOICE_MAX_BYTES / 3) * 4, 'The recording is larger than 10 MB').regex(/^[A-Za-z0-9+/]*={0,2}$/, 'The recording is not base64'),
  mimeType: z.string().min(1).max(100),
  role: roleSchema.nullable(),
  requestId: z.string().uuid(),
  subjectId: teamIdSchema.optional(),
}).strict();

export function registerAssistantTeamUxRoutes(): void {
  // Wizard Step 1: create or assign the team's Chief coordinator in one step.
  app.post('/api/assistant-teams/:id/chief', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    await requireTeamMember(auth, teamId);
    const input = chiefSetupSchema.parse(request.body);
    const team = await getTeam(teamId);
    const localNodeId = (await getClusterNode()).id;
    let assistantId: string;
    if (input.mode === 'existing') {
      const profile = await getPersonalAssistantById(input.assistantId);
      if (!profile || profile.nodeId !== team.hostNodeId) throw new TeamError('Pick an assistant on the team host', 400);
      if (profile.accountId !== auth.accountId) throw new TeamError('Only its owner can add an assistant to a team', 403);
      assistantId = profile.id;
    } else {
      const engine = input.executionSettings?.harnessId ?? input.harnessId ?? 'pi';
      const sessionId = randomUUID();
      await asNode(async () => {
        await ensureConversationRecord(team.projectId, engine, sessionId, localNodeId);
        await ensureSessionTitle(sessionId, input.name);
      });
      const created = await savePersonalAssistant(team.executorAccountId, {
        projectId: team.projectId,
        engine,
        sessionId,
        nodeId: localNodeId,
        name: input.name,
        instructions: input.instructions?.trim() || DEFAULT_CHIEF_INSTRUCTIONS,
        allowTerminal: true,
        allowBrowser: true,
        mcpServerNames: null,
        executionSettings: input.executionSettings ?? null,
      });
      assistantId = created.id;
    }
    const existing = (await listTeamAgents(teamId)).filter(m => m.role !== input.role && m.assistantId !== assistantId);
    const nextMembers = [{ role: input.role, assistantId }, ...existing.map(m => ({ role: m.role, assistantId: m.assistantId }))];
    const revision = await saveTeamMembers(teamId, nextMembers, input.role, team.revision);
    announceAssistantChanges();
    return { revision, role: input.role, assistantId };
  }));

  // A request spoken in the team chat: transcribed here and sent as the person's words, marked as spoken.
  app.post('/api/assistant-teams/:id/voice-requests', teamRoute(async (request, response) => {
    const member = await requireTeamMember(authSession(response), teamIdSchema.parse(request.params.id));
    const input = voiceRequestSchema.parse(request.body);
    const audio = Buffer.from(input.audio, 'base64');
    return { request: await startTeamVoiceRequest(member, { role: input.role, audio, mimeType: input.mimeType, requestId: input.requestId, subjectId: input.subjectId ?? null }) };
  }));

  // The answer to a spoken request, read aloud (MP3).
  app.get('/api/assistant-teams/:id/requests/:requestId/voice', (request, response, next) => {
    (async () => {
      const member = await requireTeamMember(authSession(response), teamIdSchema.parse(request.params.id));
      const audio = await teamReplySpeech(member, z.string().regex(/^[0-9a-f]{64}$/).parse(request.params.requestId));
      response.type('audio/mpeg').set('Cache-Control', 'private, max-age=3600').send(audio);
    })().catch(error => sendTeamError(error, response, next));
  });

  // Host catalog (metadata only, never secret values) + local Kokoro voice options for wizard & settings.
  // Pass ?light=1 to skip slow harness/model probes when only host + voice options are needed (e.g. Wizard Step 3).
  app.get('/api/assistant-teams/:id/catalog', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    await requireTeamMember(auth, teamId);
    const light = request.query.light === '1';
    const host = await getClusterNode();
    let catalog = null;
    if (!light) {
      // Keep discovery shared only inside one authorized session; never reuse returned inventory across users.
      const key = JSON.stringify([auth.id, auth.accountId, teamId]);
      let request = catalogInFlight.get(key);
      if (!request) {
        request = readTeamNodeCatalog(teamId).finally(() => catalogInFlight.delete(key));
        catalogInFlight.set(key, request);
      }
      catalog = await request;
    }
    return {
      host: { id: host.id, name: host.name },
      ...(catalog ? { catalog } : {}),
      voice: {
        local: localVoiceStatus(),
        kokoroVoices: KOKORO_VOICES.map(id => ({ id, label: voiceLabel(id) })),
        openaiVoices: OPENAI_VOICES,
      },
    };
  }));

  // Detailed redacted execution trace for one assignment (Execution Detail modal).
  app.get('/api/assistant-teams/:id/assignments/:assignmentId/trace', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    await requireTeamMember(auth, teamId);
    const assignmentId = z.string().min(1).max(200).parse(request.params.assignmentId);
    return { trace: await readAssignmentExecutionDetail(teamId, assignmentId) };
  }));

  // In-context member connections view (works for both standalone and team-created assistants).
  app.get('/api/assistant-teams/:id/members/:role/connections', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    const project = await asNode(() => getProject(team.projectId));
    if (!project) throw new TeamError('Team project unavailable', 404);
    const host = await getClusterNode();
    const harness = profile.executionSettings?.harnessId ?? profile.engine;
    const [inventory, preferences, attachedSecrets, secretCatalog] = await Promise.all([
      asNode(() => resourceInventory({ projectPath: project.path, projectId: project.id, conversationId: profile.sessionId, ignoreAssistantPreferences: true })),
      assistantResourcePreferences(profile.id),
      listAssistantAttachedSecrets(profile, team.projectId),
      listNodeSecretCatalog(teamId),
    ]);
    const usable = (activation: Record<string, { enabled: boolean } | undefined> | undefined) => !activation || activation[harness] === undefined || Boolean(activation[harness]?.enabled);
    const skills = inventory.skills.filter(skill => skill.harnesses.includes(harness as never) && usable(skill.activation))
      .map(skill => ({ name: skill.name, description: skill.description, origin: skill.origin, enabled: !preferences.disabledSkills.includes(skill.name) }));
    const mcpServers = [...new Map(inventory.mcpServers.map(server => [server.name, server])).values()]
      .map(server => ({ name: server.name, source: server.source, enabled: profile.mcpServerNames === null || profile.mcpServerNames.includes(server.name) }));
    const attachedLoginIds = await assistantLoginProfileIds(profile.id);
    let logins: Awaited<ReturnType<typeof loginState>>[] = [];
    let savedLogins: Array<{ profileId: string; label: string; sites: string[] }> = [];
    try {
      logins = await Promise.all(attachedLoginIds.map(profileId => loginState(profileId, profile)));
      const localProfiles = await browserRuntime().profiles(team.projectId);
      savedLogins = localProfiles.filter(item => !attachedLoginIds.includes(item.id)).map(item => ({ profileId: item.id, label: item.label, sites: item.sites ?? [] }));
    } catch { /* browser runtime may be idle */ }
    return {
      role,
      host: { id: host.id, name: host.name },
      editable: profile.accountId === auth.accountId || team.executorAccountId === auth.accountId,
      profile: {
        id: profile.id,
        name: profile.name,
        engine: profile.engine,
        projectId: team.projectId,
        sessionId: profile.sessionId,
        allowBrowser: profile.allowBrowser,
        allowTerminal: profile.allowTerminal,
        mcpServerNames: profile.mcpServerNames,
        executionSettings: profile.executionSettings,
      },
      attachedSecrets,
      availableSecrets: secretCatalog.secrets,
      unusableSecrets: secretCatalog.unusableSecrets,
      mcpServers,
      skills,
      logins,
      savedLogins,
    };
  }));

  // Update member connections (MCP servers, skills, browser/terminal toggles, attached secrets).
  app.put('/api/assistant-teams/:id/members/:role/connections', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    const input = memberConnectionsUpdateSchema.parse(request.body);
    let updatedProfile = profile;
    if (input.executionSettings) await validateExecutionSettingsChoice(input.executionSettings);
    if (input.allowBrowser !== undefined || input.allowTerminal !== undefined || input.mcpServerNames !== undefined || input.executionSettings !== undefined) {
      updatedProfile = await savePersonalAssistant(profile.accountId, {
        projectId: profile.projectId,
        engine: profile.engine,
        sessionId: profile.sessionId,
        nodeId: profile.nodeId,
        name: profile.name,
        instructions: profile.instructions,
        allowBrowser: input.allowBrowser ?? profile.allowBrowser,
        allowTerminal: input.allowTerminal ?? profile.allowTerminal,
        mcpServerNames: input.mcpServerNames !== undefined ? input.mcpServerNames : profile.mcpServerNames,
        classifierId: profile.classifierId,
        executionSettings: input.executionSettings !== undefined ? input.executionSettings : profile.executionSettings,
      }, profile.id);
    }
    if (input.disabledSkills !== undefined || input.disabledPlugins !== undefined) {
      const currentPrefs = await assistantResourcePreferences(profile.id);
      await saveResourcePreferences(profile.id, {
        disabledSkills: input.disabledSkills ?? currentPrefs.disabledSkills,
        disabledPlugins: input.disabledPlugins ?? currentPrefs.disabledPlugins,
      });
    }
    if (input.secretAccountIds !== undefined) {
      const currentIds = new Set((await listAssistantAttachedSecrets(updatedProfile)).map(s => s.id));
      const wantedIds = new Set(input.secretAccountIds);
      const usable = new Set((await listNodeSecretCatalog(teamId)).secrets.map(s => s.id));
      for (const secretId of wantedIds) {
        if (!currentIds.has(secretId)) {
          if (!usable.has(secretId)) throw new TeamError('Selected secret is not usable in this team project', 400);
          await attachOrDetachAssistantSecret(updatedProfile, secretId, 'attach');
        }
      }
      for (const secretId of currentIds) {
        if (!wantedIds.has(secretId)) await attachOrDetachAssistantSecret(updatedProfile, secretId, 'detach');
      }
    }
    await invalidateAssistantLiveSessions(updatedProfile, true, true);
    announceAssistantChanges();
    announceTeamChange(teamId);
    return { ok: true };
  }));

  // Create a new secret directly in Joint Bob Secrets (never touches chat) and attach it to this team member.
  app.post('/api/assistant-teams/:id/members/:role/secrets', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    const input = memberSecretCreateSchema.parse(request.body);
    const created = await saveSecretAccount({
      provider: input.provider,
      label: input.label,
      replicate: false,
      variables: input.variables.map(item => ({ name: item.name, kind: 'value' as const, value: item.value })),
    });
    const db = await clusterV2Database();
    const localNodeId = (await getClusterNode()).id;
    ensureSecretSharingSchema(db);
    const existingGrants = secretGrants(db, localNodeId, created.id);
    if (!existingGrants.some(grant => grant.clusterId === team.clusterId && grant.nodeId === null)) {
      setSecretGrants(db, localNodeId, created.id, [...existingGrants, { clusterId: team.clusterId, nodeId: null }]);
    }
    await attachOrDetachAssistantSecret(profile, created.id, 'attach');
    await invalidateAssistantLiveSessions(profile, false, true);
    announceAssistantChanges();
    announceTeamChange(teamId);
    response.status(201);
    return { secret: { id: created.id, label: created.label, provider: created.provider, variableNames: created.variables.map(v => v.name) } };
  }));

  // Open a new persistent live Homeserver browser profile for this team member.
  app.post('/api/assistant-teams/:id/members/:role/logins', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    const input = newLoginSchema.parse(request.body);
    const named = (await browserRuntime().profiles(team.projectId)).find(item => item.label === input.label);
    if (named && !(await assistantLoginProfileIds(profile.id)).includes(named.id)) {
      throw new TeamError(`This team already has a saved login named "${input.label}". Choose another name, or attach the saved login.`, 409);
    }
    const local = await getClusterNode();
    // Asking to sign in again under the same name reopens the member's own login rather than failing on the name.
    const own = (await assistantLoginProfileIds(profile.id)).find(id => browserRuntime().profileOrNull(id)?.label === input.label);
    if (own) await grantMemberOwnConversation(profile, team.projectId, own);
    const started = await browserOperation({
      operation: 'start',
      args: { projectId: team.projectId, engine: profile.engine, conversationId: profile.sessionId, appNodeId: local.id, url: input.url, ...(own ? { profileId: own } : { profileName: input.label }) },
    }, await humanActor(auth), local.id) as { session: BrowserSessionView };
    const profileId = started.session.profileId;
    if (!profileId) throw new TeamError('Browser started without a saved profile', 500);
    await browserOperation({
      operation: 'command',
      args: { id: started.session.id, command: { action: 'takeControl', force: true } },
    }, await humanActor(auth), local.id).catch(() => {});
    const db = await personalAssistantDatabase();
    db.prepare('INSERT OR IGNORE INTO personal_assistant_logins (assistant_id, profile_id, created_at) VALUES (?,?,?)').run(profile.id, profileId, new Date().toISOString());
    await syncMemberLoginGrants(profile, team.projectId);
    announceAssistantChanges();
    announceTeamChange(teamId);
    response.status(201);
    return {
      login: await loginState(profileId, profile),
      session: { id: started.session.id, nodeId: local.id, projectId: team.projectId, engine: profile.engine, conversationId: profile.sessionId, appNodeId: local.id },
    };
  }));

  // Reopen an attached browser profile live on Homeserver (e.g., QR / SSO re-auth).
  app.post('/api/assistant-teams/:id/members/:role/logins/:profileId/open', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    const profileId = z.string().uuid().parse(request.params.profileId);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    if (!(await assistantLoginProfileIds(profile.id)).includes(profileId)) throw new TeamError('Login not found', 404);
    const url = z.object({ url: browserWebUrlSchema.optional() }).strict().parse(request.body ?? {}).url;
    await grantMemberOwnConversation(profile, team.projectId, profileId);
    const local = await getClusterNode();
    const started = await browserOperation({
      operation: 'start',
      args: { projectId: team.projectId, engine: profile.engine, conversationId: profile.sessionId, appNodeId: local.id, profileId, ...(url ? { url } : {}) },
    }, await humanActor(auth), local.id) as { session: BrowserSessionView };
    await browserOperation({
      operation: 'command',
      args: { id: started.session.id, command: { action: 'takeControl', force: true } },
    }, await humanActor(auth), local.id).catch(() => {});
    return {
      login: await loginState(profileId, profile),
      session: { id: started.session.id, nodeId: local.id, projectId: team.projectId, engine: profile.engine, conversationId: profile.sessionId, appNodeId: local.id },
    };
  }));

  // The person finished signing in: close the sign-in browser, so the member's work can open the saved login.
  app.post('/api/assistant-teams/:id/members/:role/logins/:profileId/signed-in', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    const profileId = z.string().uuid().parse(request.params.profileId);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    if (!(await assistantLoginProfileIds(profile.id)).includes(profileId)) throw new TeamError('Login not found', 404);
    const runtime = browserRuntime();
    // Only the sign-in browser, which runs in the member's own conversation; work using the login elsewhere is left alone.
    if (runtime.profileHolder(profileId)?.conversationId === profile.sessionId) await runtime.closeProfileSessions(profileId);
    announceTeamChange(teamId);
    return { login: await loginState(profileId, profile) };
  }));

  // Attach an existing saved browser profile to this team member.
  app.post('/api/assistant-teams/:id/members/:role/logins/attach', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    const { profileId } = z.object({ profileId: z.string().uuid() }).strict().parse(request.body);
    const local = await getClusterNode();
    // Attaching grants the profile to the member, so only one its conversation can already reach may be named.
    const listed = await browserOperation({ operation: 'profiles', args: { projectId: team.projectId, conversationId: profile.sessionId } }, await humanActor(auth), local.id) as { profiles: Array<{ id: string }> };
    if (!listed.profiles.some(item => item.id === profileId)) throw new TeamError("This login isn't available to this member's conversation on this machine", 404);
    const db = await personalAssistantDatabase();
    db.prepare('INSERT OR IGNORE INTO personal_assistant_logins (assistant_id, profile_id, created_at) VALUES (?,?,?)').run(profile.id, profileId, new Date().toISOString());
    await syncMemberLoginGrants(profile, team.projectId);
    announceAssistantChanges();
    announceTeamChange(teamId);
    response.status(201);
    return { login: await loginState(profileId, profile) };
  }));

  // Detach a saved browser profile from this team member.
  app.delete('/api/assistant-teams/:id/members/:role/logins/:profileId', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const role = roleSchema.parse(request.params.role);
    const profileId = z.string().uuid().parse(request.params.profileId);
    await requireTeamMember(auth, teamId);
    const { team, profile } = await resolveTeamMemberProfile(teamId, role);
    assertMemberEditable(auth, team, profile);
    const db = await personalAssistantDatabase();
    db.prepare('DELETE FROM personal_assistant_logins WHERE assistant_id=? AND profile_id=?').run(profile.id, profileId);
    announceAssistantChanges();
    announceTeamChange(teamId);
    return { ok: true };
  }));

  // List live team automations/schedules and specialist automation requests awaiting Chief approval.
  app.get('/api/assistant-teams/:id/automations', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    await requireTeamMember(auth, teamId);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).strict().parse(request.query);
    return listTeamAutomations(teamId, limit);
  }));

  // Human team member can also approve or reject a specialist automation request directly from Team UI.
  app.post('/api/assistant-teams/:id/automations/requests/:requestId/decide', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const member = await requireTeamMember(auth, teamId);
    const requestId = z.string().uuid().parse(request.params.requestId);
    const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().max(500).optional() }).strict().parse(request.body);
    return { request: await decideTeamAutomationRequest(teamId, requestId, body.decision, { kind: 'human', accountId: member.accountId }, body.note) };
  }));

  // List conversational in-chat access requests (secrets, persistent browser logins, MCP, skills).
  app.get('/api/assistant-teams/:id/access-requests', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    await requireTeamMember(auth, teamId);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).strict().parse(request.query);
    return { requests: await listTeamAccessRequests(teamId, limit) };
  }));

  // Mark an access request granted or declined; for MCP/skill grants, apply the attachment immediately.
  app.post('/api/assistant-teams/:id/access-requests/:requestId/resolve', teamRoute(async (request, response) => {
    const auth = authSession(response);
    const teamId = teamIdSchema.parse(request.params.id);
    const member = await requireTeamMember(auth, teamId);
    const requestId = z.string().uuid().parse(request.params.requestId);
    const body = z.object({
      decision: z.enum(['granted', 'declined']),
      resourceId: z.string().trim().min(1).max(200).optional(),
      note: z.string().trim().max(500).optional(),
    }).strict().parse(request.body);
    const existing = await getTeamAccessRequest(teamId, requestId);
    if (!existing) throw new TeamError('Unknown access request', 404);
    if (body.decision === 'granted' && existing.state === 'pending' && (existing.kind === 'mcp' || existing.kind === 'skill')) {
      const { team, profile } = await resolveTeamMemberProfile(teamId, existing.targetRole);
      assertMemberEditable(auth, team, profile);
      if (existing.kind === 'mcp' && existing.mcpServer) {
        if (profile.mcpServerNames !== null && !profile.mcpServerNames.includes(existing.mcpServer)) {
          const updatedProfile = await savePersonalAssistant(profile.accountId, {
            projectId: profile.projectId,
            engine: profile.engine,
            sessionId: profile.sessionId,
            nodeId: profile.nodeId,
            name: profile.name,
            instructions: profile.instructions,
            allowBrowser: profile.allowBrowser,
            allowTerminal: profile.allowTerminal,
            mcpServerNames: [...profile.mcpServerNames, existing.mcpServer],
            classifierId: profile.classifierId,
            executionSettings: profile.executionSettings,
          }, profile.id);
          await invalidateAssistantLiveSessions(updatedProfile, true, true);
          announceAssistantChanges();
        }
      } else if (existing.kind === 'skill' && existing.skillName) {
        const prefs = await assistantResourcePreferences(profile.id);
        if (prefs.disabledSkills.includes(existing.skillName)) {
          await saveResourcePreferences(profile.id, {
            disabledSkills: prefs.disabledSkills.filter(name => name !== existing.skillName),
            disabledPlugins: prefs.disabledPlugins,
          });
          await invalidateAssistantLiveSessions(profile, true, true);
          announceAssistantChanges();
        }
      }
    }
    if (body.decision === 'granted' && existing.state === 'pending' && existing.kind === 'secret' && body.resourceId) {
      await detachReplacedSecrets(auth, existing, body.resourceId);
    }
    const resolved = await resolveTeamAccessRequest(teamId, requestId, body.decision, member.accountId, { resourceId: body.resourceId, note: body.note });
    return { request: resolved };
  }));

  // Dynamic PWA manifest for a team shortcut (works over Relay, Tailscale, or localhost with relative start_url).
  app.get('/team/:id/manifest.webmanifest', async (request, response) => {
    const parsed = teamIdSchema.safeParse(request.params.id);
    if (!parsed.success) { response.status(400).end(); return; }
    const teamId = parsed.data;
    let label = 'Assistant Team';
    const auth = response.locals.authSession as AuthSession | undefined;
    if (auth) {
      try {
        await requireTeamMember(auth, teamId);
        const team = await getTeam(teamId);
        if (team.name?.trim()) label = team.name.trim();
      } catch { /* fall back to generic name without leaking team info */ }
    }
    const chatUrl = `/teams/${encodeURIComponent(teamId)}`;
    const settingsUrl = `/?team=${encodeURIComponent(teamId)}&tab=settings`;
    response.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.json({
      name: `${label} · Joint Bob`,
      short_name: label.slice(0, 24),
      description: 'Direct access to your Assistant Team chat and settings.',
      // Its own id, so a phone that already has Joint Bob installed still offers to install the team.
      id: chatUrl,
      start_url: chatUrl,
      scope: '/',
      display: 'standalone',
      background_color: '#1b1815',
      theme_color: '#1b1815',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
      shortcuts: [
        { name: 'Team Chat', short_name: 'Chat', url: chatUrl },
        { name: 'Team Settings', short_name: 'Settings', url: settingsUrl },
      ],
    });
  });

  // The Teams page (/teams, /teams/:id): the app itself, which reads the path and opens the team list and chat.
  // A team's own page names its own install manifest, so it can be put on a home screen as that team.
  app.get('/teams', (_request, response) => { response.sendFile(path.join(publicDir, 'index.html')); });
  app.get('/teams/:id', (request, response) => {
    const parsed = teamIdSchema.safeParse(request.params.id);
    if (!parsed.success) { response.sendFile(path.join(publicDir, 'index.html')); return; }
    response.type('html').setHeader('Cache-Control', 'no-cache');
    response.send(teamPage(parsed.data));
  });

  // Clean short links (/team/:id and /team/:id/:tab) that work over any Relay or Tailscale URL.
  // The team's chat link opens the Teams page; the other tabs open in the app, which has them.
  app.get('/team/:id/:tab', (request, response) => {
    const parsed = teamIdSchema.safeParse(request.params.id);
    const tab = z.enum(['live', 'assistants', 'memory', 'settings']).safeParse(request.params.tab);
    if (!parsed.success || !tab.success) { response.redirect(302, '/'); return; }
    response.redirect(302, tab.data === 'live' ? `/teams/${encodeURIComponent(parsed.data)}` : `/?team=${encodeURIComponent(parsed.data)}&tab=${tab.data}`);
  });
  app.get('/team/:id', (request, response) => {
    const parsed = teamIdSchema.safeParse(request.params.id);
    if (!parsed.success) { response.redirect(302, '/'); return; }
    response.redirect(302, `/teams/${encodeURIComponent(parsed.data)}`);
  });
}

const appManifestLink = '<link rel="manifest" href="/manifest.webmanifest" />';
/** The app page with the team's manifest in place of the app's. Credentials let the manifest carry the team's name. */
function teamPage(teamId: string): string {
  const page = readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  if (!page.includes(appManifestLink)) throw new Error('index.html no longer links the app manifest');
  return page.replace(appManifestLink, `<link rel="manifest" href="/team/${encodeURIComponent(teamId)}/manifest.webmanifest" crossorigin="use-credentials" />`);
}
