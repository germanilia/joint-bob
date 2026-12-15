import { flags } from '../server/state.js';
import { conversationDatabase, recordTeamOutput } from './conversations.js';
import { requireTeamExecution } from './access.js';
import { teamTelegramConnection } from './telegram-store.js';
import { secretAccountVariable } from '../secrets.js';
import { TELEGRAM_TOKEN_VARIABLE, telegramParts, telegramHtml, telegramPlain } from '../webhook-telegram.js';
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { scheduleTeamChange, type TeamRole } from './store.js';
import { encodeProposalCallbackId } from './proposals.js';

export interface TeamOutbox {
 plain?: boolean;
 id: string; teamId: string; rootId: string; assignmentId: string | null;
 /** `notice`: a report's answer posted to the group on its own, not as a reply to anyone. */
 kind: 'ack' | 'result' | 'inquiry' | 'clarify' | 'proposal' | 'notice' | 'signin'; text: string;
 chatId: string; threadId: number | null; replyTo: number; requestedBy: string;
 role: TeamRole; subjectId: string | null;
 state: 'pending' | 'sending' | 'sent' | 'rejected' | 'uncertain' | 'cancelled';
 receiptId: number | null; retryAt: number | null;
}
export async function deliveryDatabase() {
 const db=await conversationDatabase();
 db.exec(`CREATE TABLE IF NOT EXISTS assistant_team_outbox (id TEXT PRIMARY KEY,team_id TEXT NOT NULL,root_id TEXT NOT NULL,state TEXT NOT NULL,record TEXT NOT NULL);`);
 return db;
}
/**
 * A message the team posts on its own (a report's note, an announcement) starts a conversation in its group, so a reply to it
 * is addressed to the team and continues there with the post in view. The same post always gets the same conversation.
 */
