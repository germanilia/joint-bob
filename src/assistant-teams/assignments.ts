import { flags } from '../server/state.js';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { asNode } from '../account-context.js';
import { recheckTeamActor, requireTeamExecution, teamAdmitsCluster, type TeamMember } from './access.js';
import { scheduleTeamChange, getTeam, getTeamAssignment, listTeamAgents, teamRolesSync, TeamError, type AssignmentState, type TeamAssignment, type TeamMessage, type TeamRole, type TeamRoute } from './store.js';
import { TEAM_COMMANDS, formatTeamRequest, formatTeamStatus, teamHelp, teamRequestStateLabel, type TeamCommand } from './control-text.js';
import { TEAM_INSTRUCTIONS_MARK, teamExecutionEvidence, bindTeamMessageSubject, saveTeamSubject, updateTeamSubjectSummary, directTeamTargets, getTeamMessage, listPendingTeamEvents, onTeamInbox, type StoredTeamMessage, type TeamAttachment } from './conversations.js';
import { attachmentLabel, attachmentText } from './app-files.js';
import { authorizeEnrolledTeamTelegram, authorizeTeamTelegram } from './telegram.js';
import { acknowledgmentConfirmed, answerTeamButton, bindTeamOutputSubject, deliverTeamOutbox, deliveryDatabase, enqueueTeamOutput, listTeamOutbox, noticeSubject } from './delivery.js';
import { decideTeamMessage, listTeamDecisions } from './decisions.js';
import { runTeamTurn, teamAssignmentDestination, teamAgentReadiness, teamConversation } from './runtime.js';
import { TURN_RETRY_DELAYS_MS, teamTurnFailure, teamTurnNeedsSignIn, teamTurnStoppedForUpdate } from './turn-failure.js';
import { OPEN_CONVERSATION_DAYS, routeAppMessage, type OpenConversation } from './app-routing.js';
import { getPersonalAssistantById, getPersonalAssistantTurn, personalAssistantDatabase } from '../personal-assistants.js';
import { getClusterNode } from '../cluster.js';
import { requestRecoveryTarget, turnRecoveryOutcome } from '../update-recovery.js';
import { usageLimitReached } from '../provider-profiles/pool-execution.js';
import { runningPromptRequestId } from '../assistant-collaboration/bridge-tools.js';
import { formatPendingAutomationRequestsForChief, listPendingAutomationRequestsForRoot } from './automations.js';
import {
 cancelPendingProposalsForRoot,
 closeProposalsAwaitingPerson,
 decideTeamProposal,
 decodeProposalCallbackId,
 formatTraceForReview,
 hasPendingTeamProposalForAssignment,
 listTeamProposals,
 proposalDatabase,
 readAssignmentTrace,
 type TeamProposal,
} from './proposals.js';

/** `voice`: the person spoke the request in the app, so the answer is read back to them. */
/** `announce`: a report to the team; the coordinator's answer is also posted to the team's Telegram groups. */
/** `automation`: a member's scheduled automation; its answer is also posted to the team's default Telegram group. */
/** `announceChat`: the linked group a report's note goes to instead of the team chat group or every group. */
/** `fromTeam`: work handed down by the Chief of the team above: its answer goes back to that team's waiting assignment. */
interface FromTeam { teamId:string; teamName:string; subteamName:string; assignmentId:string; rootId:string }
interface Root { id:string; teamId:string; source:TeamMessage; browser:boolean; subjectId:string|null; voice?:boolean; announce?:boolean; automation?:boolean; announceChat?:string; fromTeam?:FromTeam }
export interface TeamWork { originalMaterial?:string; assignmentId:string; phase:'queued'|'dispatched'|'done'|'held'; message:string; result:string|null; conversationId:string|null; consumed:boolean; reason:string|null; error?:string; retries?:number; retryAt?:string; startedAt?:string; finishedAt?:string }
export interface TeamInquiry { id:string; teamId:string; source:TeamMessage; roles:TeamRole[]; route:TeamRoute; state:'pending'|'confirmed'|'dismissed'; approvedBy?:string }
export async function assignmentDatabase() {
 const db=await deliveryDatabase();
 await proposalDatabase();
 db.exec(`CREATE TABLE IF NOT EXISTS assistant_team_failures (id TEXT PRIMARY KEY,team_id TEXT NOT NULL,code TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_team_roots (id TEXT PRIMARY KEY,team_id TEXT NOT NULL,record TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_team_work (assignment_id TEXT PRIMARY KEY,phase TEXT NOT NULL,record TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_team_inquiries (id TEXT PRIMARY KEY,team_id TEXT NOT NULL,state TEXT NOT NULL,record TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_team_request_evidence (request_id TEXT NOT NULL,team_id TEXT NOT NULL,message_id TEXT NOT NULL,account_id TEXT NOT NULL,PRIMARY KEY(request_id,message_id));
 CREATE TABLE IF NOT EXISTS assistant_team_inbox_claims (event_id TEXT PRIMARY KEY,team_id TEXT NOT NULL,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_team_approvals (review_id TEXT PRIMARY KEY,assignment_id TEXT NOT NULL,state TEXT NOT NULL,record TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS assistant_team_approval_operation ON assistant_team_approvals(assignment_id,json_extract(record,'$.team.requestId'),json_extract(record,'$.team.operationKey'));`);
 return db;
}
function transaction<T>(db:DatabaseSync, fn:()=>T):T {db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}
const key=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function rootKey(message:TeamMessage) {const album=(message as StoredTeamMessage).albumId;return key(message.teamId,message.chatId,String(message.threadId),album?`album:${album}`:message.id);}
function saveAssignment(db:DatabaseSync,a:TeamAssignment){db.prepare('UPDATE assistant_team_assignments SET request_id=?,record=? WHERE id=?').run(a.requestId,JSON.stringify(a),a.id);scheduleTeamChange(a.teamId,[a.id]);}
function saveWork(db:DatabaseSync,w:TeamWork){db.prepare('INSERT INTO assistant_team_work VALUES(?,?,?) ON CONFLICT(assignment_id) DO UPDATE SET phase=excluded.phase,record=excluded.record').run(w.assignmentId,w.phase,JSON.stringify(w));const row=db.prepare('SELECT team_id FROM assistant_team_assignments WHERE id=?').get(w.assignmentId);if(row)scheduleTeamChange(String(row.team_id),[w.assignmentId]);}
function work(db:DatabaseSync,id:string):TeamWork|undefined {const row=db.prepare('SELECT phase,record FROM assistant_team_work WHERE assignment_id=?').get(id);return row?{...JSON.parse(row.record as string),phase:row.phase}:undefined;}
function root(db:DatabaseSync,id:string):Root {const row=db.prepare('SELECT record FROM assistant_team_roots WHERE id=?').get(id);if(!row)throw new TeamError('Unknown assignment root',404);return JSON.parse(row.record as string);}
function assignments(db:DatabaseSync,teamId:string):TeamAssignment[] {return db.prepare('SELECT record FROM assistant_team_assignments WHERE team_id=? ORDER BY rowid').all(teamId).map(r=>JSON.parse(r.record as string));}
/** Team turns and member assignments running on this machine now. The automatic updater waits for them. */
export async function runningTeamWorkCount():Promise<number> {
 await personalAssistantDatabase();const db=await assignmentDatabase(),local=(await getClusterNode()).id;
 const row=db.prepare(`SELECT (SELECT count(*) FROM assistant_team_assignments a JOIN assistant_teams t ON t.id=a.team_id WHERE t.host_node_id=? AND json_extract(a.record,'$.state')='running')
  +(SELECT count(*) FROM personal_assistant_turns p JOIN assistant_team_agents g ON g.assistant_id=p.assistant_id JOIN assistant_teams t ON t.id=g.team_id WHERE t.host_node_id=? AND p.status='running') n`).get(local,local) as {n:number};
 return row.n;
}
export async function readTeamWork(teamId:string):Promise<TeamWork[]> {const db=await assignmentDatabase();return assignments(db,teamId).flatMap(a=>{const w=work(db,a.id);return w?[w]:[];});}
/** Member-visible diagnostics include held/uncertain effects; reading does not retry them. */
export async function teamWorkStatus(member:TeamMember) {
 await recheckTeamActor(member);if(!await teamAdmitsCluster(member.teamId,member.clusterId))throw new TeamError('Wrong team',403);
 const db=await assignmentDatabase();
 return {
  failures:db.prepare('SELECT code,created_at createdAt FROM assistant_team_failures WHERE team_id=? ORDER BY rowid DESC LIMIT 100').all(member.teamId),
  assignments:assignments(db,member.teamId),work:await readTeamWork(member.teamId),deliveries:await listTeamOutbox(member.teamId),
  inquiries:db.prepare('SELECT state,record FROM assistant_team_inquiries WHERE team_id=?').all(member.teamId).map(row=>({...JSON.parse(row.record as string),state:row.state})),
  inbox:db.prepare('SELECT i.id,i.message_id messageId,i.state,i.error,c.state claimState FROM assistant_team_inbox i LEFT JOIN assistant_team_inbox_claims c ON c.event_id=i.id WHERE i.team_id=? ORDER BY i.rowid DESC LIMIT 1000').all(member.teamId),
  approvals:db.prepare('SELECT p.state,p.record FROM assistant_team_approvals p JOIN assistant_team_assignments a ON a.id=p.assignment_id WHERE a.team_id=?').all(member.teamId).map(row=>({...JSON.parse(row.record as string),state:row.state})),
  proposals:await listTeamProposals(member.teamId,100),
 };
}
const coordinatorOf=(db:DatabaseSync,teamId:string)=>teamRolesSync(db,teamId).coordinator??'team';
/** Group-facing notes are signed by the coordinator; the text names it, e.g. "lead: accepted". */
const say=(db:DatabaseSync,teamId:string,text:string)=>`${coordinatorOf(db,teamId)}: ${text}`;
function output(db:DatabaseSync,r:Root,id:string,kind:'ack'|'inquiry'|'clarify'|'result'|'proposal'|'signin',text:string,assignmentId:string|null=null,role:TeamRole=coordinatorOf(db,r.teamId)) {
 if(r.browser)return;
 enqueueTeamOutput(db,{id,teamId:r.teamId,rootId:r.id,kind,text,assignmentId,role,subjectId:r.subjectId,chatId:r.source.chatId,threadId:r.source.threadId,replyTo:r.source.telegramMessageId,requestedBy:r.source.accountId});
}
/** Called inside the proposal creation transaction to route approval to Telegram when the conversation lives there. */
export function enqueueProposalApprovalOutput(db:DatabaseSync,proposal:TeamProposal,text:string):void {
 const r=root(db,proposal.rootId);
 output(db,r,`${proposal.id}:proposal`,'proposal',text,proposal.assignmentId,proposal.proposedByRole);
 // Work handed down from another team: the person hears about it where they asked, and approves it in this team's conversation.
 if(r.fromTeam){
  const from=r.fromTeam;
  output(db,root(db,from.rootId),`${proposal.id}:subteam-approval`,'clarify',say(db,from.teamId,`${from.subteamName} needs your approval before it goes on: ${proposal.summary}. Approve or reject it in ${from.subteamName}'s conversation "From ${from.teamName}" in the app.`));
  wakeTeamWork(from.teamId);
 }
}
/**
 * Completes the waiting assignment of the team above with the sub-team's answer, once; its Chief then goes on with it.
 * Runs inside the caller's transaction. Returns the team to wake, or null when it was already answered or dropped.
 */
