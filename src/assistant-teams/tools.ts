import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpAgentIdentity } from '../mcp/agent.js';
import { z } from 'zod';
import { teamConversation } from './runtime.js';
import { assignmentDatabase, delegateTeamAssignment, delegateToSubteam, readTeamWork, requireLiveTeamBob, teamDispatchActive } from './assignments.js';
import { getTeam, getTeamAssignment, listTeamAgents, teamCoordinator, TEAM_ROLE_PATTERN, TeamError, type TeamAssignment } from './store.js';
import { getPersonalAssistantById } from '../personal-assistants.js';
/** The account a member runs as: the owner of the picked assistant. */
async function memberOwner(teamId:string,role:string):Promise<string|undefined>{const member=(await listTeamAgents(teamId)).find(item=>item.role===role);return member&&(await getPersonalAssistantById(member.assistantId))?.accountId;}
import { createTeamProposal, inspectTeamAgent, listTeamAgentSummaries, listTeamProposals, readAssignmentTrace, readTeamNodeCatalog } from './proposals.js';
import { decideTeamAutomationRequest, listTeamAutomations, requestTeamAutomation } from './automations.js';
import { createTeamAccessRequest } from './access-requests.js';
import { requireTeamExecution } from './access.js';
import { createTeamReturnLink } from './reports.js';
import { listTeamTelegramGroups, postToTeamTelegramGroups } from './telegram-posts.js';
import { runningPromptRequestId } from '../assistant-collaboration/bridge-tools.js';

const executionSettingsProp = {
 type:['object','null'] as const,
 description:'Optional explicit model override; omit or pass null to use Auto mode (Bob difficulty routing, recommended default).',
 properties:{harnessId:{type:'string'},provider:{type:'string'},modelId:{type:'string'},reasoning:{type:'string'}},
 required:['harnessId','provider','modelId','reasoning'],
 additionalProperties:false,
};
const skillBundleProp = {
 type:'array',
 items:{type:'object',properties:{files:{type:'array',items:{type:'object',properties:{relativePath:{type:'string'},content:{type:'string'}},required:['relativePath','content'],additionalProperties:false}}},required:['files'],additionalProperties:false},
};

