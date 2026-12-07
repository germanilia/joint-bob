import { randomBytes } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { app, requestInterceptors } from '../state.js';
import { requireTeamMember } from '../../assistant-teams/access.js';
import { TeamError, announceTeamChange, getTeam, saveTeamSettings } from '../../assistant-teams/store.js';
import { telegramDatabase, saveTeamTelegramConnection, teamDefaultChat, teamTelegramConnection, teamTelegramHeaderValid } from '../../assistant-teams/telegram-store.js';
import { issueTeamEnrollment, confirmTeamEnrollment, issueTeamGroupChallenge, confirmTeamGroup, redeemTeamEnrollment, redeemTeamGroupChallenge, ingestTeamTelegramUpdate } from '../../assistant-teams/telegram.js';
import { sendTelegramReply, telegramBot, telegramDeleteWebhook, telegramLeaveChat, telegramSetWebhook, TELEGRAM_TOKEN_VARIABLE } from '../../webhook-telegram.js';
import { saveSecretAccount, deleteSecretAccount, secretAccountVariable } from '../../secrets.js';
import { urlBases } from './webhooks.js';
import { listTeamTelegramGroups } from '../../assistant-teams/telegram-posts.js';
const wrap=(fn:(req:Request,res:Response)=>Promise<unknown>)=>(req:Request,res:Response,next:NextFunction)=>{void fn(req,res).then(value=>res.json(value)).catch(error=>{if(error instanceof TeamError) res.status(error.status).json({error:error.message});else next(error);});};
const member=(req:Request,res:Response)=>requireTeamMember(res.locals.authSession,String(req.params.id));
app.get('/api/assistant-teams/:id/telegram',wrap(async(req,res)=>{
 const actor=await member(req,res), row=await teamTelegramConnection(actor.teamId), db=await telegramDatabase();
 return {members:(db.prepare('SELECT account_id accountId,telegram_id telegramId,name FROM assistant_team_telegram_members WHERE team_id=?').all(actor.teamId) as {accountId:string;telegramId:string;name:string}[]).map(person=>({...person,mine:person.accountId===actor.accountId})),groups:row?await listTeamTelegramGroups(actor.teamId):[],defaultChat:await teamDefaultChat(actor.teamId),enrolled:!!db.prepare('SELECT 1 FROM assistant_team_telegram_members WHERE team_id=? AND account_id=?').get(actor.teamId,actor.accountId),connected:!!row,botUsername:row?.bot_username,ready:row?.reads_all===1,visibility:row?.reads_all ? 'Whole-group visibility enabled' : 'Disable BotFather privacy mode and refresh visibility', confidentiality:'Telegram group members can see delivered replies. App enrollment does not hide Telegram history.',pending:db.prepare("SELECT id,kind,target,name,expires_at expiresAt FROM assistant_team_telegram_challenges WHERE team_id=? AND account_id=? AND state='pending'").all(actor.teamId,actor.accountId),listening:(await getTeam(actor.teamId)).settings.telegramListening??'all'};
}));
app.post('/api/assistant-teams/:id/telegram/connect',wrap(async(req,res)=>{
 const actor=await member(req,res); const token=req.body?.token;
 if(typeof token!=='string'||!token.trim()) throw new TeamError('Bot token required',400);
 const db=await telegramDatabase(); if(await teamTelegramConnection(actor.teamId)) throw new TeamError('Team already connected',409);
 const bases=await urlBases(), base=bases.find(b=>b.id===req.body.baseId) ?? (!req.body.baseId ? bases[0] : undefined);
 if(!base) throw new TeamError('No reachable webhook address',409);
 let bot; try {bot=await telegramBot(token);} catch {throw new TeamError('Telegram bot verification failed',502);}
 const headerSecret=randomBytes(32).toString('hex');
 const account=await saveSecretAccount({label:'Team Telegram bot',provider:'custom',replicate:false,variables:[{name:TELEGRAM_TOKEN_VARIABLE,kind:'value',value:token}]});
 try {saveTeamTelegramConnection(db,{teamId:actor.teamId,botId:bot.id,botUsername:bot.username,tokenAccountId:account.id,headerSecret,readsAllGroupMessages:bot.readsAllGroupMessages});}
 catch(error){await deleteSecretAccount(account.id);throw error;}
 try {await telegramSetWebhook(token,`${base.base}/teamtelegram-${actor.teamId}`,headerSecret);}
 catch {db.prepare('DELETE FROM assistant_team_telegram WHERE team_id=?').run(actor.teamId);await deleteSecretAccount(account.id);throw new TeamError('Telegram webhook registration failed',502);}
 announceTeamChange(actor.teamId);
 return {connected:true,botUsername:bot.username,ready:bot.readsAllGroupMessages};
}));
app.post('/api/assistant-teams/:id/telegram/refresh',wrap(async(req,res)=>{
 const actor=await member(req,res),known=await teamTelegramConnection(actor.teamId);
 if(!known)throw new TeamError('Connect a team bot first',409);
 const token=secretAccountVariable([known.token_account_id],TELEGRAM_TOKEN_VARIABLE);if(!token)throw new TeamError('Bot secret unavailable',409);
 let bot;try{bot=await telegramBot(token);}catch{throw new TeamError('Telegram readiness check failed',502);}
 if(bot.id!==known.bot_id)throw new TeamError('Bot identity changed',409);
 (await telegramDatabase()).prepare('UPDATE assistant_team_telegram SET reads_all=?,bot_username=? WHERE team_id=?').run(Number(bot.readsAllGroupMessages),bot.username,actor.teamId);
 announceTeamChange(actor.teamId);
 return {botUsername:bot.username,ready:bot.readsAllGroupMessages};
}));
// Unlinks the team's bot and keeps the team: its webhook, bound groups and stored token go; enrolled people stay.
app.delete('/api/assistant-teams/:id/telegram',wrap(async(req,res)=>{
 const actor=await member(req,res);
 if(!await disconnectTeamTelegram(actor.teamId))throw new TeamError('This team is not connected to Telegram',409);
 return {connected:false};
}));
// Whether the team answers only messages addressed to it in the group, or reads the whole conversation.
app.put('/api/assistant-teams/:id/telegram/listening',wrap(async(req,res)=>{
 const actor=await member(req,res),mode=req.body?.mode;
 if(mode!=='addressed'&&mode!=='all')throw new TeamError('Choose addressed or all',400);
 const team=await getTeam(actor.teamId);
 await saveTeamSettings(actor,{...team.settings,telegramListening:mode},team.revision);
 return {listening:mode};
}));
// The group that is the same conversation as the team's chat in the app; null keeps them apart.
app.put('/api/assistant-teams/:id/telegram/default',wrap(async(req,res)=>{
 const actor=await member(req,res),chatId=req.body?.chatId;
 if(chatId!==null&&(typeof chatId!=='string'||!(await telegramDatabase()).prepare('SELECT 1 FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?').get(actor.teamId,chatId)))throw new TeamError('Choose one of the linked groups',400);
 const team=await getTeam(actor.teamId);
 await saveTeamSettings(actor,{...team.settings,telegramDefaultChat:chatId},team.revision);
 return {defaultChat:chatId};
}));
// Unlinks a group: the team stops answering there, says so in the group and its bot leaves; a group that was the team chat no longer is.
app.delete('/api/assistant-teams/:id/telegram/group/:chatId',wrap(async(req,res)=>{
 const actor=await member(req,res),chatId=String(req.params.chatId),db=await telegramDatabase();
 if(!db.prepare('SELECT 1 FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?').get(actor.teamId,chatId))throw new TeamError('That group is not linked to this team',404);
 await tell(actor.teamId,chatId,'This group is no longer linked to the team, so the team stops answering here. A team member can link it again from Joint Bob.');
 const known=await teamTelegramConnection(actor.teamId),token=known&&secretAccountVariable([known.token_account_id],TELEGRAM_TOKEN_VARIABLE);
 // Leaving is a courtesy: the link is removed whatever Telegram answers, and messages from a group that is not linked are refused anyway.
 if(token)await telegramLeaveChat(token,chatId).catch(error=>console.warn('The team bot could not leave an unlinked group:',error instanceof Error?error.message:error));
 db.prepare('DELETE FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?').run(actor.teamId,chatId);
 const team=await getTeam(actor.teamId);
 if(team.settings.telegramDefaultChat===chatId)await saveTeamSettings(actor,{...team.settings,telegramDefaultChat:null},team.revision);
 announceTeamChange(actor.teamId);
 return {unlinked:true};
}));
app.post('/api/assistant-teams/:id/telegram/enrollment',wrap(async(req,res)=>issueTeamEnrollment(await member(req,res))));
app.post('/api/assistant-teams/:id/telegram/enrollment/:enrollmentId/confirm',wrap(async(req,res)=>{await confirmTeamEnrollment(await member(req,res),String(req.params.enrollmentId));return {confirmed:true};}));
app.post('/api/assistant-teams/:id/telegram/group',wrap(async(req,res)=>issueTeamGroupChallenge(await member(req,res))));
app.post('/api/assistant-teams/:id/telegram/group/:challengeId/confirm',wrap(async(req,res)=>{
 const actor=await member(req,res),chatId=await confirmTeamGroup(actor,String(req.params.challengeId)),known=await teamTelegramConnection(actor.teamId);
 // The first group linked becomes the team's chat in Telegram.
 if(!await teamDefaultChat(actor.teamId)){const team=await getTeam(actor.teamId);await saveTeamSettings(actor,{...team.settings,telegramDefaultChat:chatId},team.revision);}
 await tell(actor.teamId,chatId,`This group is now linked to the team. ${known?.reads_all?'The team reads the conversation and answers what needs it.':`To ask the team, mention @${known?.bot_username} or reply to one of its messages.`}`);
 return {confirmed:true};
}));