function settleSubteamWork(db:DatabaseSync,assignmentId:string,text:string):string|null {
 const row=db.prepare('SELECT record FROM assistant_team_assignments WHERE id=?').get(assignmentId) as {record:string}|undefined;
 if(!row)return null;
 const a=JSON.parse(row.record) as TeamAssignment,w=work(db,a.id);
 if(!w||w.phase!=='queued'||a.state!=='queued')return null;
 w.phase='done';w.result=text;w.reason=null;w.finishedAt=new Date().toISOString();a.state='completed';
 saveWork(db,w);saveAssignment(db,a);
 return a.teamId;
}
/** A sub-team's request that ended without an answer still answers the team above, so its Chief never waits forever. */
function settleSubteamRoot(db:DatabaseSync,r:Root,text:string):void {
 if(!r.fromTeam)return;
 const teamId=settleSubteamWork(db,r.fromTeam.assignmentId,`${r.fromTeam.subteamName}: ${text}`);
 if(teamId)wakeTeamWork(teamId);
}
async function canonical(member:TeamMember,message:TeamMessage):Promise<StoredTeamMessage> {
 await recheckTeamActor(member);if(member.teamId!==message.teamId)throw new TeamError('Wrong team',403);
 const stored=await getTeamMessage(member.teamId,message.id);
 if(!stored||stored.output||stored.accountId!==message.accountId||stored.accountId!==member.accountId)throw new TeamError('Stored human source required',403);
 await authorizeTeamTelegram(stored.teamId,stored.chatId,stored.telegramUserId);
 await requireTeamExecution(member.teamId,member.accountId);return stored;
}
function accept(db:DatabaseSync,r:Root,roles:TeamRole[],requestedBy:string):TeamAssignment[] {
 // A person's new request answers whatever proposal still waits for them: it is closed rather than left on screen.
 // An automation's run or report is filed under its owner's account but is not the person answering, so it closes nothing.
 const fresh=db.prepare('INSERT OR IGNORE INTO assistant_team_roots VALUES(?,?,?)').run(r.id,r.teamId,JSON.stringify(r)).changes;
 if(fresh&&!r.announce&&!r.automation&&!r.fromTeam)closeProposalsAwaitingPerson(db,r.teamId,requestedBy,r.id);
 if(!r.browser)db.prepare('INSERT OR IGNORE INTO assistant_team_request_evidence VALUES(?,?,?,?)').run(r.id,r.teamId,r.source.id,r.source.accountId);
 r=root(db,r.id);
 const result:TeamAssignment[]=[];
 for(const role of [...new Set(roles)]) {
  const id=key(r.id,role);const existing=assignments(db,r.teamId).find(a=>a.id===id);
  if(existing){result.push(existing);continue;}
  const a:TeamAssignment={id,teamId:r.teamId,rootId:r.id,parentId:null,subjectId:r.subjectId,role,requestedBy,sourceMessageId:r.source.id,destination:{kind:'group',sourceMessageId:r.source.id},state:r.subjectId?'queued':'accepted',requestId:randomUUID()};
  db.prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)').run(id,a.teamId,a.requestId,JSON.stringify(a));
  saveWork(db,{assignmentId:id,phase:'queued',message:r.source.text,result:null,conversationId:null,consumed:false,reason:null});result.push(a);
 }
 if(result.length)output(db,r,`${r.id}:ack`,'ack',say(db,r.teamId,`accepted; queued for ${result.map(a=>a.role).join(', ')}.`),result[0].id);
 return result;
}
export async function acceptTeamAssignment(member:TeamMember,message:TeamMessage,roles:TeamRole[],subjectId:string|null):Promise<TeamAssignment[]> {
 const source=await canonical(member,message),db=await assignmentDatabase();
 const known=teamRolesSync(db,member.teamId).roles;
 if(!roles.length||roles.some(r=>!known.includes(r)))throw new TeamError('Known target required',400);
 if(subjectId&&!db.prepare('SELECT 1 FROM assistant_team_subjects WHERE team_id=? AND id=? AND chat_id=? AND thread_id IS ?').get(member.teamId,subjectId,source.chatId,source.threadId))throw new TeamError('Unknown scoped subject',403);
 return transaction(db,()=>accept(db,{id:rootKey(source),teamId:source.teamId,source,browser:false,subjectId},roles,member.accountId));
}
export async function routeTeamAssignment(assignmentId:string,route:TeamRoute):Promise<void> {
 const db=await assignmentDatabase(),a=await getTeamAssignment(assignmentId);if(!a)throw new TeamError('Unknown assignment',404);
 await requireTeamExecution(a.teamId,a.requestedBy);const r=root(db,a.rootId);
 transaction(db,()=>{
  if(route.kind==='clarify'){
   for(const target of assignments(db,a.teamId).filter(t=>t.rootId===a.rootId&&!t.parentId&&['accepted','waiting_for_human'].includes(t.state))){target.state='waiting_for_human';saveAssignment(db,target);const w=work(db,target.id)!;w.reason='subject_clarification';saveWork(db,w);}
   output(db,r,`${r.id}:clarify`,'clarify',say(db,r.teamId,'which subject and what work should the team handle?'));return;
  }
  if(!r.subjectId){
   if(route.kind==='continue'){
    if(!db.prepare('SELECT 1 FROM assistant_team_subjects WHERE team_id=? AND id=? AND chat_id=? AND thread_id IS ?').get(a.teamId,route.subjectId,r.source.chatId,r.source.threadId))throw new TeamError('Unknown scoped subject',403);
    r.subjectId=route.subjectId;
   }else{
    r.subjectId=randomUUID();db.prepare('INSERT INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(r.subjectId,a.teamId,r.source.chatId,r.source.threadId,JSON.stringify({id:r.subjectId,teamId:a.teamId,title:r.source.text.slice(0,160),summary:''}));
   }
   db.prepare('UPDATE assistant_team_roots SET record=? WHERE id=?').run(JSON.stringify(r),r.id);
  }
  if(!r.browser)db.prepare('INSERT OR REPLACE INTO assistant_team_message_subjects VALUES(?,?,?)').run(a.teamId,r.source.id,r.subjectId);
  for(const target of assignments(db,a.teamId).filter(t=>t.rootId===a.rootId&&!t.parentId&&['accepted','waiting_for_human'].includes(t.state))){
   target.subjectId=r.subjectId;target.state='queued';saveAssignment(db,target);
   // Filed: while it waits its turn it must not be asked about again.
   const w=work(db,target.id)!;w.reason=null;saveWork(db,w);
  }
 });
 if(r.subjectId){
  if(!r.browser&&r.source.text.trim())await updateTeamSubjectSummary(a.teamId,r.subjectId,'human',r.source.text);
  await bindTeamOutputSubject(a.teamId,r.id,r.subjectId,a.id);
  for(const target of assignments(db,a.teamId).filter(t=>t.rootId===a.rootId&&!t.parentId&&t.state==='queued')){
   const w=work(db,target.id)!;
   const original=w.originalMaterial??w.message;
   const evidence=await teamExecutionEvidence(target,original);
   const fresh=work(db,target.id);
   if(fresh&&fresh.phase==='queued'){fresh.originalMaterial??=original;fresh.message=evidence;saveWork(db,fresh);}
  }
 }
}
export async function createTeamInquiry(member:TeamMember,message:TeamMessage,roles:TeamRole[],route:TeamRoute):Promise<TeamInquiry> {
 const source=await canonical(member,message),db=await assignmentDatabase(),id=key(rootKey(source),'inquiry');
 return transaction(db,()=>{
  const existing=db.prepare('SELECT record FROM assistant_team_inquiries WHERE id=?').get(id);if(existing)return JSON.parse(existing.record as string);
  if(route.kind==='new'){
   const subjectId=randomUUID();
   db.prepare('INSERT INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId,member.teamId,source.chatId,source.threadId,JSON.stringify({id:subjectId,teamId:member.teamId,title:source.text.slice(0,160),summary:''}));
   route={kind:'continue',subjectId};
  }
  if(route.kind==='continue'){
   if(!db.prepare('SELECT 1 FROM assistant_team_subjects WHERE team_id=? AND id=? AND chat_id=? AND thread_id IS ?').get(member.teamId,route.subjectId,source.chatId,source.threadId))throw new TeamError('Unknown scoped subject',403);
   db.prepare('INSERT OR REPLACE INTO assistant_team_message_subjects VALUES(?,?,?)').run(member.teamId,source.id,route.subjectId);
  }
  const inquiry:TeamInquiry={id,teamId:member.teamId,source,roles,route,state:'pending'};
  db.prepare('INSERT OR IGNORE INTO assistant_team_request_evidence VALUES(?,?,?,?)').run(rootKey(source),member.teamId,source.id,source.accountId);
  db.prepare('INSERT INTO assistant_team_inquiries VALUES(?,?,?,?)').run(id,member.teamId,'pending',JSON.stringify(inquiry));
  output(db,{id:rootKey(source),teamId:member.teamId,source,browser:false,subjectId:null},`${id}:question`,'inquiry',say(db,member.teamId,`shall I investigate this request? Reply to THIS question with “yes” or “no”.\n${source.text.slice(0,1500)}`));
  scheduleTeamChange(member.teamId);
  return inquiry;
 });
}
export interface OpenTeamRequest { id:string; subjectId:string|null; text:string; accountId:string; messageId:string }
function inquiryIsRecent(currentCreatedAt:string,priorCreatedAt:string,windowMs=30*60_000):boolean {
 const currentTs=Date.parse(currentCreatedAt),priorTs=Date.parse(priorCreatedAt);
 if(!Number.isFinite(priorTs)||!Number.isFinite(currentTs))return true;
 return currentTs>=priorTs ? currentTs-priorTs<=windowMs : true;
}
function openRequests(db:DatabaseSync,message:TeamMessage):OpenTeamRequest[] {
 const all=assignments(db,message.teamId),result:OpenTeamRequest[]=[];
 const scoped=(source:TeamMessage)=>source.chatId===message.chatId&&source.threadId===message.threadId;
 for(const row of db.prepare("SELECT record FROM assistant_team_inquiries WHERE team_id=? AND state='pending'").all(message.teamId)){
  const q=JSON.parse(row.record as string) as TeamInquiry;
  if(scoped(q.source)&&inquiryIsRecent(message.createdAt,q.source.createdAt))result.push({id:rootKey(q.source),subjectId:q.route.kind==='continue'?q.route.subjectId:null,text:q.source.text,accountId:q.source.accountId,messageId:q.source.id});
 }
 for(const row of db.prepare('SELECT record FROM assistant_team_roots WHERE team_id=?').all(message.teamId)){
  const r=JSON.parse(row.record as string) as Root;
  // Only actively accepted/queued/running work can absorb additional evidence; paused (waiting_for_human) or uncertain work must never swallow new messages.
  if(!r.browser&&r.subjectId&&scoped(r.source)&&all.some(a=>a.rootId===r.id&&['accepted','queued','running'].includes(a.state))&&!result.some(q=>q.id===r.id))result.push({id:r.id,subjectId:r.subjectId,text:r.source.text,accountId:r.source.accountId,messageId:r.source.id});
 }
 return result;
}
export async function openTeamRequests(message:TeamMessage):Promise<OpenTeamRequest[]>{return openRequests(await assignmentDatabase(),message);}
/** The semantic choice is a locator, not authority. Recheck and attach in one transaction. */
export async function attachTeamRequestEvidence(member:TeamMember,message:TeamMessage,requestId:string):Promise<boolean>{
 const source=await canonical(member,message),db=await assignmentDatabase();
 const candidate=openRequests(db,source).find(r=>r.id===requestId);if(!candidate)return false;
 await requireTeamExecution(member.teamId,candidate.accountId);
 return transaction(db,()=>{
  const request=openRequests(db,source).find(r=>r.id===requestId);if(!request)return false;
  db.prepare('INSERT OR IGNORE INTO assistant_team_request_evidence VALUES(?,?,?,?)').run(requestId,member.teamId,source.id,source.accountId);
  if(request.subjectId)db.prepare('INSERT OR REPLACE INTO assistant_team_message_subjects VALUES(?,?,?)').run(member.teamId,source.id,request.subjectId);
  scheduleTeamChange(member.teamId,[requestId]);return true;
 });
}
function mediaText(messages:StoredTeamMessage[]):string {
 return messages.map(m=>[m.text,...m.attachments.map(attachmentText)].filter(Boolean).join('\n')).join('\n');
}
export async function confirmTeamInquiry(member:TeamMember,inquiryId:string,decision:'confirm'|'dismiss'):Promise<void> {
 await recheckTeamActor(member);await requireTeamExecution(member.teamId,member.accountId);
 const db=await assignmentDatabase(),row=db.prepare('SELECT record FROM assistant_team_inquiries WHERE id=? AND team_id=?').get(inquiryId,member.teamId);
 if(!row)throw new TeamError('Unknown inquiry',404);const inquiry:TeamInquiry=JSON.parse(row.record as string);if(inquiry.state!=='pending')return;
 // Also recheck the original request's member; a removed actor cannot leave executable work behind.
 await requireTeamExecution(member.teamId,inquiry.source.accountId);
 let material:string|undefined;
 if(decision==='confirm'){
  const source=await getTeamMessage(member.teamId,inquiry.source.id);if(!source)throw new TeamError('Inquiry source unavailable',409);
  const components=source.albumId?db.prepare('SELECT record FROM assistant_team_messages WHERE team_id=? AND chat_id=? AND thread_id IS ?').all(member.teamId,source.chatId,source.threadId).map(r=>JSON.parse(r.record as string) as StoredTeamMessage).filter(m=>m.albumId===source.albumId&&!m.output):[source];
  const prepared:StoredTeamMessage[]=[];
  for(const component of components){await authorizeTeamTelegram(member.teamId,component.chatId,component.telegramUserId);prepared.push(await (await import('./telegram-media.js')).prepareTeamMessageMedia(component));}
  material=mediaText(prepared);
 }
 const accepted=transaction(db,()=>{
  if(!db.prepare("UPDATE assistant_team_inquiries SET state=? WHERE id=? AND state='pending'").run(decision==='confirm'?'confirmed':'dismissed',inquiry.id).changes)return [];
  inquiry.state=decision==='confirm'?'confirmed':'dismissed';inquiry.approvedBy=member.accountId;
  db.prepare('UPDATE assistant_team_inquiries SET record=? WHERE id=?').run(JSON.stringify(inquiry),inquiry.id);
  const result=decision==='confirm'?accept(db,{id:rootKey(inquiry.source),teamId:member.teamId,source:inquiry.source,browser:false,subjectId:null},inquiry.roles,inquiry.source.accountId):[];
  for(const a of result){const w=work(db,a.id)!;w.message=material!;saveWork(db,w);}
  return result;
 });
 scheduleTeamChange(member.teamId);
 for(const a of accepted)await routeTeamAssignment(a.id,inquiry.route);
}
/** Callback data is a locator, not authority: bind the enrolled human to the actual sent question or proposal. */
export async function consumeTeamCallback(teamId:string,input:unknown):Promise<void> {
 const callback=input as {id?:unknown;data?:unknown;from?:{id?:unknown;is_bot?:boolean;first_name?:unknown};message?:{message_id?:unknown;message_thread_id?:unknown;chat?:{id?:unknown;type?:string}}};
 const inquiryMatch=typeof callback?.data==='string'?/^t([cd]):([A-Za-z0-9_-]{43})$/.exec(callback.data):null;
 const proposalMatch=typeof callback?.data==='string'?/^p([ar]):([A-Za-z0-9_-]{22})$/.exec(callback.data):null;
 const message=callback?.message;
 if((!inquiryMatch&&!proposalMatch)||callback.from?.is_bot||!Number.isSafeInteger(callback.from?.id)||!Number.isSafeInteger(message?.message_id)||!Number.isSafeInteger(message?.chat?.id)||!['group','supergroup'].includes(message?.chat?.type??''))throw new TeamError('Invalid inquiry callback',400);
 const tap={callbackId:String(callback.id),chatId:String(message!.chat!.id),messageId:message!.message_id as number};
 const who=typeof callback.from!.first_name==='string'?callback.from!.first_name:'a team member';
 // A refused tap still gets an answer, so the person sees why nothing happened.
 const member=await (proposalMatch?authorizeEnrolledTeamTelegram:authorizeTeamTelegram)(teamId,tap.chatId,String(callback.from!.id)).catch(async(error:unknown)=>{
  if(error instanceof TeamError)await answerTeamButton(teamId,tap,`Not allowed: ${error.message}`);
  throw error;
 });
 if(proposalMatch){
  const proposalId=decodeProposalCallbackId(proposalMatch[2]);
  if(!proposalId)throw new TeamError('Invalid proposal callback',400);
  const sent=(await listTeamOutbox(teamId)).find(row=>row.id===`${proposalId}:proposal:0`&&row.kind==='proposal'&&row.state==='sent'&&row.receiptId===message!.message_id&&row.chatId===String(message!.chat!.id)&&row.threadId===(message!.message_thread_id??null));
  if(!sent)throw new TeamError('Callback does not match a delivered proposal',400);
  const proposal=await decideTeamProposal(member,proposalId,proposalMatch[1]==='a'?'approve':'reject');wakeTeamWork(teamId);
  const done=proposal.state==='applied'?'✅ Approved and applied':proposal.state==='rejected'?'❌ Rejected':proposal.state==='failed'?`⚠️ Approved, but applying it failed: ${proposal.error}`:`Already ${proposal.state}`;
  await answerTeamButton(teamId,tap,done,{text:sent.text,note:proposal.decidedBy===member.accountId?`${done} by ${who}`:done});
  return;
 }
 const inquiryId=Buffer.from(inquiryMatch![2],'base64url').toString('hex');
 const sent=(await listTeamOutbox(teamId)).find(row=>row.id===`${inquiryId}:question:0`&&row.kind==='inquiry'&&row.state==='sent'&&row.receiptId===message!.message_id&&row.chatId===String(message!.chat!.id)&&row.threadId===(message!.message_thread_id??null));
 if(!sent)throw new TeamError('Callback does not match a delivered inquiry',400);
 const decision=inquiryMatch![1]==='c'?'confirm':'dismiss';
 await confirmTeamInquiry(member,inquiryId,decision);wakeTeamWork(teamId);
 const done=decision==='confirm'?'✅ Confirmed':'❌ Dismissed';
 await answerTeamButton(teamId,tap,done,{text:sent.text,note:`${done} by ${who}`});
}
export async function consumeTeamConfirmation(input:StoredTeamMessage):Promise<boolean> {
 const message=await getTeamMessage(input.teamId,input.id);
 if(!message||message.output||!message.replyToMessageId||! /^(yes|confirm|approve|no|dismiss|reject)[.!]?$/i.test(message.text.trim()))return false;
 const member=await authorizeTeamTelegram(message.teamId,message.chatId,message.telegramUserId);
 if(message.accountId!==member.accountId)throw new TeamError('Human confirmation required',403);
 const sent=(await listTeamOutbox(message.teamId)).find(r=>(r.kind==='inquiry'||r.kind==='proposal')&&r.state==='sent'&&r.chatId===message.chatId&&r.threadId===message.threadId&&r.receiptId===message.replyToMessageId);
 if(!sent)return false;
 const positive=/^(yes|confirm|approve)/i.test(message.text.trim());
 if(sent.kind==='proposal'){await decideTeamProposal(member,sent.id.split(':')[0],positive?'approve':'reject');wakeTeamWork(message.teamId);return true;}
 if(!/^(yes|confirm|no|dismiss)[.!]?$/i.test(message.text.trim()))return false;
 await confirmTeamInquiry(member,sent.id.split(':')[0],positive?'confirm':'dismiss');return true;
}
/** The running request and real runtime receipt are both required, even for direct internal callers. */
export async function requireLiveTeamBob(parentId:string) {
 const a=await getTeamAssignment(parentId),db=await assignmentDatabase();
 if(!a||a.role!==teamRolesSync(db,a.teamId).coordinator)throw new TeamError('Only the live coordinator can delegate',403);
 const resolved=await teamAssignmentDestination(a),turn=await getPersonalAssistantTurn(resolved.profile.accountId,resolved.profile.id,a.requestId);
 if(!turn||turn.status!=='running'||runningPromptRequestId(resolved.team.projectId,resolved.destination.sessionId)!==a.requestId)throw new TeamError('Live coordinator turn required',403);
 return resolved;
}
export async function delegateTeamAssignment(parentId:string,role:TeamRole,message:string):Promise<TeamAssignment> {
 const {assignment:parent}=await requireLiveTeamBob(parentId),db=await assignmentDatabase(),id=key(parent.id,parent.requestId,role,message);
 const {roles,coordinator}=teamRolesSync(db,parent.teamId);
 if(!roles.includes(role)||role===coordinator||!message.trim()||message.length>18000)throw new TeamError('Known member and nonempty request required',400);
 const child=transaction(db,()=>{
  const all=assignments(db,parent.teamId),existing=all.find(a=>a.id===id);if(existing)return existing;
  if(all.filter(a=>a.rootId===parent.rootId&&a.parentId).length>=10){const w=work(db,parent.id)!;w.reason='delegation_limit';saveWork(db,w);return null;}
  const a:TeamAssignment={...parent,id,parentId:parent.id,role,destination:{kind:'bob',parentAssignmentId:parent.id},state:'queued',requestId:randomUUID()};
  db.prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)').run(id,a.teamId,a.requestId,JSON.stringify(a));
  saveWork(db,{assignmentId:id,phase:'queued',message:`INTERNAL ONLY — report to ${coordinator}, never publish to Telegram.\n${message}`,result:null,conversationId:null,consumed:false,reason:null});return a;
 });
 if(!child)throw new TeamError('Ten delegated turns reached; human continuation required',409);
 wakeTeamWork(parent.teamId);return child;
}
const firstLine=(text:string)=>{const line=text.trim().split('\n')[0];return line.length>120?`${line.slice(0,117)}…`:line;};
/** A request ID for the sub-team's request, the same each time for the same handed-down work. */
const uuidFrom=(value:string)=>{const h=key(value);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
/**
 * The coordinator hands work to a linked sub-team on this machine. It waits like a member's delegated work and counts
 * toward the same ten; the sub-team's Chief runs it with its own members, and its answer comes back here.
 */
export async function delegateToSubteam(parentId:string,name:string,message:string):Promise<TeamAssignment> {
 const {assignment:parent}=await requireLiveTeamBob(parentId),db=await assignmentDatabase();
 const {findSubteam,teamLabel}=await import('./subteams.js'),subteam=await findSubteam(parent.teamId,name),label=teamLabel(subteam);
 if(!message.trim()||message.length>18000)throw new TeamError('A nonempty request is required',400);
 const id=key(parent.id,parent.requestId,'subteam',subteam.id,message);
 const child=transaction(db,()=>{
  const all=assignments(db,parent.teamId),existing=all.find(a=>a.id===id);if(existing)return existing;
  if(all.filter(a=>a.rootId===parent.rootId&&a.parentId).length>=10){const w=work(db,parent.id)!;w.reason='delegation_limit';saveWork(db,w);return null;}
  const a:TeamAssignment={...parent,id,parentId:parent.id,role:`team:${label}`,destination:{kind:'bob',parentAssignmentId:parent.id},state:'queued',requestId:randomUUID(),subteamId:subteam.id};
  db.prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)').run(id,a.teamId,a.requestId,JSON.stringify(a));
  saveWork(db,{assignmentId:id,phase:'queued',message,result:null,conversationId:null,consumed:false,reason:'subteam_working'});
  output(db,root(db,parent.rootId),`${id}:handed`,'clarify',say(db,parent.teamId,`handed to ${label}: ${firstLine(message)}`),id);
  return a;
 });
 if(!child)throw new TeamError('Ten delegated turns reached; human continuation required',409);
 await deliverTeamOutbox(parent.teamId);
 await startSubteamWork(child);
 return child;
}
/** Told to the sub-team's coordinator about work handed down: where its answer goes, and how a question reaches the person. */
const handedDownAnswer=(from:FromTeam)=>`This request was handed to your team by the ${from.teamName} team's Chief, not typed by a person here. Do it with your team as usual. Your final answer goes back to that Chief, who replies to the person, and a copy is posted to your team's Telegram group. If you need the person to decide or clarify something first, end your answer with the question: it reaches them through the ${from.teamName} Chief, and their reply comes back to you in this same conversation.`;
/** Starts the handed-down work as a request in the sub-team, once. It cannot start (no members, unlinked): the team above hears why. */
async function startSubteamWork(a:TeamAssignment):Promise<void> {
 const db=await assignmentDatabase(),w=work(db,a.id);
 if(!w||w.phase!=='queued'||!a.subteamId)return;
 const requestId=uuidFrom(a.id);
 if(db.prepare('SELECT 1 FROM assistant_team_roots WHERE id=?').get(key(a.subteamId,'browser',requestId)))return;
 const {teamLabel}=await import('./subteams.js');
 try{
  const [above,subteam]=[await getTeam(a.teamId),await getTeam(a.subteamId)],from=teamLabel(above),label=teamLabel(subteam);
  const member=await requireTeamExecution(subteam.id,subteam.executorAccountId);
  // One conversation in the sub-team per conversation above, so a follow-up continues where it left off.
  const subjectId=`from-${key(a.teamId,a.subjectId??a.rootId,subteam.id).slice(0,32)}`;
  db.prepare('INSERT OR IGNORE INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId,subteam.id,'browser',null,JSON.stringify({id:subjectId,teamId:subteam.id,title:`From ${from}: ${firstLine(w.message)}`.slice(0,160),summary:''}));
  await startTeamRequest(member,null,`${from}'s Chief asks:\n${w.message}`,requestId,subjectId,false,false,false,null,{teamId:a.teamId,teamName:from,subteamName:label,assignmentId:a.id,rootId:a.rootId});
 }catch(error){
  const reason=error instanceof Error?error.message:String(error);
  const teamId=transaction(db,()=>settleSubteamWork(db,a.id,`The sub-team could not take this work: ${reason}`));
  if(teamId)wakeTeamWork(teamId);
 }
}
const executing=new Set<string>();
/** The conversations each member has a turn under way in, by `teamId:role`. */
const memberTurns=new Map<string,Set<string>>();
/** A member works on a few conversations at once; inside one conversation its turns keep their order. */
const MEMBER_TURN_LIMIT=3;
/** Capability listing may occur while a real dispatcher is opening Pi, just before promptStarted. */
export function teamDispatchActive(assignmentId:string):boolean {return executing.has(assignmentId);}
function reportRecord(db:DatabaseSync, rootId:string) {
 if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='report_ledger'").get()) return;
 return db.prepare("SELECT request,answer,direct FROM report_ledger WHERE root=?").get(rootId);
}
async function complete(a:TeamAssignment,text:string,conversationId:string) {
 const db=await assignmentDatabase();transaction(db,()=>{const current=assignments(db,a.teamId).find(t=>t.id===a.id)!;if(current.requestId!==a.requestId||current.state==='cancelled')return;const w=work(db,a.id)!;w.phase='done';w.result=text;w.conversationId=conversationId;w.finishedAt=new Date().toISOString();current.state='completed';saveWork(db,w);saveAssignment(db,current);});
}
/** The group learns that a member stopped; an unknown outcome is never replayed, so the way on is a new request (/retry). */
function reportStopped(db:DatabaseSync,a:TeamAssignment):void {
 const r=root(db,a.rootId);
 if(!a.parentId)settleSubteamRoot(db,r,`its ${a.role} stopped without a result; whatever it already did stays done.`);
 output(db,r,`${a.id}:stopped`,'clarify',say(db,a.teamId,`${a.role} stopped without a result${a.parentId?' (delegated work)':''}. Whatever it already did stays done. Send /retry ${r.id.slice(0,6)} to run the request again as a new one, or /cancel ${r.id.slice(0,6)} to drop it.`),a.id);
}
/** A busy provider's turn is run again by itself; any other turn without a result stays held for the person. */
async function holdFailedTurn(a:TeamAssignment,startedAt:string,thrown:string):Promise<void> {
 const failure=await teamTurnFailure(a,startedAt);
 const db=await assignmentDatabase(),current=work(db,a.id)!,latest=await getTeamAssignment(a.id);
 if(current.phase==='done'||latest?.state==='cancelled')return;
 current.phase='held';current.error=failure?.error??thrown;current.finishedAt=new Date().toISOString();
 const report=reportRecord(db,a.rootId);
 if(report&&!a.parentId&&/empty assistant answer/i.test(current.error)){
  await complete(a,String(report.answer),current.conversationId??"");
  await (await import('../server/automation-team-reports.js')).sendRunAnswer(String(report.request));
  return;
 }
 const attempt=current.retries??0,delay=failure?.retryable?TURN_RETRY_DELAYS_MS[attempt]:undefined;
 if(delay===undefined){
  a.state='uncertain';current.reason='dispatch_outcome_unknown';
  transaction(db,()=>{saveAssignment(db,a);saveWork(db,current);reportStopped(db,a);});
  await deliverTeamOutbox(a.teamId);return;
 }
 a.state='queued';current.reason='provider_busy';current.retries=attempt+1;current.retryAt=new Date(Date.now()+delay).toISOString();
 transaction(db,()=>{saveAssignment(db,a);saveWork(db,current);});
 scheduleRetry(a.id,current.retryAt);
}
const retryTimers=new Map<string,NodeJS.Timeout>();
function scheduleRetry(assignmentId:string,retryAt:string):void {
 if(retryTimers.has(assignmentId))return;
 retryTimers.set(assignmentId,setTimeout(()=>{
  retryTimers.delete(assignmentId);
  void requeueRetry(assignmentId).catch(error=>console.error('Team turn retry failed',error));
 },Math.max(0,Date.parse(retryAt)-Date.now())).unref());
}
async function requeueRetry(assignmentId:string):Promise<void> {
 const db=await assignmentDatabase(),a=await getTeamAssignment(assignmentId),w=work(db,assignmentId);
 if(!a||a.state!=='queued'||w?.reason!=='provider_busy')return;
 // A new request ID: the failed turn's receipt must not answer for the new one.
 a.requestId=randomUUID();w.phase='queued';w.reason=null;delete w.error;delete w.retryAt;
 transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});
 wakeTeamWork(a.teamId);
}
/** False when nothing was started, because the conversation is taken or the member is at its limit: only a turn that ran wakes the queue again. */
async function dispatch(a:TeamAssignment):Promise<boolean> {
 // Work handed to a sub-team is run by that team; here it only waits for the answer.
 if(a.subteamId||flags.updateStopping)return false;
 const member=`${a.teamId}:${a.role}`,turns=memberTurns.get(member)??new Set<string>(),conversation=a.subjectId??a.id;
 if(executing.has(a.id)||turns.has(conversation)||turns.size>=MEMBER_TURN_LIMIT)return false;
 executing.add(a.id);memberTurns.set(member,turns.add(conversation));
 try {
  const db=await assignmentDatabase(),w=work(db,a.id);if(!w||w.phase!=='queued'||!a.subjectId)return true;
  try {await requireTeamExecution(a.teamId,a.requestedBy);}catch{a.state='cancelled';w.phase='held';w.reason='membership_removed_before_dispatch';transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});return true;}
  const resolved=await teamAssignmentDestination(a),problems=await asNode(()=>teamAgentReadiness(resolved.profile,resolved.team.projectId));
  if(problems.length){w.reason=problems.join('\n');saveWork(db,w);throw new TeamError(w.reason,503);}
  if(!a.parentId){w.originalMaterial??=w.message;w.message=await teamExecutionEvidence(a,w.originalMaterial);}
  if(flags.updateStopping)return false;
  const startedAt=new Date().toISOString();
  a.state='running';w.phase='dispatched';w.reason=null;w.startedAt=startedAt;delete w.finishedAt;
  transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});
  try{const result=await runTeamTurn({assignment:a,message:w.message});await complete(a,result.text,result.conversationId);}
  catch(error){
   // Keep the dispatched assignment available for startup to reconcile with its checkpoint.
   if(flags.updateStopping)return false;
   // Cancelling while the turn waits in its conversation's queue makes the queue refuse it: an expected stop, not a fault.
   if((await getTeamAssignment(a.id))?.state==='cancelled')console.warn(`Team ${a.role} turn stopped: its request was cancelled`);
   // A used-up plan, a harness signed out on the host or an update stop is reported to the person by holdFailedTurn; it is not a fault.
   else if(usageLimitReached(error)||teamTurnNeedsSignIn(error)||teamTurnStoppedForUpdate(error))console.warn(`Team ${a.role} turn stopped: ${(error as Error).message}`);
   else console.error(`Team ${a.role} turn failed`,error);
   await holdFailedTurn(a,startedAt,error instanceof Error?error.message:String(error));
  }
 }catch(error){
  const db=await assignmentDatabase(),w=work(db,a.id);
  // Only pre-dispatch failures are known not to have run. Never reset uncertain runtime effects.
  if(w?.phase==='queued'&&!flags.updateStopping){
   transaction(db,()=>{a.state='failed';w.phase='held';w.reason='runtime_unavailable';saveAssignment(db,a);saveWork(db,w);
    output(db,root(db,a.rootId),`${a.id}:runtime-failed`,'clarify',say(db,a.teamId,'the selected host runtime is unavailable. No alternative host or model was used. Check team readiness before submitting a new request.'),a.id);
    if(!a.parentId)settleSubteamRoot(db,root(db,a.rootId),`could not start: its ${a.role} is not ready on this machine.`);
   });
   await deliverTeamOutbox(a.teamId);
  }
  throw error;
 }finally{executing.delete(a.id);turns.delete(conversation);}
 return true;
}
/**
 * Immediately queues a coordinator review whenever direct specialist work in this team finishes.
 * The coordinator reviews the answer + execution trace, can prompt the specialist back via team_delegate
 * or propose permanent assistant/team upgrades via team_propose_changes, and publishes the final vetted result.
 */
