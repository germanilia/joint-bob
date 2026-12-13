import { internalSessionId } from "../internal-sessions.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { app } from "./state.js";
import { requireAdmin } from "./admin.js";
import { alertEpisode, alertOptions, modelResult, reliabilityDatabase, turnAttempts } from "../provider-profiles/pool-health.js";
import { withPoolProfile, type PoolProfileContext } from "../provider-profiles/context.js";
import { localProviderProfile } from "../provider-profiles/store.js";
import { profileModels } from "./automation-model-catalog.js";
import { getHarnessRuntime } from "../harnesses.js";
import { nearestReasoning } from "./git-review-run.js";
import { modelEngine } from "./ordered-pool.js";
import { listNtfyServices } from "../ntfy.js";
import { publishNtfyMessage, savedNtfyServer } from "../ntfy-publish.js";
import { teamTelegramConnection, telegramDatabase } from "../assistant-teams/telegram-store.js";
import { secretAccountVariable } from "../secrets.js";
import { TELEGRAM_TOKEN_VARIABLE } from "../webhook-telegram.js";
import {inspectDeliveries} from "./delivery-watchers.js";
const options = z.object({
  inApp:z.boolean(), serviceId:z.string().uuid().optional(), topic:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
  teamId:z.string().uuid().optional(), chatId:z.string().regex(/^-?\d{1,20}$/).optional(),
  cooldown:z.number().int().min(1).max(44640), probeMinutes:z.number().int().min(1).max(1440)
}).strict().refine(v=>Boolean(v.teamId)===Boolean(v.chatId) && Boolean(v.serviceId)===Boolean(v.topic));

async function destinations() {
  return (await telegramDatabase()).prepare("SELECT g.team_id teamId,g.chat_id chatId,t.bot_username bot FROM assistant_team_telegram_groups g JOIN assistant_team_telegram t ON t.team_id=g.team_id").all();
}
app.get("/api/alerts/notifications",requireAdmin,(_req,res)=>{
  res.json(reliabilityDatabase().prepare("SELECT id,message,created FROM alert_outbox WHERE channel='app' ORDER BY id DESC LIMIT 20").all());
});
app.get("/api/alerts",requireAdmin,async (_req,res)=>{
  const db=reliabilityDatabase();
  res.json({options:alertOptions(),groups:await destinations(),services:listNtfyServices().map(({id,name})=>({id,name})),
    history:db.prepare("SELECT * FROM alert_outbox ORDER BY id DESC LIMIT 100").all()});
});
app.put("/api/alerts",requireAdmin,async (req,res)=>{
  const input=options.safeParse(req.body);
  if(!input.success) {res.status(400).json({error:"Invalid alert settings"});return;}
  const value=input.data;
  if(value.teamId && !(await destinations()).some(g=>g.teamId===value.teamId&&g.chatId===value.chatId)
    || value.serviceId && !listNtfyServices().some(s=>s.id===value.serviceId)) {
    res.status(400).json({error:"Choose an existing destination"});return;
  }
  const db = reliabilityDatabase();
  const previous = alertOptions();
  const cancel = db.prepare("UPDATE alert_outbox SET status='cancelled' WHERE channel=? AND status IN ('pending','rejected','blocked')");
  if (value.teamId !== previous.teamId || value.chatId !== previous.chatId) cancel.run("telegram");
  if (value.serviceId !== previous.serviceId || value.topic !== previous.topic) cancel.run("ntfy");
  db.prepare("INSERT OR REPLACE INTO alert_options VALUES(1,?)").run(JSON.stringify(value));
  res.json(value);
});

async function sendTelegram(teamId:string,chatId:string,text:string) {
  const connection=await teamTelegramConnection(teamId);
  if(!connection || !(await destinations()).some(g=>g.teamId===teamId&&g.chatId===chatId)) return "blocked";
  const token=secretAccountVariable([connection.token_account_id],TELEGRAM_TOKEN_VARIABLE);
  if(!token) return "blocked";
  const response=await fetch(`${process.env.JOINT_BOB_TELEGRAM_API||"https://api.telegram.org"}/bot${token}/sendMessage`,
    {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId,text}),signal:AbortSignal.timeout(15000)});
  const result=await response.json() as {ok:boolean;result?:{message_id:number}};
  return result.ok && result.result?.message_id ? "sent" : result.ok===false ? "rejected" : "uncertain";
}
async function flush() {
  const db=reliabilityDatabase(), config=alertOptions();
  for(const item of db.prepare("SELECT * FROM alert_outbox WHERE status IN ('pending','rejected','blocked') ORDER BY id LIMIT 50").all()){
    if(!db.prepare("UPDATE alert_outbox SET status='uncertain' WHERE id=? AND status=?").run(item.id,item.status).changes) continue;
    let status="blocked";
    try {
      if(item.channel==="ntfy" && config.topic){
        await publishNtfyMessage(savedNtfyServer(config.serviceId),config.topic,{message:String(item.message),title:"Joint Bob"});
        status="sent";
      }
      if(item.channel==="telegram" && config.teamId && config.chatId) status=await sendTelegram(config.teamId,config.chatId,String(item.message));
    } catch {status="uncertain";}
    db.prepare("UPDATE alert_outbox SET status=? WHERE id=?").run(status,item.id);
  }
}

async function probeLimits() {
  const db=reliabilityDatabase(),now=Date.now();
  for(const row of db.prepare("SELECT * FROM model_health WHERE limited_until>? AND probe_at<=?").all(now,now)){
    const member:PoolProfileContext=JSON.parse(String(row.context));
    const profile=localProviderProfile(member.profileId);
    if(!profile) continue;
    const entry={provider:String(row.provider),modelId:String(row.model)};
    const cwd=await mkdtemp(join(tmpdir(),"joint-bob-probe-"));
    try {
      await withPoolProfile({...member,profile},async()=>{
        const engine=modelEngine(entry.provider);
        const model=(await profileModels(profile)).find(m=>m.id===entry.modelId && (m.provider===entry.provider || engine==="claude" || engine==="codex" || entry.provider==="pi"));
        if(!model)throw new Error("Model unavailable");
        const session=await (await getHarnessRuntime(engine)).open({projectId:randomUUID(),sessionId:internalSessionId(),cwd,accountIds:[]});
        const timer=setTimeout(()=>void session.cancel("Probe timed out"),30000);
        try {
          await session.configure({...entry,provider:model.provider,reasoning:nearestReasoning(model.thinkingLevels,"low"),enabledTools:[]});
          await session.setTools([]);
          await session.preflight();
          await session.prompt({text:"Reply with OK only."});
          if(!session.messages.some(m=>m.role==="assistant" && !m.isError && m.source!=="runtime" && m.text.trim())) throw new Error("Empty probe");
          modelResult(member,entry,"success","",true);
        } finally { clearTimeout(timer); session.dispose(); }
      });
    } catch {modelResult(member,entry,"unavailable","",true);}
    finally {await rm(cwd,{recursive:true,force:true});}
  }
}

export function startDeliveryAlerts(){
  const tick=()=>{try{inspectDeliveries();}catch(error){console.error("Delivery checks failed",error);}};
  const run=async (work:()=>Promise<void>,interval:number)=>{
    try{await work();}catch(error){console.error("Delivery maintenance failed",error);}
    finally{setTimeout(()=>void run(work,interval),interval).unref();}
  };
  void import("./automation-team-reports.js").then(m=>m.recoverReportHandoffs()).catch(error=>console.error("Report recovery failed",error));
  tick();setInterval(tick,60000).unref();
  void run(flush,10000);
  void run(probeLimits,60000);
}