export function noticeSubject(db:DatabaseSync, teamId:string, outboxId:string, chatId:string, text:string):string {
 const h=createHash('sha256').update(`${teamId}:${outboxId}`).digest('hex');
 const id=`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
 db.prepare('INSERT OR IGNORE INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(id,teamId,chatId,null,JSON.stringify({id,teamId,title:text.slice(0,160),summary:''}));
 return id;
}
/** Called inside the accepting/result transaction, with a server-owned destination snapshot. */
export function enqueueTeamOutput(db:DatabaseSync, input:Omit<TeamOutbox,'state'|'receiptId'|'retryAt'>):void {
 for(const [index,text] of telegramParts(input.text).entries()) {
  const record:TeamOutbox={...input,id:`${input.id}:${index}`,text,state:'pending',receiptId:null,retryAt:null};
  db.prepare('INSERT OR IGNORE INTO assistant_team_outbox VALUES(?,?,?,?,?)').run(record.id,record.teamId,record.rootId,record.state,JSON.stringify(record));
  scheduleTeamChange(record.teamId,[record.id]);
 }
}
function save(db:DatabaseSync, row:TeamOutbox) {db.prepare('UPDATE assistant_team_outbox SET state=?,record=? WHERE id=?').run(row.state,JSON.stringify(row),row.id);scheduleTeamChange(row.teamId,[row.id]);}
export async function listTeamOutbox(teamId:string):Promise<TeamOutbox[]> {
 return (await deliveryDatabase()).prepare('SELECT state,record FROM assistant_team_outbox WHERE team_id=? ORDER BY rowid').all(teamId).map(r=>({...JSON.parse(r.record as string),state:r.state}));
}
const active=new Map<string,Promise<void>>();
export async function drainTeamOutbox():Promise<void> {
 if(!active.size)return;
 let timer:NodeJS.Timeout|undefined;
 try {
  await Promise.race([Promise.all(active.values()),new Promise<void>(resolve=>{timer=setTimeout(resolve,2_000);})]);
 }finally{clearTimeout(timer);}
}
const retryTimers=new Map<string,NodeJS.Timeout>();
function scheduleDefiniteRetry(row:TeamOutbox) {
 if(row.state!=='rejected'||row.retryAt===null||retryTimers.has(row.id))return;
 const delay=Math.min(2147483647,Math.max(1,row.retryAt-Date.now()));
 retryTimers.set(row.id,setTimeout(()=>{retryTimers.delete(row.id);void import('./assignments.js').then(({wakeTeamWork})=>wakeTeamWork(row.teamId));},delay).unref());
}
/** A send claim is durable BEFORE the external call. Unknown effects are never retried. */
export async function deliverTeamOutbox(teamId:string):Promise<void> {
 if(flags.updateStopping)return;
 const db=await deliveryDatabase();
 for(const row of await listTeamOutbox(teamId)) {
  if(flags.updateStopping)return;
  if(active.has(row.id))continue;
  if(row.state==='sending'){row.state='uncertain';save(db,row);continue;}
  if(row.state==='sent') {await mapReceipt(row);continue;}
  if(row.state!=='pending' && !(row.state==='rejected'&&row.retryAt!==null&&row.retryAt<=Date.now())){scheduleDefiniteRetry(row);continue;}
  const separator=row.id.lastIndexOf(':'),part=Number(row.id.slice(separator+1));
  if(part>0&&db.prepare('SELECT state FROM assistant_team_outbox WHERE id=?').get(`${row.id.slice(0,separator)}:${part-1}`)?.state!=='sent')continue;
  // Final output can never overtake a missing/uncertain acknowledgment.
  if(row.kind==='result' && !(await acknowledgmentConfirmed(teamId,row.rootId)))continue;
  if(flags.updateStopping)return;
  if(active.has(row.id))continue;
  let settled!:()=>void;
  active.set(row.id,new Promise<void>(resolve=>{settled=resolve;}));
  try {
   try{await requireTeamExecution(teamId,row.requestedBy);}catch{row.state='cancelled';save(db,row);continue;}
   const connection=await teamTelegramConnection(teamId), token=connection&&secretAccountVariable([connection.token_account_id],TELEGRAM_TOKEN_VARIABLE);
   if(flags.updateStopping)return;
   if(!token)continue; // No external effect; reconnecting the bot can wake pending output.
   const claimed=db.prepare("UPDATE assistant_team_outbox SET state='sending' WHERE id=? AND state IN ('pending','rejected')").run(row.id);
   if(!claimed.changes)continue;
   row.state='sending';save(db,row);
   if(row.kind==='ack'){await acknowledge(token,row);save(db,row);scheduleDefiniteRetry(row);continue;}
   try {
    // Answers are Markdown; Telegram shows it raw unless sent as HTML. Formatting it refuses must not cost the answer, so it is sent once more as plain text.
    const replyMarkup = row.kind==='inquiry'
      ? {reply_markup:{inline_keyboard:[[{text:'Confirm',callback_data:`tc:${Buffer.from(row.id.split(':')[0],'hex').toString('base64url')}`},{text:'Dismiss',callback_data:`td:${Buffer.from(row.id.split(':')[0],'hex').toString('base64url')}`}]]}}
      : row.kind==='proposal'
        ? {reply_markup:{inline_keyboard:[[{text:'Approve',callback_data:`pa:${encodeProposalCallbackId(row.id.split(':')[0])}`},{text:'Reject',callback_data:`pr:${encodeProposalCallbackId(row.id.split(':')[0])}`}]]}}
        : {};
    const post=(text:string,html:boolean)=>fetch(`${process.env.JOINT_BOB_TELEGRAM_API||'https://api.telegram.org'}/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(15000),body:JSON.stringify({chat_id:row.chatId,text,...(html?{parse_mode:'HTML'}:{}),...replyMarkup,...(row.threadId===null?{}:{message_thread_id:row.threadId}),...(row.replyTo>0?{reply_parameters:{message_id:row.replyTo}}:{})})});
    let response=row.plain?await post(row.text,false):await post(row.kind==='inquiry'||row.kind==='proposal'?row.text:telegramHtml(row.text),row.kind!=='inquiry'&&row.kind!=='proposal');
    let answer=await response.json() as {ok?:boolean;description?:string;result?:{message_id?:number};parameters?:{retry_after?:number}};
    if(answer.ok===false&&/parse entities/i.test(answer.description??'')){
     if(flags.updateStopping){row.state='pending';row.retryAt=null;save(db,row);return;}
     console.warn(`Telegram refused the formatted ${row.kind} in ${row.chatId}: ${answer.description??''}; sending plain text`);
     response=await post(telegramPlain(row.text),false);answer=await response.json() as typeof answer;
    }
    if(answer.ok===false){row.state='rejected';const delay=answer.parameters?.retry_after;row.retryAt=Number.isFinite(delay)&&delay!>0?Date.now()+delay!*1000:null;}
    else if(response.ok&&answer.ok===true&&Number.isSafeInteger(answer.result?.message_id)&&answer.result!.message_id!>0){row.state='sent';row.receiptId=answer.result!.message_id!;}
    else row.state='uncertain';
   }catch{row.state='uncertain';}
   save(db,row);scheduleDefiniteRetry(row);
   if(row.state==='sent')await mapReceipt(row);
  }finally{active.delete(row.id);settled();}
 }
}
/** A request is acknowledged with 👀 on the person's message, as seen, rather than a reply of its own. */
async function acknowledge(token:string,row:TeamOutbox):Promise<void> {
 try {
  const response=await fetch(`${process.env.JOINT_BOB_TELEGRAM_API||'https://api.telegram.org'}/bot${token}/setMessageReaction`,{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(15_000),body:JSON.stringify({chat_id:row.chatId,message_id:row.replyTo,reaction:[{type:'emoji',emoji:'👀'}]})});
  const answer=await response.json() as {ok?:boolean;description?:string;parameters?:{retry_after?:number}};
  const delay=answer.parameters?.retry_after;
  if(answer.ok===false&&Number.isFinite(delay)&&delay!>0){row.state='rejected';row.retryAt=Date.now()+delay!*1000;return;}
  // A group that allows no reactions only loses the mark; the answer still follows.
  if(answer.ok===false)console.warn(`Telegram refused the seen mark in ${row.chatId}: ${answer.description??`status ${response.status}`}`);
  row.state='sent';
 }catch{row.state='rejected';row.retryAt=Date.now()+5_000;} // Marking twice changes nothing, so a lost call is simply tried again.
}
/** A tapped button gets an answer: a short toast, and once decided, the buttons give way to who decided. */
export async function answerTeamButton(teamId:string,tap:{callbackId:string;chatId:string;messageId:number},toast:string,decided?:{text:string;note:string}):Promise<void> {
 const connection=await teamTelegramConnection(teamId),token=connection&&secretAccountVariable([connection.token_account_id],TELEGRAM_TOKEN_VARIABLE);
 if(!token)return; // A disconnected bot cannot answer; the decision itself stands.
 const call=async(method:string,body:object)=>{
  try{
   const response=await fetch(`${process.env.JOINT_BOB_TELEGRAM_API||'https://api.telegram.org'}/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(15_000),body:JSON.stringify(body)});
   const answer=await response.json() as {ok?:boolean;description?:string};
   if(answer.ok===false)console.warn(`Telegram refused ${method} in ${tap.chatId}: ${answer.description??`status ${response.status}`}`);
  }catch(error){console.warn(`Telegram ${method} failed in ${tap.chatId}:`,error instanceof Error?error.message:error);}
 };
 await call('answerCallbackQuery',{callback_query_id:tap.callbackId,text:toast.slice(0,200)});
 // Editing the text without a keyboard removes the buttons, so the decision cannot be tapped twice.
 if(decided)await call('editMessageText',{chat_id:tap.chatId,message_id:tap.messageId,text:`${decided.text}\n\n${decided.note}`.slice(0,4096)});
}
export async function acknowledgmentConfirmed(teamId:string,rootId:string):Promise<boolean> {
 const rows=(await listTeamOutbox(teamId)).filter(r=>r.rootId===rootId&&r.kind==='ack');
 return rows.length>0&&rows.every(r=>r.state==='sent');
}
async function mapReceipt(row:TeamOutbox) {
 if(!row.receiptId||!row.subjectId||!row.assignmentId)return;
 const db=await deliveryDatabase();
 if(db.prepare('SELECT 1 FROM assistant_team_outputs WHERE team_id=? AND chat_id=? AND message_id=?').get(row.teamId,row.chatId,row.receiptId))return;
 await recordTeamOutput({teamId:row.teamId,chatId:row.chatId,threadId:row.threadId,telegramMessageId:row.receiptId,role:row.role,subjectId:row.subjectId,assignmentId:row.assignmentId,text:row.text});
}
/** After routing, acknowledgments gain the same stable reply subject as the accepted root. */
export async function bindTeamOutputSubject(teamId:string,rootId:string,subjectId:string,assignmentId:string) {
 const db=await deliveryDatabase();
 for(const row of await listTeamOutbox(teamId))if(row.rootId===rootId&&row.kind==='ack'){row.subjectId=subjectId;row.assignmentId=assignmentId;save(db,row);if(row.state==='sent')await mapReceipt(row);}
}