async function ensureCoordinatorReview(teamId:string,rootId:string):Promise<void> {
 const db=await assignmentDatabase();
 const {roles,coordinator}=teamRolesSync(db,teamId);
 if(!coordinator||!roles.includes(coordinator))return;
 const all=assignments(db,teamId).filter(a=>a.rootId===rootId);
 const directSpecialists=all.filter(a=>!a.parentId&&a.role!==coordinator);
 if(!directSpecialists.length)return;
 // Already has a coordinator root assignment on this root.
 if(all.some(a=>!a.parentId&&a.role===coordinator))return;
 // Wait until every direct specialist on this root finishes cleanly before waking the coordinator once.
 if(!directSpecialists.every(a=>a.state==='completed'&&work(db,a.id)?.phase==='done'))return;
 const r=root(db,rootId);
 const parts:string[]=[];
 for(const spec of directSpecialists){
  const sw=work(db,spec.id)!;
  const trace=formatTraceForReview(await readAssignmentTrace(teamId,spec,sw.conversationId));
  parts.push(`${spec.role} (${spec.id}):${trace?` ${trace}\n`:' '}${sw.result??'(No text result)'}`);
 }
 const pendingAutomations = formatPendingAutomationRequestsForChief(await listPendingAutomationRequestsForRoot(teamId, rootId));
 const reviewId=key(rootId,'coordinator-review',coordinator);
 const reviewHead='Review the completed direct specialist work immediately before answering the user.';
 const reviewInstructions='Review instructions: check both the answer and how it was done (trace, errors, tools/secrets used). If the specialist proposed an automation or scheduled task below, decide it immediately with team_decide_automation. If the work is incomplete, unverified, or not good enough, call team_delegate to prompt the specialist back with specific feedback. If the review reveals a durable team rule, routing convention, or workflow lesson, update collective team memory (scope "team") with team_memory_write. If the assistant (or team) needs permanent changes (secrets from team_node_catalog, tools/MCP/skills, instructions, model/harness, or splitting/adding/updating/removing a role), call team_propose_changes (bundling related changes). Otherwise publish the final vetted answer clearly, attributing the specialist.';
 // The stored message is capped at 19,500 characters; a long request must not push the work under review,
 // or these instructions, out of it.
 const reviewExtras = [...parts, ...(pendingAutomations ? [pendingAutomations] : [])];
 const requestBudget=Math.max(500,19500-[reviewHead,...reviewExtras,reviewInstructions].join('\n').length-80);
 const requestText=r.source.text.length>requestBudget?`${r.source.text.slice(0,requestBudget)}… (shortened here; the full request is in the team thread)`:r.source.text;
 const reviewMessage=[reviewHead,`Original request: ${requestText}`,...reviewExtras,reviewInstructions].join('\n');
 transaction(db,()=>{
  const latest=assignments(db,teamId).filter(a=>a.rootId===rootId);
  if(latest.some(a=>a.id===reviewId||(!a.parentId&&a.role===coordinator)))return;
  const first=directSpecialists[0];
  const reviewAssignment:TeamAssignment={
   id:reviewId,teamId,rootId,parentId:null,subjectId:first.subjectId,role:coordinator,
   requestedBy:first.requestedBy,sourceMessageId:first.sourceMessageId,destination:first.destination,
   state:first.subjectId?'queued':'accepted',requestId:randomUUID(),
  };
  db.prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)').run(reviewId,teamId,reviewAssignment.requestId,JSON.stringify(reviewAssignment));
  saveWork(db,{assignmentId:reviewId,phase:'queued',message:reviewMessage.slice(0,19500),result:null,conversationId:null,consumed:false,reason:null});
  for(const spec of directSpecialists){const sw=work(db,spec.id);if(sw){sw.consumed=true;saveWork(db,sw);}}
 });
}
/** Resumes the paused coordinator assignment right after a team member approves or rejects a proposal. */
export async function resumeAssignmentAfterProposal(proposal:TeamProposal):Promise<void> {
 const db=await assignmentDatabase(),a=await getTeamAssignment(proposal.assignmentId);
 if(!a||a.state==='cancelled')return;
 const w=work(db,a.id);if(!w)return;
 const r=root(db,a.rootId);
 const statusLine=proposal.state==='applied'
  ? `${proposal.proposedByRole}: approved and applied (${proposal.summary}). Continuing the task…`
  : proposal.state==='failed'
   ? `${proposal.proposedByRole}: could not apply approved changes (${proposal.error??'unknown error'}).`
   : `${proposal.proposedByRole}: proposal rejected (${proposal.summary}).`;
 const continuation=proposal.state==='applied'
  ? `Your change proposal "${proposal.summary}" was APPROVED and applied live immediately:\n- ${(proposal.appliedSummary??[]).join('\n- ')}\nContinue the original request now using the updated assistant/team configuration (re-delegate or act directly as needed).\nOriginal request: ${r.source.text}`
  : proposal.state==='failed'
   ? `Your change proposal "${proposal.summary}" was approved, but applying it failed: ${proposal.error??'unknown error'}. Explain the problem or continue without those changes.\nOriginal request: ${r.source.text}`
   : `Your change proposal "${proposal.summary}" was REJECTED by a team member. Continue the original request without those changes, or explain clearly what remains blocked.\nOriginal request: ${r.source.text}`;
 transaction(db,()=>{
  output(db,r,`${proposal.id}:decision`,'clarify',statusLine,a.id,proposal.proposedByRole);
  if(hasPendingTeamProposalForAssignment(db,a.id))return;
  delete w.originalMaterial;
  a.requestId=randomUUID();a.state='queued';
  w.phase='queued';w.result=null;w.reason=null;w.message=continuation.slice(0,19500);
  saveAssignment(db,a);saveWork(db,w);
 });
 await deliverTeamOutbox(proposal.teamId);
 wakeTeamWork(proposal.teamId);
}
async function advanceParent(a:TeamAssignment):Promise<void> {
 const db=await assignmentDatabase(),w=work(db,a.id)!;
 if(w.phase!=='done')return;
 if(hasPendingTeamProposalForAssignment(db,a.id)){
  if(a.state!=='waiting_for_human'||w.reason!=='awaiting_proposal_approval'){
   a.state='waiting_for_human';w.reason='awaiting_proposal_approval';
   transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});
  }
  return;
 }
 const children=assignments(db,a.teamId).filter(c=>c.parentId===a.id),unread=children.filter(c=>!work(db,c.id)?.consumed);
 if(w.reason!=='delegation_limit') {
  if(!unread.length)return;
  if(unread.some(c=>work(db,c.id)?.phase!=='done')) {
   const held=unread.some(c=>work(db,c.id)?.phase==='held');a.state=held?'waiting_for_human':'queued';w.reason=held?'child_outcome_requires_reconciliation':'waiting_for_children';
   transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});return;
  }
 }
 const childBlocks:string[]=[];
 if(w.reason!=='delegation_limit'){
  for(const c of unread){
   const cw=work(db,c.id)!;
   const trace=formatTraceForReview(await readAssignmentTrace(a.teamId,c,cw.conversationId));
   childBlocks.push(`${c.role} (${c.id}):${trace?` ${trace}\n`:' '}${cw.result}`);
  }
 }
 const fittedBlocks=fitChildResults(childBlocks);
 const pendingAutomations = formatPendingAutomationRequestsForChief(await listPendingAutomationRequestsForRoot(a.teamId, a.rootId));
 transaction(db,()=>{
  if(w.reason==='delegation_limit'){a.state='waiting_for_human';w.phase='held';output(db,root(db,a.rootId),`${a.rootId}:limit`,'clarify',say(db,a.teamId,'ten delegated turns reached. Please give a new explicit request to continue.'));}
  else {
   delete w.originalMaterial;
   w.message=`Continue the original request using these stored INTERNAL ONLY child results. Review both the results and execution traces immediately: if a specialist proposed an automation or scheduled task below, decide it with team_decide_automation; if an assistant's work is not good enough, prompt it back via team_delegate with specific feedback; if this review surfaces a durable team rule or workflow lesson, update collective team memory (scope "team") with team_memory_write; if permanent changes (secrets, tools, skills, instructions, model/harness, or splitting/adding/updating/removing roster members) are needed, call team_propose_changes. Do not repeat completed delegations unnecessarily.\nOriginal request: ${root(db,a.rootId).source.text}\n${fittedBlocks.join('\n')}${pendingAutomations ? `\n${pendingAutomations}` : ''}`;
   a.requestId=randomUUID();a.state='queued';w.phase='queued';w.result=null;w.reason=null;for(const c of unread){const child=work(db,c.id)!;child.consumed=true;saveWork(db,child);}
  }
  saveAssignment(db,a);saveWork(db,w);
 });
}
export async function publishTeamResult(assignmentId:string):Promise<void> {
 const db=await assignmentDatabase(),a=await getTeamAssignment(assignmentId);if(!a||a.destination.kind!=='group')return;
 const w=work(db,a.id);if(!w||w.phase!=='done'||a.state!=='completed')return;
 if(hasPendingTeamProposalForAssignment(db,a.id))return;
 const {roles,coordinator}=teamRolesSync(db,a.teamId);
 // Direct specialist work is reviewed immediately by the team coordinator before group publication.
 if(coordinator&&roles.includes(coordinator)&&a.role!==coordinator)return;
 if(assignments(db,a.teamId).some(c=>c.parentId===a.id&&(!work(db,c.id)?.consumed||work(db,c.id)?.phase!=='done')))return;
 try{await requireTeamExecution(a.teamId,a.requestedBy);}catch{w.reason='membership_removed_before_publication';saveWork(db,w);return;}
 const r=root(db,a.rootId);
 if(r.browser){
  const report=reportRecord(db,a.rootId);
  if(report) {
   if(report.direct)return;
   db.prepare("UPDATE report_ledger SET step='assistant answered' WHERE root=? AND step='handed to assistant'").run(a.rootId);
   if(!w.result?.trim())return (await import('../server/automation-team-reports.js')).sendRunAnswer(String(report.request));
  }
  if(r.fromTeam)transaction(db,()=>settleSubteamRoot(db,r,w.result||'(No text result)'));
  if(r.announce||r.automation||r.fromTeam)await announceTeamResult(db,r,a,w.result||'(No text result)');
  return;
 }
 if(!await acknowledgmentConfirmed(a.teamId,a.rootId))return;
 transaction(db,()=>output(db,r,`${a.id}:result`,'result',`${a.role}: ${w.result||'(No text result)'}`,a.id,a.role));
 await deliverTeamOutbox(a.teamId);
}
/**
 * A report's or an automation's answer, posted to the team's default Telegram group; it stays in the team's chat in the
 * app as well. Without a default group a report goes to every linked group, and an automation's answer stays in the app.
 */
