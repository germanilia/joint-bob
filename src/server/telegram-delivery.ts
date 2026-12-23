// The Telegram groups connected to this machine's assistants, and one message to one of them. Kept apart from
// delivery-alerts.ts, which loads the agents' catalogs with it.
import { teamTelegramConnection, telegramDatabase } from "../assistant-teams/telegram-store.js";
import { secretAccountVariable } from "../secrets.js";
import { TELEGRAM_TOKEN_VARIABLE } from "../webhook-telegram.js";

export async function destinations() {
  return (await telegramDatabase()).prepare("SELECT g.team_id teamId,g.chat_id chatId,t.bot_username bot FROM assistant_team_telegram_groups g JOIN assistant_team_telegram t ON t.team_id=g.team_id").all();
}

export async function sendTelegram(teamId:string,chatId:string,text:string) {
  const connection=await teamTelegramConnection(teamId);
  if(!connection || !(await destinations()).some(g=>g.teamId===teamId&&g.chatId===chatId)) return "blocked";
  const token=secretAccountVariable([connection.token_account_id],TELEGRAM_TOKEN_VARIABLE);
  if(!token) return "blocked";
  const response=await fetch(`${process.env.JOINT_BOB_TELEGRAM_API||"https://api.telegram.org"}/bot${token}/sendMessage`,
    {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId,text}),signal:AbortSignal.timeout(15000)});
  const result=await response.json() as {ok:boolean;result?:{message_id:number}};
  return result.ok && result.result?.message_id ? "sent" : result.ok===false ? "rejected" : "uncertain";
}