/** Answers a setup step in Telegram, so a /start or /bind that did not work is never silent. */
async function tell(teamId:string,chatId:string,text:string):Promise<void> {
 const known=await teamTelegramConnection(teamId);
 const bot=known&&secretAccountVariable([known.token_account_id],TELEGRAM_TOKEN_VARIABLE);
 if(!bot)return;
 await sendTelegramReply(bot,chatId,text).catch(error=>console.warn('Team Telegram setup reply failed:',error instanceof Error?error.message:error));
}
const SETUP='the team\u2019s Telegram tab in Joint Bob';
/** Runs a setup step and says in the chat how it went; a refused step still fails as before. */
async function setupStep(teamId:string,chatId:string,step:()=>Promise<void>,done:string,refused:(error:TeamError)=>string):Promise<void> {
 try{await step();}
 catch(error){if(error instanceof TeamError)await tell(teamId,chatId,refused(error));throw error;}
 await tell(teamId,chatId,done);
}

export async function handleTeamTelegramWebhook(teamId:string,header:unknown,update:unknown):Promise<void> {
 if(!await teamTelegramHeaderValid(teamId,header)) throw new TeamError('Invalid webhook secret',401);
 if((update as {callback_query?:unknown})?.callback_query){await (await import('../../assistant-teams/assignments.js')).consumeTeamCallback(teamId,(update as {callback_query:unknown}).callback_query);return;}
 const data=update as {message?:{text?:string;from?:{id:number;is_bot?:boolean;first_name?:string};chat?:{id:number;type:string}}};
 if((update as {edited_message?:unknown})?.edited_message){await ingestTeamTelegramUpdate(teamId,update);return;}
 const msg=data?.message; if(!msg?.from || msg.from.is_bot || !msg.chat) return;
 const start=/^\/start ([A-Za-z0-9_-]+)$/.exec(msg.text ?? '');
 const chat=String(msg.chat.id),from=msg.from;
 if(msg.chat.type==='private') {
  if(!start){if(/^\/start\b/.test(msg.text ?? ''))await tell(teamId,chat,`To join this team, open the enrollment link from ${SETUP}: press \u201cEnroll my Telegram identity\u201d there.`);return;}
  await setupStep(teamId,chat,async()=>{
   const {tokenHash}=await import('../../assistant-teams/telegram-store.js');
   // A code from another team's link is not this team's to redeem.
   if(!(await telegramDatabase()).prepare('SELECT 1 FROM assistant_team_telegram_challenges WHERE team_id=? AND hash=?').get(teamId,tokenHash(start[1])))throw new TeamError('Invalid or expired enrollment',403);
   await redeemTeamEnrollment(start[1],{id:String(from.id),name:from.first_name ?? String(from.id)});
  },
   `Got it. To finish, press \u201cConfirm\u201d next to your Telegram name in ${SETUP}.`,
   ()=>`This enrollment link has expired or was already used. Make a new one in ${SETUP}.`);
  return;
 }
 if(!['group','supergroup'].includes(msg.chat.type)) return;
 const challenge=/^\/bind(?:@\w+)? ([A-Za-z0-9_-]+)$/.exec((msg.text ?? '').trim());
 if(challenge){
  await setupStep(teamId,chat,()=>redeemTeamGroupChallenge(teamId,challenge[1],chat,String(from.id)),
   `Almost done. To link this group, press \u201cConfirm\u201d next to it in ${SETUP}.`,
   error=>error.message==='Enrollment required'
    ?`First enroll your own Telegram account: press \u201cEnroll my Telegram identity\u201d in ${SETUP}, open the link and press Start. Then send /bind again.`
    :`This code has expired or was already used. Press \u201cLink a group\u201d in ${SETUP} for a new one.`);
  return;
 }
 // A setup command in a group the team does not know yet gets directions instead of silence.
 if(/^\/(start|bind)(@\w+)?$/.test(msg.text ?? '')&&!(await telegramDatabase()).prepare('SELECT 1 FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?').get(teamId,chat)){
  await tell(teamId,chat,`This group is not linked to the team yet. Press \u201cLink a group\u201d in ${SETUP} and send the command it shows here.`);return;
 }
 await ingestTeamTelegramUpdate(teamId,update);
}
requestInterceptors.unshift((req,res)=>{
 const match=/^\/hooks\/teamtelegram-([a-zA-Z0-9_-]+)$/.exec((req.url ?? '').split('?')[0]); if(!match)return false;
 void (async()=>{
  if(req.method!=='POST')throw new TeamError('POST required',405);
  if(!await teamTelegramHeaderValid(match[1],req.headers['x-telegram-bot-api-secret-token']))throw new TeamError('Invalid webhook secret',401);
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>256*1024)throw new TeamError('Update too large',413);chunks.push(chunk);}
  let update:unknown;try{update=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new TeamError('Invalid JSON',400);}
  // A refused sender must not be retried: Telegram holds every later update behind a failing one.
  try {await handleTeamTelegramWebhook(match[1],req.headers['x-telegram-bot-api-secret-token'],update);}
  catch(error){if(!(error instanceof TeamError&&(error.status===403||error.status===409)))throw error;console.warn(`Team Telegram update refused: ${error.message}`);}
  res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
 })().catch(error=>{req.resume();if(!res.headersSent)res.writeHead(error instanceof TeamError ? error.status : 500).end('Telegram update not accepted');});
 return true;
});

/** Removes a team's Telegram bot: Telegram is told to stop calling, and the link is removed here whatever it answers. */
export async function disconnectTeamTelegram(teamId:string):Promise<boolean> {
 const known=await teamTelegramConnection(teamId);
 if(!known)return false;
 const token=secretAccountVariable([known.token_account_id],TELEGRAM_TOKEN_VARIABLE);
 if(token)await telegramDeleteWebhook(token).catch(()=>console.warn('Telegram kept the team bot webhook; its calls are refused without the link'));
 const db=await telegramDatabase();
 db.exec('BEGIN IMMEDIATE');
 try{
  for(const table of ['assistant_team_telegram','assistant_team_telegram_groups','assistant_team_telegram_challenges'])db.prepare(`DELETE FROM ${table} WHERE team_id=?`).run(teamId);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 await deleteSecretAccount(known.token_account_id).catch((error:unknown)=>console.warn("The team bot's secret account stayed:",error instanceof Error?error.message:error));
 announceTeamChange(teamId);
 return true;
}