async function announceTeamResult(db:DatabaseSync,r:Root,a:TeamAssignment,result:string):Promise<void> {
 const {telegramDatabase,teamDefaultChat}=await import('./telegram-store.js');
 const chosen=await teamDefaultChat(a.teamId);
 // A group chosen for this report wins while it is still linked.
 const pinned=r.announceChat&&(await telegramDatabase()).prepare('SELECT 1 FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?').get(a.teamId,r.announceChat)?r.announceChat:null;
 if(r.announceChat&&!pinned&&reportRecord(db,r.id))return;
 const groups=pinned?[{chatId:pinned}]:chosen?[{chatId:chosen}]:r.announce||r.fromTeam?(await telegramDatabase()).prepare('SELECT chat_id chatId FROM assistant_team_telegram_groups WHERE team_id=?').all(a.teamId) as {chatId:string}[]:[];
 if(!groups.length)return;
 const title=(r.automation||r.fromTeam)&&r.subjectId?(db.prepare('SELECT record FROM assistant_team_subjects WHERE team_id=? AND id=?').get(a.teamId,r.subjectId) as {record:string}|undefined):undefined;
 const heading=title?`${(JSON.parse(title.record) as {title:string}).title}\n\n`:'';
 transaction(db,()=>{
  for(const {chatId} of groups){const id=`${a.id}:notice:${chatId}`,text=`${heading}${a.role}: ${result}`;enqueueTeamOutput(db,{id,teamId:a.teamId,rootId:r.id,kind:'notice',text,assignmentId:a.id,role:a.role,subjectId:noticeSubject(db,a.teamId,id,chatId,text),chatId,threadId:null,replyTo:0,requestedBy:r.source.accountId});}
 });
 await deliverTeamOutbox(a.teamId);
}
/** Reconcile confirmed runtime receipts, never redispatch an unknown external effect. */
export async function recoverTeamWork(teamId:string):Promise<void> {
 try{await recoverTeamWorkOnce(teamId);}
 catch(error){
  const db=await assignmentDatabase();
  db.prepare('INSERT INTO assistant_team_failures VALUES(?,?,?,?)').run(randomUUID(),teamId,'recovery_failed',new Date().toISOString());
  scheduleTeamChange(teamId);throw error;
 }
}
async function recoverTeamWorkOnce(teamId:string):Promise<void> {
 if(flags.updateStopping)return;
 const db=await assignmentDatabase();
 await processInbox(teamId);
 await deliverTeamOutbox(teamId);
 for(let a of assignments(db,teamId)) {
  if(flags.updateStopping)return;
  if(executing.has(a.id))continue;const w=work(db,a.id);if(!w)continue;
  if(a.subteamId){if(w.phase==='queued'&&a.state==='queued')await startSubteamWork(a);continue;}
  // Also how a waiting retry survives a restart.
  if(w.phase==='held'&&w.reason==='provider_busy'){scheduleRetry(a.id,w.retryAt!);continue;}
  if(a.state==='accepted'&&w.reason==='routing'){void routeAppRequest(teamId,a.rootId);continue;}
  if(w.phase==='queued') {
   try{await requireTeamExecution(teamId,a.requestedBy);}catch{a.state='cancelled';w.phase='held';w.reason='membership_removed_before_dispatch';transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);});continue;}
  }
  if(w.phase==='dispatched'||(w.phase==='held'&&w.reason==='dispatch_outcome_unknown')) {
   const agent=(await listTeamAgents(teamId)).find(t=>t.role===a.role),owner=agent&&await getPersonalAssistantById(agent.assistantId);
   let receipt=owner&&await getPersonalAssistantTurn(owner.accountId,owner.id,a.requestId);
   if(owner&&receipt?.status==='running'&&w.phase==='dispatched'){
    if(await teamTurnRecovering(await getTeam(teamId),a.requestId))continue;
    // Recovery may have committed the receipt while we checked the checkpoint.
    receipt=await getPersonalAssistantTurn(owner.accountId,owner.id,a.requestId);
   }
   if(flags.updateStopping)return;
   if(receipt?.status==='completed')await complete(a,receipt.response??'',receipt.topicId.slice(receipt.topicId.indexOf(':')+1));
   else{a.state='uncertain';w.phase='held';w.reason='dispatch_outcome_unknown';transaction(db,()=>{saveAssignment(db,a);saveWork(db,w);reportStopped(db,a);});await deliverTeamOutbox(teamId);continue;}
  }
  a=(await getTeamAssignment(a.id))!;
  const coordinator=teamRolesSync(db,teamId).coordinator;
  if(a.role===coordinator)await advanceParent(a);
  else if(!a.parentId&&a.state==='completed'&&work(db,a.id)?.phase==='done'){
   await ensureCoordinatorReview(teamId,a.rootId);
   // Dispatch any newly queued coordinator review assignment on the same wake pass.
   const review=assignments(db,teamId).find(item=>item.rootId===a.rootId&&!item.parentId&&item.role===coordinator&&item.state==='queued'&&item.subjectId&&work(db,item.id)?.phase==='queued');
   if(review&&!executing.has(review.id)){
    void dispatch(review).catch(()=>true).then(ran=>{if(ran)wakeTeamWork(teamId);});
   }
  }
  a=(await getTeamAssignment(a.id))!;
  if(a.state==='queued'&&a.subjectId&&work(db,a.id)?.phase==='queued'&&!waitingBehindProviderRetry(db,a)) {
   // Do not wait here: Bob may be running while his child is queued. Completion wakes the durable ledger.
   // What waits for this one starts once it ends, however it ends.
   void dispatch(a).catch(()=>true).then(ran=>{if(ran)wakeTeamWork(teamId);});
  }else await publishTeamResult(a.id);
 }
}
// Preserve insertion order within a conversation and role without loading earlier prompts and results into JS.
function waitingBehindProviderRetry(db:DatabaseSync,a:TeamAssignment):boolean {
 return Boolean(db.prepare(`SELECT 1 FROM assistant_team_assignments earlier
  JOIN assistant_team_work w ON w.assignment_id=earlier.id
  WHERE earlier.team_id=? AND earlier.rowid<(SELECT rowid FROM assistant_team_assignments WHERE id=?)
    AND json_extract(earlier.record,'$.subjectId')=? AND json_extract(earlier.record,'$.role')=?
    AND json_extract(w.record,'$.reason')='provider_busy' LIMIT 1`).get(a.teamId,a.id,a.subjectId,a.role));
}
async function teamTurnRecovering(team: Awaited<ReturnType<typeof getTeam>>, requestId: string): Promise<boolean> {
 const target=await requestRecoveryTarget(team.projectId,requestId);
 if(!target)return Boolean(await (await import('../server/conversation-prompt.js')).wakePersistedRequestQueue(team.projectId,requestId));
 const outcome=await turnRecoveryOutcome(team.projectId,target.conversationId,requestId);
 return outcome?.status==='pending'||outcome?.status==='active';
}
const outageNoticeAt=new Map<string,number>();
/** Unaddressed messages are read only through the decision model, so while it is down the group hears about it once an hour instead of silence. */
function noteDecisionUnavailable(db:DatabaseSync,message:TeamMessage):void {
 if(Date.now()-(outageNoticeAt.get(message.teamId)??0)<3_600_000)return;
 outageNoticeAt.set(message.teamId,Date.now());
 const roles=teamRolesSync(db,message.teamId).roles,r:Root={id:rootKey(message),teamId:message.teamId,source:message,browser:false,subjectId:null};
 output(db,r,`${r.id}:decision-down`,'clarify',say(db,message.teamId,`I cannot read the group right now because the decision model is unavailable, so messages not addressed to a role are not being picked up.${roles.length?` Calls such as /${roles[0]} … still work.`:''}`));
}
async function processInbox(teamId:string) {
 const db=await assignmentDatabase();
 for(const event of await listPendingTeamEvents(teamId,1000)) {
  const claim=db.prepare('SELECT state FROM assistant_team_inbox_claims WHERE event_id=?').get(event.id);
  if(claim&&claim.state!=='claimed'){db.prepare("UPDATE assistant_team_inbox SET state='decided' WHERE id=?").run(event.id);continue;}
  let message=await getTeamMessage(teamId,event.messageId);if(!message)continue;
  if(message.albumId&&(albumReadyAt.get(rootKey(message))??0)>Date.now())continue;
  let components=[message];
  if(message.albumId){
   components=db.prepare('SELECT record FROM assistant_team_messages WHERE team_id=? AND chat_id=? AND thread_id IS ?').all(teamId,message.chatId,message.threadId).map(r=>JSON.parse(r.record as string) as StoredTeamMessage).filter(m=>m.albumId===message!.albumId&&!m.output);
   message=components.find(m=>m.text.trim())??message;
  }
  const albumClaim=message.albumId?`album:${rootKey(message)}`:null;
  if(!claim&&albumClaim&&db.prepare('SELECT 1 FROM assistant_team_inbox_claims WHERE event_id=?').get(albumClaim)){db.prepare("UPDATE assistant_team_inbox SET state='decided' WHERE id=?").run(event.id);continue;}
  // An interrupted decision is held. Album claim and event claim commit together.
  transaction(db,()=>{db.prepare("INSERT OR IGNORE INTO assistant_team_inbox_claims VALUES(?,?,'claimed')").run(event.id,teamId);if(albumClaim)db.prepare("INSERT OR IGNORE INTO assistant_team_inbox_claims VALUES(?,?,'claimed')").run(albumClaim,teamId);});
  try {
   const member=await authorizeTeamTelegram(teamId,message.chatId,message.telegramUserId);
   if(await consumeTeamConfirmation(message))continue;
   // A team set to answer only what is addressed to it leaves the rest of the group's conversation alone.
   if((await getTeam(teamId)).settings.telegramListening==='addressed'&&!/^\s*[/@]/.test(message.text)&&!(await directTeamTargets(message)).length)continue;
   if(/^(yes|no|confirm|dismiss|approve|reject)[.!]?$/i.test(message.text.trim())){
    const r:Root={id:rootKey(message),teamId,source:message,browser:false,subjectId:null};
    output(db,r,`${r.id}:clarify`,'clarify',say(db,teamId,'please reply to the exact question or approval card, or use its buttons.'));continue;
   }
   const targets=await directTeamTargets(message);
   const trimmedCall=message.text.trim();
   const emptyCall=trimmedCall.length>0&&trimmedCall.split(/\s+/).every((token)=>/^[/@]\w+(?:@\w+)?$/.test(token));
   const { teamTelegramConnection }=await import('./telegram-store.js');
   const bot=(await teamTelegramConnection(teamId))?.bot_username.toLowerCase();
   const command=teamCommandOf(message.text,bot);
   if(command){await runTeamCommand(db,member,message,command);continue;}
   const leading=message.text.match(/^\s*(?:[/@]\S+(?:\s+|$))+/)?.[0].trim().split(/\s+/)??[];
   const unknownCall=(/^\s*[/@]/.test(message.text)&&!targets.length)||leading.some(token=>{const [alias,suffix]=token.slice(1).toLowerCase().split('@');return ![...teamRolesSync(db,teamId).roles,bot].includes(alias)||(suffix!==undefined&&suffix!==bot);});
   if(emptyCall||unknownCall){const r:Root={id:rootKey(message),teamId,source:message,browser:false,subjectId:null};output(db,r,`${r.id}:clarify`,'clarify',say(db,teamId,`name a team role (${teamRolesSync(db,teamId).roles.map(role=>'/'+role).join(', ')}) and describe the work to do.`));continue;}
   // Album components share this key. A late component is context only, not another dispatch.
   if(!claim&&db.prepare('SELECT 1 FROM assistant_team_roots WHERE id=?').get(rootKey(message)))continue;
   let accepted=targets.length&&!(await openTeamRequests(message)).length?await acceptTeamAssignment(member,message,targets,null):[];
   const { prepareTeamMessageMedia }=await import('./telegram-media.js');
   const media:StoredTeamMessage[]=[];
   for(const component of components){await authorizeTeamTelegram(teamId,component.chatId,component.telegramUserId);media.push(await prepareTeamMessageMedia(component));}
   const enriched=`${mediaText(media)}${TEAM_INSTRUCTIONS_MARK}${TELEGRAM_ANSWER}`;
   for(const a of accepted){const w=work(db,a.id)!;w.message=enriched;saveWork(db,w);}
   await deliverTeamOutbox(teamId); // Durable accept -> single acknowledgment -> classifier.
   const previous=claim?(await listTeamDecisions(teamId,1000)).find(d=>d.messageId===message!.id):undefined;
   const decision=previous?previous.result:await decideTeamMessage(await getTeam(teamId),message);
   if(!decision){
    // A call that names its member needs no decision to start: it runs as a new request. Only unaddressed messages wait on the model.
    if(targets.length){
     if(!accepted.length){accepted=await acceptTeamAssignment(member,message,targets,null);await deliverTeamOutbox(teamId);}
     for(const a of accepted){const w=work(db,a.id)!;w.message=enriched;saveWork(db,w);await routeTeamAssignment(a.id,{kind:'new'});}
     continue;
    }
    noteDecisionUnavailable(db,message);await deliverTeamOutbox(teamId);continue;
   }
   if(decision.learn)await (await import('./memory.js')).learnTeamMessage(teamId,message.id);
   if(decision.requestId && await attachTeamRequestEvidence(member,message,decision.requestId))continue;
   if(decision.attention==='ask'){await createTeamInquiry(member,message,decision.targets,decision.route);continue;}
   if(decision.attention==='silent'){
    if(decision.route.kind!=='clarify'){
     const subjectId=decision.route.kind==='continue'?decision.route.subjectId:randomUUID();
     if(decision.route.kind==='new')await saveTeamSubject({id:subjectId,teamId,title:message.text.slice(0,160),summary:''},message.chatId,message.threadId);
     await bindTeamMessageSubject(teamId,message.id,subjectId);
    }
    continue;
   }
   if(!accepted.length)accepted=await acceptTeamAssignment(member,message,decision.targets,null);
   for(const a of accepted){const w=work(db,a.id)!;w.message=enriched;saveWork(db,w);await routeTeamAssignment(a.id,decision.route);}
  }catch(error){
   console.warn('Team inbox processing refused:',error instanceof Error?error.message:error);
   transaction(db,()=>{
   db.prepare("UPDATE assistant_team_inbox_claims SET state='held' WHERE event_id=?").run(event.id);
   db.prepare("UPDATE assistant_team_inbox SET error='team_processing_refused' WHERE id=?").run(event.id);
   for(const a of assignments(db,teamId).filter(a=>a.rootId===rootKey(message!)&&a.state==='accepted')){a.state='waiting_for_human';const w=work(db,a.id)!;w.reason='routing_or_access_refused';saveAssignment(db,a);saveWork(db,w);}
  });}
  finally{transaction(db,()=>{db.prepare("UPDATE assistant_team_inbox SET state='decided' WHERE id=?").run(event.id);db.prepare("UPDATE assistant_team_inbox_claims SET state='decided' WHERE event_id=? AND state='claimed'").run(event.id);});}
 }
}
const wakes=new Map<string,Promise<void>>();const dirty=new Set<string>();let started=false;
const albumReadyAt=new Map<string,number>();
const albumTimers=new Map<string,NodeJS.Timeout>();
export function wakeTeamWork(teamId:string):void {
 if(!started)return;dirty.add(teamId);if(wakes.has(teamId))return;
 const pending=(async()=>{while(dirty.delete(teamId))await recoverTeamWork(teamId);})();wakes.set(teamId,pending);
 void pending.catch(()=>{}).finally(()=>{wakes.delete(teamId);if(dirty.has(teamId))wakeTeamWork(teamId);});
}
/**
 * A member's browser waits for a person to sign in. When the request came from Telegram, the group is told, as a reply to
 * it, with a link that opens the sign-in in the app: the password goes to the browser there, never through Telegram.
 */
