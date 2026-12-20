import {alertEpisode,reliabilityDatabase,turnAttempts} from "../provider-profiles/pool-health.js";
import { ensureAutomationExecutionSchema, hasAutomationAlertMonitor } from "../automation-executions.js";
import { maskLogText as redactKnownSecrets } from "../../scripts/log-masking.mjs";

export function inspectDeliveries(now=Date.now()) {
  const db=reliabilityDatabase(), active=new Set<string>();
  const has=(table:string)=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const issue=(key:string,message:string)=>{active.add("watch:"+key);alertEpisode("watch:"+key,true,message);};
  ensureAutomationExecutionSchema(db);
  if(has("webhooks")) for(const job of db.prepare("SELECT id,name FROM webhooks WHERE enabled=1").all()){
    const recent=db.prepare("SELECT * FROM automation_executions WHERE source_id=? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 3").all(job.id);
    if(recent.length===3 && !hasAutomationAlertMonitor(db,String(job.id)) && recent.every(r=>["failed","interrupted"].includes(String(r.status)) && Date.parse(String(r.finished_at))>=now-1800000)){
      const last=recent[0], model=turnAttempts(String(last.request_id)).at(-1);
      issue("failed:"+job.id,`${job.name}: 3 failed runs · ${model?.pool??"no pool"} / ${model?.model??last.engine} · ${redactKnownSecrets(String(last.error)).slice(0,300)}`);
    }
    const waiting=db.prepare("SELECT COUNT(*) n,MIN(accepted_at) oldest FROM automation_executions WHERE source_id=? AND status='queued'").get(job.id)!;
    if(waiting.n && Date.parse(String(waiting.oldest))<now-1800000){
      const last=db.prepare("SELECT MAX(started_at) at FROM automation_executions WHERE source_id=?").get(job.id)!.at;
      if(!last || String(last)<String(waiting.oldest)) issue("waiting:"+job.id,`${job.name}: ${waiting.n} queued · last start ${last??"never"}`);
    }
  }
  if(has("personal_assistant_turns")) for(const row of db.prepare(`SELECT t.request_id,t.created_at,a.name FROM personal_assistant_turns t JOIN personal_assistants a ON a.id=t.assistant_id
    WHERE t.status IN ('running','dispatched') AND t.created_at<?`).all(new Date(now-3600000).toISOString()))
    issue("stuck:"+row.request_id,`${row.name} running since ${row.created_at}`);
  if(has("assistant_team_work")) for(const row of db.prepare("SELECT w.assignment_id,w.record,json_extract(a.record,'$.role') role FROM assistant_team_work w JOIN assistant_team_assignments a ON a.id=w.assignment_id WHERE w.phase='dispatched'").all()){
    const work=JSON.parse(String(row.record));
    if(Date.parse(work.startedAt)<now-3600000) issue("team:"+row.assignment_id,`${row.role??row.assignment_id} dispatched since ${work.startedAt}`);
  }
  if(has("queued_prompt_control") && has("queue_pause_details")) for(const row of db.prepare(`SELECT c.queue_key,d.reason,d.since,COUNT(q.id) n FROM queued_prompt_control c
    LEFT JOIN queue_pause_details d ON d.queue_key=c.queue_key LEFT JOIN queued_prompts q ON q.queue_key=c.queue_key WHERE c.paused=1 GROUP BY c.queue_key,d.reason,d.since`).all()){
    const assistant=has("assistant_team_conversations") && db.prepare("SELECT a.name FROM assistant_team_conversations t JOIN personal_assistants a ON a.id=t.assistant_id WHERE t.project_id||':'||t.conversation_id=?").get(row.queue_key);
    if((assistant || !row.reason) && Number(row.since)<now-900000) issue("pause:"+row.queue_key,`${assistant?.name??row.queue_key} paused: ${row.reason??"unknown reason before upgrade"} · ${row.n} waiting`);
  }
  if(has("report_ledger")) for(const row of db.prepare("SELECT * FROM report_ledger WHERE step!='confirmed'").all()){
    const parts=has("assistant_team_outbox") ? db.prepare("SELECT state,record FROM assistant_team_outbox WHERE root_id=? AND json_extract(record,'$.kind')='notice'").all(row.root) : [];
    if(parts.length && parts.every(p=>p.state==="sent"&&JSON.parse(String(p.record)).receiptId)) row.step="confirmed";
    else if(parts.some(p=>p.state!=="pending")) row.step="sent to chat";
    db.prepare("UPDATE report_ledger SET step=? WHERE request=?").run(row.step,row.request);
    if(row.step!=="confirmed" && Number(row.finished)<now-900000) issue("report:"+row.request,`${row.automation} run ${row.request} undelivered · last step: ${row.step}`);
  }
  for(const row of db.prepare("SELECT subject,message FROM delivery_alerts WHERE resolved IS NULL AND subject LIKE 'watch:%'").all())
    if(!active.has(String(row.subject))) alertEpisode(String(row.subject),false,String(row.message));
}