export const TEAM_TOOLS:Tool[]=[
 {name:'team_list_agents',description:'List this team’s members: role names, assistants, readiness, harness/model (Auto mode by default unless overridden), tools (terminal/browser/MCP), attached secrets (metadata only, including whether each is usable in this team project), skills, instructions preview, and usage stats. Only the coordinator may use this. Child answers are INTERNAL ONLY.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'team_inspect_agent',description:'Inspect one member of THIS team in detail: full standing instructions, own skills (including SKILL.md), disabled skills/plugins, MCP servers, attached secrets metadata, browser logins, files, memory excerpt, model/harness (null = Auto mode), and usage stats.',inputSchema:{type:'object',properties:{role:{type:'string'}},required:['role'],additionalProperties:false}},
 {name:'team_node_catalog',description:'List what is available on this host node to equip or create team assistants: attachable secrets usable in this team project (metadata only: id, label, provider, variable names — NEVER values), unusableSecrets (secrets present on this host but not granted/scoped for this team project), MCP servers, node skills (requiredEnv lists the secret variable names a skill needs: match them against secrets here, never search the filesystem for them) and plugins, ready harnesses/models/thinking levels, saved browser profiles, and host assistants not yet in this team.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'team_list_proposals',description:'List pending and recent team change proposals (IDs, states, summaries, full proposed changes, previews, and results). Check this before proposing or revising changes when a user comments on or modifies a pending proposal.',inputSchema:{type:'object',properties:{state:{type:'string',enum:['pending','all']},limit:{type:'integer',minimum:1,maximum:50}},additionalProperties:false}},
 {name:'team_delegate',description:'Delegate one explicit request to another team member by role name (see team_list_agents). Also use this to prompt an assistant back with feedback if its work was incomplete or not good enough. Returns a durable assignment ID, not a promise. Stop and wait if results are outstanding; you will resume with stored results. At most ten delegated turns per root.',inputSchema:{type:'object',properties:{role:{type:'string'},message:{type:'string'}},required:['role','message'],additionalProperties:false}},
 {name:'team_list_subteams',description:'List the sub-teams linked to this team: other teams on this machine, each with its own Chief, members and memory. Hand work to one with team_delegate_subteam.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'team_delegate_subteam',description:'Hand one explicit request to a linked sub-team (by name, see team_list_subteams). Its Chief runs it with its own members and its answer comes back to you like a member\u2019s result, as INTERNAL ONLY material for you to review and publish. A question it asks reaches you the same way: put it to the person, then hand their answer to the sub-team again. Counts toward the ten delegated turns. Stop and wait after handing work over.',inputSchema:{type:'object',properties:{subteam:{type:'string'},message:{type:'string'}},required:['subteam','message'],additionalProperties:false}},
 {name:'team_subteam_memory',description:'Read a linked sub-team\u2019s shared memory (read only): without topic, list its topics (q searches them); with topic, read that topic.',inputSchema:{type:'object',properties:{subteam:{type:'string'},topic:{type:'string'},q:{type:'string'}},required:['subteam'],additionalProperties:false}},
 {name:'team_read_assignment',description:'Read the durable state, result, and execution trace (tool calls, errors, model used) of work in this conversation: your own request, or an earlier one such as work you delegated before the person asked for status. Never publish before all children have completed.',inputSchema:{type:'object',properties:{assignmentId:{type:'string'},includeTrace:{type:'boolean'}},required:['assignmentId'],additionalProperties:false}},
 {name:'team_propose_changes',description:'Propose one or more permanent live changes to assistants or roster in THIS team (can bundle multiple changes into one approval card). Pass supersedeProposalId to cancel and replace an existing pending proposal when the user asks to modify it. Field names per kind: update_assistant (role + optional name, instructions, allowTerminal, allowBrowser, mcpServerNames, executionSettings [null for Auto mode], disabledSkills, disabledPlugins), split_member (role, newMembers: [{role, name, instructions, inheritSecrets?, inheritLogins?, inheritSkills?, allowTerminal?, allowBrowser?, mcpServerNames?, executionSettings?, secretAccountIds?, loginProfileIds?, skills?}], keepSource?: boolean, sourceUpdates?: {...}), attach_secret/detach_secret (role, secretAccountId), upsert_skill (role, files: [{relativePath, content}] including SKILL.md), delete_skill (role, skillName), attach_login/detach_login (role, profileId), create_member (role, name, instructions + optional allowTerminal, allowBrowser, mcpServerNames, executionSettings [omit/null for Auto mode], secretAccountIds, skills), add_member (role, assistantId), rename_role (role, newRole), remove_member (role), rename_team (name: the team display name, no role). A human team member must approve in Telegram or UI; once approved, changes apply live immediately and your turn automatically resumes.',inputSchema:{type:'object',properties:{summary:{type:'string',description:'Short human-readable title of the bundled change'},rationale:{type:'string',description:'Why these changes are needed based on the task or assistant review'},supersedeProposalId:{type:'string',description:'Optional UUID of an existing pending proposal to cancel and replace with this revised proposal'},changes:{type:'array',minItems:1,maxItems:20,items:{type:'object',properties:{kind:{type:'string',enum:['update_assistant','split_member','attach_secret','detach_secret','upsert_skill','delete_skill','attach_login','detach_login','create_member','add_member','rename_role','remove_member','rename_team']},role:{type:'string',description:'Target role name (lowercase letters, digits, underscores)'},name:{type:'string'},instructions:{type:'string'},allowTerminal:{type:'boolean'},allowBrowser:{type:'boolean'},mcpServerNames:{type:['array','null'],items:{type:'string'}},executionSettings:executionSettingsProp,disabledSkills:{type:'array',items:{type:'string'}},disabledPlugins:{type:'array',items:{type:'string'}},secretAccountId:{type:'string',description:'Secret account UUID for attach_secret / detach_secret (from team_node_catalog.secrets)'},secretAccountIds:{type:'array',items:{type:'string'},description:'Secret account UUIDs for create_member (from team_node_catalog.secrets)'},files:{type:'array',items:{type:'object',properties:{relativePath:{type:'string'},content:{type:'string'}},required:['relativePath','content'],additionalProperties:false}},skillName:{type:'string'},profileId:{type:'string'},skills:skillBundleProp,assistantId:{type:'string'},newRole:{type:'string'},keepSource:{type:'boolean',description:'For split_member: keep (and optionally update) the source role instead of removing it'},sourceUpdates:{type:'object',properties:{name:{type:'string'},instructions:{type:'string'},allowTerminal:{type:'boolean'},allowBrowser:{type:'boolean'},mcpServerNames:{type:['array','null'],items:{type:'string'}},executionSettings:executionSettingsProp},additionalProperties:false},newMembers:{type:'array',minItems:1,maxItems:6,items:{type:'object',properties:{role:{type:'string'},name:{type:'string'},instructions:{type:'string'},allowTerminal:{type:'boolean'},allowBrowser:{type:'boolean'},mcpServerNames:{type:['array','null'],items:{type:'string'}},executionSettings:executionSettingsProp,inheritSecrets:{type:'boolean'},inheritLogins:{type:'boolean'},inheritSkills:{type:'boolean'},secretAccountIds:{type:'array',items:{type:'string'}},loginProfileIds:{type:'array',items:{type:'string'}},skills:skillBundleProp},required:['role','name','instructions'],additionalProperties:false}}},required:['kind']}}},required:['summary','rationale','changes'],additionalProperties:false}},
 {name:'team_decide_automation',description:'As Chief (coordinator), approve or reject a specialist agent’s pending request to create a scheduled task or webhook automation. Approving creates the live automation immediately on this host node.',inputSchema:{type:'object',properties:{requestId:{type:'string',description:'UUID of the pending automation request'},decision:{type:'string',enum:['approve','reject']},note:{type:'string',description:'Optional short explanation for the team log'}},required:['requestId','decision'],additionalProperties:false}},
 {name:'team_telegram_groups',description:'List the Telegram groups linked to this team, with their chat IDs and titles. A team can be linked to several groups; a request is normally answered only in the group it came from.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'team_telegram_post',description:'Post a message to the team\u2019s Telegram groups: the ones named by chatIds (see team_telegram_groups), or every linked group when chatIds is left out. Use it to announce something in other groups than the one a request came from. It is a new message, not a reply. Post only what the person asked to share, or the outcome of work they asked you to announce.',inputSchema:{type:'object',properties:{text:{type:'string'},chatIds:{type:'array',items:{type:'string'},description:'Chat IDs from team_telegram_groups. Leave out to post to every linked group.'}},required:['text'],additionalProperties:false}},
 {name:'team_report_back_link',description:'Get a one-time link that reports back to you when work you passed outside this team (another Joint Bob agent, an automation, a person) is done. Give the link to whoever does the work and ask them to POST their result to it, as plain text or JSON {"message":"..."}. Their report reaches you as a new request with "about" attached, and your answer is posted to the team\u2019s Telegram groups. The link works once and expires after 30 days.',inputSchema:{type:'object',properties:{about:{type:'string',description:'What the passed-on work is, so you know what the report answers.'}},required:['about'],additionalProperties:false}},
];
export const TEAM_AUTOMATION_MEMBER_TOOLS:Tool[]=[
 {name:'team_list_automations',description:'List live scheduled tasks and webhook automations for this team, plus pending/recent automation requests awaiting Chief approval.',inputSchema:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:100}},additionalProperties:false}},
 {name:'team_propose_automation',description:'Propose creating a scheduled task or webhook automation for this team (targeting your own role by default, or another team role). Specialist requests require approval from the Chief (coordinator); Chief requests apply immediately. Agents run in Auto mode unless pinned.',inputSchema:{type:'object',properties:{name:{type:'string',description:'Short automation name (e.g. "Nightly AI-DLC regression check")'},trigger:{type:'string',enum:['schedule','webhook']},targetRole:{type:'string',description:'Optional team role to run this automation (defaults to your own role)'},instructions:{type:'string',description:'Standing prompt / instructions executed on each run'},schedule:{type:['object','null'],description:'Required when trigger="schedule". Uses IANA timezone (e.g. "UTC" or "Asia/Jerusalem").',properties:{frequency:{type:'string',enum:['once','minutely','hourly','daily','weekly','monthly']},intervalMinutes:{type:'integer'},intervalHours:{type:'integer'},hour:{type:'integer'},minute:{type:'integer'},weekday:{type:'integer'},timezone:{type:'string'},startHour:{type:'integer'},days:{type:'array',items:{type:'integer'}},quietStart:{type:'string'},quietEnd:{type:'string'},startDate:{type:'string'},endDate:{type:'string'}},required:['frequency','hour','minute','weekday','timezone'],additionalProperties:false},rationale:{type:'string',description:'Why the team needs this automation or scheduled task'},enabled:{type:'boolean'},pauseOnFailure:{type:'boolean'},secretAccountIds:{type:'array',items:{type:'string'}}},required:['name','trigger','instructions','rationale'],additionalProperties:false}},
 {name:'team_request_access',description:'Ask the human inline in Team Chat for missing access: a new API secret (kind="secret" with variableNames), a persistent live browser login (kind="browser_login" with url), an MCP server (kind="mcp" with mcpServer), or a skill (kind="skill" with skillName). Credentials never enter chat, browser sessions persist on this host, and the human can review, edit, or revoke access anytime in Joint Bob.',inputSchema:{type:'object',properties:{role:{type:'string',description:'Target team role (defaults to caller role; Chief may specify any role on this team).'},kind:{type:'string',enum:['secret','browser_login','mcp','skill']},label:{type:'string',description:'Short title shown on the inline access card (e.g. "WhatsApp Web", "Sela Jira API Token").'},why:{type:'string',description:'Concise explanation of why this role needs this access.'},url:{type:'string',description:'Required for kind="browser_login": starting HTTP(S) URL for inline sign-in.'},variableNames:{type:'array',items:{type:'string'},description:'Required for kind="secret": UPPER_SNAKE_CASE environment variable names (e.g. ["JIRA_URL","JIRA_TOKEN"]).'},mcpServer:{type:'string',description:'Required for kind="mcp": MCP server name on this host.'},skillName:{type:'string',description:'Optional for kind="skill": skill name to enable or attach.'}},required:['kind','label','why'],additionalProperties:false}},
];
export const TEAM_MEMORY_TOOLS:Tool[]=[
 {name:'team_memory_read',description:'Read a memory topic and its revision. Scope "team" (default) is shared by every member; scope "member" is your own notes.',inputSchema:{type:'object',properties:{topic:{type:'string'},scope:{type:'string',enum:['team','member']}},required:['topic'],additionalProperties:false}},
 {name:'team_memory_list',description:'Page memory topics: the team\u2019s and your own notes, each marked with its scope and folder (offset, limit up to 100). Pass q to search topic names, folders, descriptions and text (case-insensitive).',inputSchema:{type:'object',properties:{offset:{type:'integer'},limit:{type:'integer'},q:{type:'string'}},additionalProperties:false}},
 {name:'team_memory_write',description:'Write memory through the serialized revision writer. Scope "team" (default) is read by every member, so use it only for what all of them need; scope "member" is your own notes, read only by you. Preserve proposals and disagreements and cite authorized source message IDs. Stale revisions conflict.',inputSchema:{type:'object',properties:{topic:{type:'string'},expectedRevision:{type:'integer'},description:{type:'string'},body:{type:'string'},sourceMessageIds:{type:'array',items:{type:'string'}},scope:{type:'string',enum:['team','member']},folder:{type:['string','null'],description:'Optional folder (a lowercase slug such as "clients" or "how-to") that groups related topics, each folder with its own INDEX.md. Omit to keep the topic where it is; null puts it at the top.'}},required:['topic','expectedRevision','description','body','sourceMessageIds'],additionalProperties:false}},
 {name:'team_memory_note_add',description:'Add a one-line note to your own short-term memory: what you should keep in mind for the next few days (a pending follow-up, a temporary state, a preference just stated). Only you see it, with every request. Old notes fade out on their own; put lasting facts in team_memory_write instead.',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}},
 {name:'team_memory_note_drop',description:'Drop one of your short-term notes by its id (shown in brackets in your short-term memory) once it no longer applies.',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}},
 {name:'team_memory_delete',description:'Delete an obsolete memory topic through the serialized revision writer (logged in change history and reversible). Pass expectedRevision from team_memory_read.',inputSchema:{type:'object',properties:{topic:{type:'string'},expectedRevision:{type:'integer'},scope:{type:'string',enum:['team','member']}},required:['topic','expectedRevision'],additionalProperties:false}},
];
export const TEAM_AGENT_TOOL_NAMES=[...TEAM_TOOLS,...TEAM_AUTOMATION_MEMBER_TOOLS,...TEAM_MEMORY_TOOLS].map(t=>`mcp__joint_bob__${t.name}`);
async function context(identity:McpAgentIdentity,live:boolean):Promise<TeamAssignment> {
 const conversation=await teamConversation(identity.projectId,identity.conversationId);
 if(!conversation)throw new TeamError('Live team member context required',403);
 const db=await assignmentDatabase(),team=await getTeam(conversation.teamId);
 // Listing happens while the runtime opens the session, before promptStarted. A running durable turn already exists then.
 // The turn keeps the topic of the engine the conversation started on; a pool may run it on another harness, whose token names that one.
 const requestId=runningPromptRequestId(identity.projectId,identity.conversationId);
 const rows=db.prepare(`SELECT a.record FROM assistant_team_assignments a JOIN personal_assistant_turns t ON t.request_id=a.request_id
 JOIN assistant_team_agents g ON g.assistant_id=t.assistant_id AND g.team_id=a.team_id
 WHERE a.team_id=? AND g.role=? AND t.status='running' AND t.topic_id=?`).all(team.id,conversation.role,`${conversation.engine}:${identity.conversationId}`);
 const a=rows.map(r=>JSON.parse(r.record as string) as TeamAssignment).find(a=>requestId?a.requestId===requestId:!live&&teamDispatchActive(a.id));
 if(!a||(!requestId&&!teamDispatchActive(a.id))||!['queued','running'].includes(a.state)||![a.requestedBy,await memberOwner(team.id,a.role)].includes(identity.account.accountId))throw new TeamError('Live team member context required',403);
 await requireTeamExecution(a.teamId,a.requestedBy);return a;
}
export async function listTeamTools(identity:McpAgentIdentity):Promise<Tool[]> {try{const a=await context(identity,false);return [...(a.role===await teamCoordinator(await getTeam(a.teamId))?TEAM_TOOLS:[]),...TEAM_AUTOMATION_MEMBER_TOOLS,...TEAM_MEMORY_TOOLS];}catch{return [];}}
export async function callTeamTool(identity:McpAgentIdentity,name:string,args:unknown):Promise<CallToolResult> {
 try {
 const a=await context(identity,true);let result:unknown;
 const memberAllowed = name.startsWith('team_memory_') || name === 'team_list_automations' || name === 'team_propose_automation' || name === 'team_request_access';
 if(!memberAllowed)await requireLiveTeamBob(a.id);
 if(name.startsWith('team_memory_')){
  const memory=await import('./memory.js');const member=await requireTeamExecution(a.teamId,a.requestedBy);
  if(name==='team_memory_read'){const {topic,scope}=z.object({topic:z.string(),scope:z.enum(['team','member']).default('team')}).strict().parse(args);result=await memory.readTeamMemoryTopic(member,topic,scope==='member'?a.role:null);}
  else if(name==='team_memory_list'){const p=z.object({offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(50),q:z.string().max(200).default('')}).strict().parse(args);result=await memory.listTeamMemoryTopics(member,p.offset,p.limit,a.role,p.q);}
  else if(name==='team_memory_note_add'){const {text}=z.object({text:z.string()}).strict().parse(args);result=await (await import('./short-term-memory.js')).addShortTermNote(a.teamId,a.role,text);}
  else if(name==='team_memory_note_drop'){const {id}=z.object({id:z.string().max(40)}).strict().parse(args);await (await import('./short-term-memory.js')).dropShortTermNote(a.teamId,a.role,id);result={dropped:id};}
  else if(name==='team_memory_write')result=await memory.writeTeamMemory(member,memory.teamMemoryWriteSchema.parse(args),a.role);
  else if(name==='team_memory_delete'){const p=memory.teamMemoryDeleteSchema.parse(args);result=await memory.deleteTeamMemory(member,p.topic,p.expectedRevision,p.scope==='member'?a.role:null);}
  else throw new TeamError('Unknown team memory tool',400);
 }
 else if(name==='team_list_automations'){
  const {limit}=z.object({limit:z.number().int().min(1).max(100).default(50)}).strict().parse(args);
  result=await listTeamAutomations(a.teamId,limit);
 }
 else if(name==='team_propose_automation'){
  const created=await requestTeamAutomation(a.id,args);
  result=created.request.state==='approved'
   ? {requestId:created.request.id,status:created.request.state,automationId:created.automation?.id,nextRun:created.automation?.nextRun??null,message:'Automation approved and created live on this host.'}
   : {requestId:created.request.id,status:created.request.state,message:'Automation request submitted for Chief approval. The Chief will review and approve or reject it.'};
 }
 else if(name==='team_request_access'){
  const created=await createTeamAccessRequest(a.id,args);
  result={requestId:created.id,status:created.state,role:created.targetRole,kind:created.kind,label:created.label,message:'Access request card sent to Team Chat. Tell the user concisely what you requested and wait for them to grant it.'};
 }
 else if(name==='team_decide_automation'){
  const input=z.object({requestId:z.string().uuid(),decision:z.enum(['approve','reject']),note:z.string().max(500).optional()}).strict().parse(args);
  const decided=await decideTeamAutomationRequest(a.teamId,input.requestId,input.decision,{kind:'chief',role:a.role},input.note);
  result={requestId:decided.id,status:decided.state,automationId:decided.automationId??null,error:decided.error??null};
 }
 else if(name==='team_telegram_groups'){z.object({}).strict().parse(args);result={groups:await listTeamTelegramGroups(a.teamId)};}
 else if(name==='team_telegram_post'){
  const {text,chatIds}=z.object({text:z.string().trim().min(1).max(20000),chatIds:z.array(z.string().min(1).max(40)).max(50).optional()}).strict().parse(args);
  result={postedTo:await postToTeamTelegramGroups(a,text,chatIds??null)};
 }
 else if(name==='team_report_back_link'){
  const {about}=z.object({about:z.string().min(1).max(2000)}).strict().parse(args);
  const secret=await createTeamReturnLink(a.teamId,about);
  const {urlBases}=await import('../server/routes/webhooks.js');
  result={links:(await urlBases()).map(base=>({label:base.label,url:`${base.base}/teamreport-${secret}`})),message:'Give one of these links to whoever does the work. It accepts one POST with the result as plain text or JSON {"message":"..."}.'};
 }
 else if(name==='team_list_agents'){z.object({}).strict().parse(args);result=await listTeamAgentSummaries(a.teamId);}
 else if(name==='team_inspect_agent'){const {role}=z.object({role:z.string().regex(TEAM_ROLE_PATTERN)}).strict().parse(args);result=await inspectTeamAgent(a.teamId,role);}
 else if(name==='team_node_catalog'){z.object({}).strict().parse(args);result=await readTeamNodeCatalog(a.teamId);}
 else if(name==='team_list_proposals'){
  const {state,limit}=z.object({state:z.enum(['pending','all']).default('all'),limit:z.number().int().min(1).max(50).default(20)}).strict().parse(args);
  const all=await listTeamProposals(a.teamId,limit);
  result=state==='pending'?all.filter(p=>p.state==='pending'):all;
 }
 else if(name==='team_delegate'){const input=z.object({role:z.string().regex(TEAM_ROLE_PATTERN),message:z.string().trim().min(1).max(18000)}).strict().parse(args);result=await delegateTeamAssignment(a.id,input.role,input.message);}
 else if(name==='team_list_subteams'){
  z.object({}).strict().parse(args);const {listSubteams,teamLabel}=await import('./subteams.js');
  result={subteams:await Promise.all((await listSubteams(a.teamId)).map(async team=>({id:team.id,name:teamLabel(team),chief:await teamCoordinator(team),members:(await listTeamAgents(team.id)).map(agent=>agent.role)})))};
 }
 else if(name==='team_delegate_subteam'){const input=z.object({subteam:z.string().min(1).max(200),message:z.string().trim().min(1).max(18000)}).strict().parse(args);result=await delegateToSubteam(a.id,input.subteam,input.message);}
 else if(name==='team_subteam_memory'){
  const input=z.object({subteam:z.string().min(1).max(200),topic:z.string().min(1).max(200).optional(),q:z.string().max(200).default('')}).strict().parse(args);
  const subteam=await (await import('./subteams.js')).findSubteam(a.teamId,input.subteam),member=await requireTeamExecution(subteam.id,subteam.executorAccountId),memory=await import('./memory.js');
  result=input.topic?await memory.readTeamMemoryTopic(member,input.topic,null):await memory.listTeamMemoryTopics(member,0,100,null,input.q);
 }
 else if(name==='team_read_assignment'){
  const {assignmentId,includeTrace}=z.object({assignmentId:z.string(),includeTrace:z.boolean().default(true)}).strict().parse(args),target=await getTeamAssignment(assignmentId);
  if(!target||target.teamId!==a.teamId||(target.rootId!==a.rootId&&target.subjectId!==a.subjectId))throw new TeamError('Assignment is not part of this conversation',403);
  const w=(await readTeamWork(a.teamId)).find(item=>item.assignmentId===assignmentId);
  const trace=includeTrace&&w?.conversationId?await readAssignmentTrace(a.teamId,target,w.conversationId):null;
  result={assignment:target,work:w,trace};
 }
 else if(name==='team_propose_changes'){
  const proposal=await createTeamProposal(a.id,args);
  result={proposalId:proposal.id,status:proposal.state,previews:proposal.previews,message:'Proposal sent for team approval. Stop your turn now; once a team member approves or rejects, changes will apply immediately (if approved) and you will automatically resume to continue the task.'};
 }else throw new TeamError('Unknown team tool',400);
 return {content:[{type:'text',text:JSON.stringify(result)}]};
 }catch(error){return {isError:true,content:[{type:'text',text:error instanceof TeamError||error instanceof z.ZodError?error.message:'Team tool refused'}]};}
}