export async function noticeTeamSignIn(session:{projectId:string;conversationId:string},request:{id:string;expectedOrigin:string}):Promise<void> {
 const context=await teamConversation(session.projectId,session.conversationId);if(!context)return;
 const db=await assignmentDatabase();
 const a=assignments(db,context.teamId).filter(t=>t.subjectId===context.subjectId&&t.role===context.role&&t.state==='running').at(-1);
 if(!a)return;
 const appUrl=await (await import('../server/control-center-telegram.js')).appAddress();
 const link=appUrl?new URL('/',appUrl):null;
 link?.searchParams.set('projectId',session.projectId);link?.searchParams.set('sessionId',session.conversationId);
 const where=new URL(request.expectedOrigin).host;
 output(db,root(db,a.rootId),`${a.id}:signin:${request.id}`,'signin',`${a.role} needs you to sign in to ${where}. ${link?`[Open the sign-in](${link})`:'Open its conversation in Joint Bob to sign in.'}`,a.id,a.role);
 void deliverTeamOutbox(context.teamId).catch(error=>console.warn('The sign-in notice was not posted:',error instanceof Error?error.message:error));
}
/** Real startup plus inbox/receipt events; no periodic polling or retry of unknown work. */
export async function startTeamWork():Promise<void> {
 if(started)return;
 await (await import('./memory.js')).replayTeamMemory();
 (await import('./memory-storage.js')).startTeamStorageScheduler();
 started=true;
 onTeamInbox(event=>{void getTeamMessage(event.teamId,event.messageId).then(message=>{
  if(!message?.albumId){wakeTeamWork(event.teamId);return;}
  const id=rootKey(message);clearTimeout(albumTimers.get(id));albumReadyAt.set(id,Date.now()+750);
  albumTimers.set(id,setTimeout(()=>{albumTimers.delete(id);albumReadyAt.delete(id);wakeTeamWork(event.teamId);},750).unref());
 });});
 const db=await assignmentDatabase();
 // Guardian's live operation died with the process. No approval is replayed into a new operation.
 db.prepare("UPDATE assistant_team_approvals SET state='blocked_restart' WHERE state='pending'").run();
 for(const row of db.prepare('SELECT id FROM assistant_teams').all())wakeTeamWork(row.id as string);
 (await import('../browser-runtime.js')).onBrowserLoginRequest((session,request)=>{void noticeTeamSignIn(session,request).catch(error=>console.warn('The sign-in notice was not posted:',error instanceof Error?error.message:error));});
 // Each bot's "/" menu is set again, so a menu left from before (or an older version's) gives way to the team's roles.
 const {refreshTeamCommands}=await import('./telegram-commands.js');
 for(const row of db.prepare('SELECT id FROM assistant_teams').all())void refreshTeamCommands(row.id as string).catch(error=>console.warn('Telegram commands were not updated:',error instanceof Error?error.message:error));
}
/** Runtime receipt callback is a wake hint only; the persisted turn is authoritative after a restart. */
export async function teamTurnReceipt(assistantId:string):Promise<void> {
 const db=await assignmentDatabase(),row=db.prepare('SELECT team_id FROM assistant_team_agents WHERE assistant_id=?').get(assistantId);if(row)wakeTeamWork(row.team_id as string);
}

export async function bindTeamGuardianReview(projectId:string,conversationId:string,operationKey:string) {
 const { teamConversation, validateTeamAssignment }=await import('./runtime.js');
 const context=await teamConversation(projectId,conversationId),requestId=runningPromptRequestId(projectId,conversationId);
 if(!context||!requestId)throw new TeamError('Live team review required',403);
 const db=await assignmentDatabase(),a=assignments(db,context.teamId).find(a=>a.requestId===requestId);
 if(!a)throw new TeamError('Review assignment missing',403);
 const validated=await validateTeamAssignment(a),receipt=await getPersonalAssistantTurn(validated.profile.accountId,validated.profile.id,requestId);
 if(!receipt||receipt.status!=='running'||receipt.topicId!==`pi:${conversationId}`)throw new TeamError('Review does not match running operation conversation',403);
 return {teamId:a.teamId,assignmentId:a.id,requestId,requestedBy:a.requestedBy,operationKey};
}
export async function resolveTeamApproval(member:TeamMember,assignmentId:string,reviewId:string,allow:boolean):Promise<void> {
 if(typeof allow!=='boolean')throw new TeamError('Explicit human decision required',400);
 const { decideTeamGuardianReview }=await import('../guardian/reviews.js');
 if(!await decideTeamGuardianReview(member,assignmentId,reviewId,allow?'allow':'block'))throw new TeamError('Review is not open for this assignment or was already answered',409);
}

/** Browser entry points use the same ledger and dispatcher, but never manufacture Telegram destinations. */
export async function runBrowserTeamAssignment(member:TeamMember,role:TeamRole,subjectId:string,requestId:string,message:string):Promise<{text:string;conversationId:string}> {
 await recheckTeamActor(member);await requireTeamExecution(member.teamId,member.accountId);
 if(!message.trim()||message.length>20000)throw new TeamError('Invalid team message',400);
 const db=await assignmentDatabase(),id=key(member.teamId,'browser',requestId);
 if(!teamRolesSync(db,member.teamId).roles.includes(role))throw new TeamError('Unknown team role',404);
 const existing=assignments(db,member.teamId).find(a=>a.requestId===requestId||a.rootId===id);
 if(existing){const r=root(db,existing.rootId);if(existing.requestedBy!==member.accountId||existing.role!==role||r.source.text!==message||existing.subjectId!==subjectId)throw new TeamError('Request ID belongs to another assignment',409);}
 const a=existing??transaction(db,()=>{
  const source:TeamMessage={id:requestId,teamId:member.teamId,accountId:member.accountId,chatId:'browser',telegramMessageId:0,threadId:null,replyToMessageId:null,text:message,revision:1,createdAt:new Date().toISOString()};
  db.prepare('INSERT OR IGNORE INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId,member.teamId,'browser',null,JSON.stringify({id:subjectId,teamId:member.teamId,title:message.slice(0,160),summary:''}));
  const accepted=accept(db,{id,teamId:member.teamId,source,browser:true,subjectId},[role],member.accountId)[0];accepted.requestId=requestId;saveAssignment(db,accepted);return accepted;
 });
 await dispatch(a);
 // Whatever waited for this member starts now.
 wakeTeamWork(a.teamId);
 const w=work(db,a.id)!;
 if(assignments(db,a.teamId).some(c=>c.parentId===a.id&&!work(db,c.id)?.consumed)){wakeTeamWork(a.teamId);throw new TeamError('Delegated work outstanding; root answer is not ready',409);}
 if(w.phase!=='done')throw new TeamError(w.reason??'Team work is still pending',409);
 return {text:w.result??'',conversationId:w.conversationId!};
}

/* ---- Steering the team: status, cancel and retry. Telegram's /status /cancel /retry and the app's Bob share these. ---- */
export type TeamRequestState='running'|'queued'|'needs_you'|'stopped'|'done'|'cancelled';
/** What a person sees of one request: its members' parts, including anything delegated. */
export interface TeamRequestView { id:string; shortId:string; text:string; requestedBy:string; chatId:string; createdAt:string; browser:boolean; voice?:true; state:TeamRequestState; subject?:{ id:string; title:string }; assignments:{ id?:string; role:TeamRole; state:AssignmentState; delegated:boolean; reason:string|null; conversationId:string|null; prompt?:string|null; result:string|null; error?:string; retries?:number; retryAt?:string; startedAt?:string; finishedAt?:string }[] }
function requestStateOf(states:AssignmentState[]):TeamRequestState {
 if(states.includes('running'))return 'running';
 if(states.some(state=>state==='queued'||state==='accepted'))return 'queued';
 if(states.includes('waiting_for_human'))return 'needs_you';
 if(states.some(state=>state==='uncertain'||state==='failed'))return 'stopped';
 return states.every(state=>state==='cancelled')?'cancelled':'done';
}
/** Newest first. */
/** The newest `limit` requests, newest first. */
function requestViews(db:DatabaseSync,teamId:string,limit=Infinity):TeamRequestView[] {
 const all=assignments(db,teamId),{roles,coordinator}=teamRolesSync(db,teamId),byRoot=new Map<string,TeamAssignment[]>();
 for(const a of all){const list=byRoot.get(a.rootId);if(list)list.push(a);else byRoot.set(a.rootId,[a]);}
 let shown=0;
 const titles=new Map((db.prepare('SELECT id,record FROM assistant_team_subjects WHERE team_id=?').all(teamId) as {id:string;record:string}[]).map(row=>[row.id,(JSON.parse(row.record) as {title:string}).title]));
 // Only the requests shown are built: a team with a long history answers as fast as a new one.
 return db.prepare('SELECT record FROM assistant_team_roots WHERE team_id=? ORDER BY rowid DESC').all(teamId).map(row=>JSON.parse(row.record as string) as Root).flatMap(r=>{
  const mine=byRoot.get(r.id)??[];
  if(!mine.length||shown>=limit)return [];
  shown++;
  const hasCoordinatorRoot=Boolean(coordinator&&mine.some(a=>!a.parentId&&a.role===coordinator));
  const rawState=requestStateOf(mine.map(a=>a.state));
  // Direct specialist work is not done until the coordinator has also reviewed and completed it.
  const awaitingReview=rawState==='done'&&Boolean(coordinator&&roles.includes(coordinator)&&!hasCoordinatorRoot&&mine.some(a=>!a.parentId&&a.role!==coordinator));
  return [{id:r.id,shortId:r.id.slice(0,6),text:r.source.text,requestedBy:r.source.accountId,chatId:r.source.chatId,createdAt:r.source.createdAt,browser:r.browser,...(r.voice?{voice:true as const}:{}),state:awaitingReview?'queued':rawState,
   ...(r.subjectId&&titles.has(r.subjectId)?{subject:{id:r.subjectId,title:titles.get(r.subjectId)!}}:{}),
   assignments:mine.map(a=>{const w=work(db,a.id);
    const isFinalPublisher=!a.parentId&&(!hasCoordinatorRoot||a.role===coordinator);
    return {id:a.id,role:a.role,state:a.state,delegated:Boolean(a.parentId),reason:w?.reason??null,conversationId:w?.conversationId??null,
     // Only when there is something to report: another machine validates this view strictly.
     ...(w?.error?{error:w.error.slice(0,2000),retries:w.retries??0}:{}),...(w?.retryAt?{retryAt:w.retryAt}:{}),...(w?.startedAt?{startedAt:w.startedAt}:{}),...(w?.finishedAt?{finishedAt:w.finishedAt}:{}),
     prompt:w?.message?w.message.split(TEAM_INSTRUCTIONS_MARK)[0].slice(0,1200):null,
     // Delegated work and pre-review specialist drafts stay internal; the coordinator's vetted answer is published, whole.
     result:isFinalPublisher&&w?.phase==='done'?(w.result??''):null};})}];
 });
}
/** One request as people see it, or undefined when it is not (or no longer) the team's. */
export async function getTeamRequestView(teamId:string,rootId:string):Promise<TeamRequestView|undefined> {
 return requestViews(await assignmentDatabase(),teamId).find(view=>view.id===rootId);
}
export async function listTeamRequests(member:TeamMember,limit=50):Promise<TeamRequestView[]> {
 await recheckTeamActor(member);if(!await teamAdmitsCluster(member.teamId,member.clusterId))throw new TeamError('Wrong team',403);
 return requestViews(await assignmentDatabase(),member.teamId,limit);
}
/** A role picks that member's newest fitting request, a hex prefix picks one request, nothing picks the newest from this chat. */
function pickRequest(db:DatabaseSync,teamId:string,views:TeamRequestView[],ref:string|null,states:TeamRequestState[],chatId?:string):TeamRequestView {
 let candidates=views.filter(view=>states.includes(view.state));
 if(ref&&teamRolesSync(db,teamId).roles.includes(ref))candidates=candidates.filter(view=>view.assignments.some(a=>a.role===ref));
 else if(ref){
  const named=/^[0-9a-f]{4,64}$/.test(ref)?views.find(view=>view.id.startsWith(ref)):undefined;
  if(!named)throw new TeamError(`No request or role is called ${ref}`,404);
  if(!states.includes(named.state))throw new TeamError(`${named.shortId} is ${teamRequestStateLabel(named.state)}, so there is nothing to do with it`,409);
  return named;
 }
 else if(chatId)candidates=candidates.filter(view=>view.chatId===chatId);
 if(!candidates.length)throw new TeamError('Nothing here applies: no request is in a state this works on',404);
 return candidates[0];
}
/** Stops a request: its waiting and uncertain work is cancelled for good, and a running turn is told to stop. */
export async function cancelTeamRequest(member:TeamMember,ref:string|null,chatId?:string):Promise<{request:TeamRequestView;stopFailures:number}> {
 await recheckTeamActor(member);await requireTeamExecution(member.teamId,member.accountId);
 const db=await assignmentDatabase(),request=pickRequest(db,member.teamId,requestViews(db,member.teamId),ref,['running','queued','needs_you','stopped'],chatId);
 const stopFailures=await cancelAssignments(db,member.teamId,a=>a.rootId===request.id);
 return {request:requestViews(db,member.teamId).find(view=>view.id===request.id)!,stopFailures};
}
/** Before a team is deleted: all its unfinished work is cancelled and any running turn is told to stop. */
export async function cancelAllTeamWork(teamId:string):Promise<number> {
 return cancelAssignments(await assignmentDatabase(),teamId,()=>true);
}
async function cancelAssignments(db:DatabaseSync,teamId:string,picked:(a:TeamAssignment)=>boolean):Promise<number> {
 // Where a running turn is must be read while it is still a live assignment: a cancelled one no longer resolves.
 const running:{role:TeamRole;turn:{projectId:string;engine:string;sessionId:string}|null}[]=[];
 for(const a of assignments(db,teamId).filter(a=>picked(a)&&a.state==='running')){
  try{const {team,destination}=await teamAssignmentDestination(a);running.push({role:a.role,turn:{projectId:team.projectId,engine:destination.engine,sessionId:destination.sessionId}});}
  catch{running.push({role:a.role,turn:null});}
 }
 transaction(db,()=>{
  const cancelled=assignments(db,teamId).filter(a=>picked(a)&&!['completed','cancelled'].includes(a.state));
  for(const a of cancelled){
   a.state='cancelled';saveAssignment(db,a);
   const w=work(db,a.id);if(w&&w.phase!=='done'){w.phase='held';w.reason='cancelled_by_human';saveWork(db,w);}
  }
  for(const rootId of new Set(assignments(db,teamId).filter(picked).map(a=>a.rootId))){cancelPendingProposalsForRoot(db,teamId,rootId);settleSubteamRoot(db,root(db,rootId),'its work on this was cancelled there.');}
 });
 let stopFailures=0;
 for(const {role,turn} of running){
  try{
   if(!turn)throw new Error('its conversation could not be found');
   const {stopConversationTurn}=await import('../server/conversation-prompt.js');
   await stopConversationTurn({...turn,label:'Team cancel'});
  }catch(error){stopFailures++;console.warn(`Could not stop the running turn of ${role}: ${error instanceof Error?error.message:error}`);}
 }
 wakeTeamWork(teamId);
 return stopFailures;
}
/** Runs a stopped request again as a NEW request: an unknown outcome is never replayed under its old identity. */
export async function retryTeamRequest(member:TeamMember,ref:string|null,chatId?:string):Promise<{previous:TeamRequestView;request:TeamRequestView}> {
 await recheckTeamActor(member);await requireTeamExecution(member.teamId,member.accountId);
 const db=await assignmentDatabase(),previous=pickRequest(db,member.teamId,requestViews(db,member.teamId),ref,['stopped','needs_you','cancelled'],chatId);
 const old=root(db,previous.id),stored=old.browser?null:await getTeamMessage(member.teamId,old.source.id);
 const material=stored?mediaText([await (await import('./telegram-media.js')).prepareTeamMessageMedia(stored)]):old.source.text;
 const {roles:knownRoles,coordinator}=teamRolesSync(db,member.teamId);
 const reviewId=coordinator?key(old.id,'coordinator-review',coordinator):null;
 const roles=[...new Set(assignments(db,member.teamId).filter(a=>a.rootId===old.id&&!a.parentId&&a.id!==reviewId).map(a=>a.role))].filter(role=>knownRoles.includes(role));
 if(!roles.length)throw new TeamError('None of the members that request was for is in the team any more',409);
 const fresh:Root={...old,id:key(old.id,'retry',randomUUID())};
 const created=transaction(db,()=>{
  for(const a of assignments(db,member.teamId).filter(a=>a.rootId===old.id&&!['completed','cancelled'].includes(a.state))){
   a.state='cancelled';saveAssignment(db,a);const w=work(db,a.id);if(w&&w.phase!=='done'){w.phase='held';w.reason='cancelled_by_human';saveWork(db,w);}
  }
  const result=accept(db,fresh,roles,member.accountId);
  for(const a of result){const w=work(db,a.id)!;w.message=material;saveWork(db,w);}
  return result;
 });
 for(const a of created)await routeTeamAssignment(a.id,fresh.subjectId?{kind:'continue',subjectId:fresh.subjectId}:{kind:'new'});
 wakeTeamWork(member.teamId);
 const views=requestViews(db,member.teamId);
 return {previous:views.find(view=>view.id===old.id)!,request:views.find(view=>view.id===fresh.id)!};
}
/** `/status@TheBot qa` and the like; a command for another bot, or an unknown word, is not ours. */
function teamCommandOf(text:string,bot:string|undefined):{name:TeamCommand;argument:string}|null {
 const match=/^\s*\/([a-z]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(text);
 const name=match?.[1].toLowerCase() as TeamCommand|undefined;
 if(!match||!name||!(TEAM_COMMANDS as readonly string[]).includes(name))return null;
 if(match[2]&&match[2].toLowerCase()!==bot)return null;
 return {name,argument:(match[3]??'').trim().split(/\s+/)[0]??''};
}
async function runTeamCommand(db:DatabaseSync,member:TeamMember,message:StoredTeamMessage,command:{name:TeamCommand;argument:string}):Promise<void> {
 const r:Root={id:rootKey(message),teamId:message.teamId,source:message,browser:false,subjectId:null};
 const reply=(text:string)=>output(db,r,`${r.id}:command`,'clarify',say(db,message.teamId,text));
 const ref=command.argument||null,everything:TeamRequestState[]=['running','queued','needs_you','stopped','done','cancelled'];
 try {
  if(command.name==='help'||command.name==='team'){const {roles,coordinator}=teamRolesSync(db,message.teamId);reply(teamHelp(roles,coordinator));}
  else if(command.name==='status'){
   const views=requestViews(db,message.teamId),isRole=Boolean(ref&&teamRolesSync(db,message.teamId).roles.includes(ref));
   reply(ref&&!isRole?formatTeamRequest(pickRequest(db,message.teamId,views,ref,everything)):formatTeamStatus(isRole?views.filter(view=>view.assignments.some(a=>a.role===ref)):views,isRole?ref:null));
  }
  else if(command.name==='cancel'){const {request,stopFailures}=await cancelTeamRequest(member,ref,message.chatId);reply(`cancelled ${request.shortId} (${[...new Set(request.assignments.map(a=>a.role))].join(', ')}).${stopFailures?' A running turn could not be stopped; it may still finish, but its result will be dropped.':''}`);}
  else{const {previous,request}=await retryTeamRequest(member,ref,message.chatId);reply(`running ${previous.shortId} again as ${request.shortId}.`);}
 }catch(error){reply(error instanceof TeamError?error.message:'That did not work; try again in a moment.');}
 await deliverTeamOutbox(message.teamId);
}

/** Work for someone who is not in the Telegram group (the app, a member's Bob): the same ledger and dispatcher, no group messages. Returns at once; progress is read with listTeamRequests. */
/**
 * A message typed in the app. With `subjectId` it continues that conversation; otherwise it waits while
 * the decision model picks one of the open conversations or a new one.
 */
/** Told to whoever answers a spoken request: the answer is read aloud. */
const SPOKEN_ANSWER='The person spoke this request in the app, so your final answer is read aloud to them: write plain spoken sentences, keep it short, and leave anything that has to be read, such as code or links, for the end.';
/** Told to the coordinator about a report: its answer goes to the team's group as it is. */
const ANNOUNCED_ANSWER='This is a report sent to the team by Joint Bob, an automation or another agent, not a question from a person here. Check it if needed, then write a short note for the team about what happened and anything they need to do. Your answer is posted to the team\'s Telegram group as it is, so write only the note.';
/** Told to whoever answers a request that came from a Telegram group: the answer is one chat message there. */
const TELEGRAM_ANSWER='This request came from a Telegram group, and your answer is posted there as one chat message. Keep it short: the outcome in a few sentences, no long reports, tables or file contents pasted into the chat. When the person asks for a report or a file, deliver it as a file (for example .html) and mention it in one line.';
export async function startTeamRequest(member:TeamMember,role:TeamRole|null,typed:string,requestId:string,subjectId:string|null=null,voice=false,announce=false,automation=false,announceChat:string|null=null,fromTeam:FromTeam|null=null,files:TeamAttachment[]=[]):Promise<TeamRequestView> {
 // Files attached in the app show by name in the request; the member reads them in full.
 const message=files.length?[typed,...files.map(attachmentLabel)].join('\n'):typed;
 await recheckTeamActor(member);await requireTeamExecution(member.teamId,member.accountId);
 if(!message.trim()||message.length>20000)throw new TeamError('Invalid team message',400);
 const db=await assignmentDatabase(),{roles,coordinator}=teamRolesSync(db,member.teamId),target=role??coordinator;
 if(!target||!roles.includes(target))throw new TeamError(role?'Unknown team role':'This team has no members yet',role?404:409);
 if(subjectId&&!db.prepare("SELECT 1 FROM assistant_team_subjects WHERE team_id=? AND id=? AND chat_id='browser'").get(member.teamId,subjectId))throw new TeamError('Unknown conversation',404);
 const id=key(member.teamId,'browser',requestId);
 const existing=assignments(db,member.teamId).find(a=>a.rootId===id);
 if(existing){const r=root(db,id);if(existing.requestedBy!==member.accountId||existing.role!==target||r.source.text!==message)throw new TeamError('Request ID belongs to another assignment',409);}
 else transaction(db,()=>{
  const source:TeamMessage={id:requestId,teamId:member.teamId,accountId:member.accountId,chatId:'browser',telegramMessageId:0,threadId:null,replyToMessageId:null,text:message,revision:1,createdAt:new Date().toISOString()};
  const accepted=accept(db,{id,teamId:member.teamId,source,browser:true,subjectId,...(voice?{voice}:{}),...(announce?{announce}:{}),...(automation?{automation}:{}),...(announceChat?{announceChat}:{}),...(fromTeam?{fromTeam}:{})},[target],member.accountId)[0];accepted.requestId=requestId;saveAssignment(db,accepted);
  const w=work(db,accepted.id)!;
  if(files.length)w.message=[message,...files.map(attachmentText)].join('\n');
  if(fromTeam)w.message=`${message}${TEAM_INSTRUCTIONS_MARK}${handedDownAnswer(fromTeam)}`;
  if(voice)w.message=`${message}${TEAM_INSTRUCTIONS_MARK}${SPOKEN_ANSWER}`;
  if(announce)w.message=`${message}${TEAM_INSTRUCTIONS_MARK}${ANNOUNCED_ANSWER}`;
  if(!subjectId)w.reason='routing';
  saveWork(db,w);
 });
 if(subjectId)wakeTeamWork(member.teamId);else void routeAppRequest(member.teamId,id);
 return requestViews(db,member.teamId).find(view=>view.id===id)!;
}
/**
 * A team member's scheduled automation: a new conversation in the team chat, addressed to that member, so its result shows
 * there like any request. Null when the assistant is in no team. The request ID doubles as the conversation's ID, so a
 * repeated start finds the same conversation.
 */
export async function startTeamAutomationRequest(assistantId:string,accountId:string,title:string,message:string,requestId:string):Promise<TeamRequestView|null> {
 const db=await assignmentDatabase(),row=db.prepare('SELECT team_id teamId,role FROM assistant_team_agents WHERE assistant_id=?').get(assistantId) as {teamId:string;role:string}|undefined;
 if(!row)return null;
 const member=await requireTeamExecution(row.teamId,accountId);
 db.prepare('INSERT OR IGNORE INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(requestId,row.teamId,'browser',null,JSON.stringify({id:requestId,teamId:row.teamId,title:title.slice(0,160),summary:''}));
 return startTeamRequest(member,row.role===teamRolesSync(db,row.teamId).coordinator?null:row.role,message,requestId,requestId,false,false,true);
}
/** The app's open conversations, newest activity first, with what was last asked and answered in each. */
function openAppConversations(db:DatabaseSync,teamId:string):OpenConversation[] {
 const since=new Date(Date.now()-OPEN_CONVERSATION_DAYS*86_400_000).toISOString(),found=new Map<string,OpenConversation>();
 for(const view of requestViews(db,teamId)){
  if(!view.browser||!view.subject||view.createdAt<since||found.has(view.subject.id))continue;
  const answer=view.assignments.find(part=>!part.delegated&&part.result)?.result??'';
  found.set(view.subject.id,{id:view.subject.id,title:view.subject.title,lastAsked:view.text,lastAnswer:answer});
 }
 return [...found.values()].slice(0,6);
}
const routing=new Set<string>();
/** Files a waiting app message into an open conversation or a new one. */
async function routeAppRequest(teamId:string,rootId:string):Promise<void> {
 if(routing.has(rootId))return;routing.add(rootId);
 try{
  const db=await assignmentDatabase(),a=assignments(db,teamId).find(item=>item.rootId===rootId&&!item.parentId);
  if(!a||a.state!=='accepted'||work(db,a.id)?.reason!=='routing')return;
  const route=await routeAppMessage(teamId,root(db,rootId).source.text,openAppConversations(db,teamId));
  const current=await getTeamAssignment(a.id);if(!current||current.state!=='accepted')return;
  await routeTeamAssignment(a.id,route);wakeTeamWork(teamId);
 }catch(error){console.error('Team message routing failed',error);}
 finally{routing.delete(rootId);}
}

/** Room for the members' results in the coordinator's next turn, in characters. */
export const CHILD_RESULTS_ROOM=200_000;
/** Long results are shortened to an equal share so the coordinator always continues; the whole result stays in the member's conversation. */
export function fitChildResults(blocks:string[],room=CHILD_RESULTS_ROOM):string[]{
 if(blocks.reduce((total,block)=>total+block.length,0)<=room)return blocks;
 const share=Math.floor(room/blocks.length);
 return blocks.map(block=>block.length<=share?block:`${block.slice(0,share)}\n[shortened: this member's full result is in its conversation]`);
}
