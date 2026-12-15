// "When a run ends, report it to a team": a scheduled task or webhook on this machine hands each finished run's answer to
// a team hosted here, whose Chief posts a short note to the team's Telegram group (assistant-teams/reports.ts).
import { createHash } from "node:crypto";
import { WebhookError } from "../webhooks.js";
import { onAutomationExecutionEnded, type EndedAutomationExecution } from "../automation-executions.js";
import { getConversationRecord } from "../conversation-records.js";
import { getProject } from "../store.js";
import { asNode } from "../account-context.js";
import { teamDatabase } from "../assistant-teams/store.js";
import { reportToTeam, REPORT_MAX_CHARS } from "../assistant-teams/reports.js";
import { loadConversationMessages } from "./conversation-turns.js";

export type ReportedKind = "scheduled" | "webhook";

async function reportsDatabase() {
  const db = await teamDatabase();
  db.exec("CREATE TABLE IF NOT EXISTS automation_team_reports (source_kind TEXT NOT NULL, source_id TEXT NOT NULL, team_id TEXT NOT NULL, PRIMARY KEY(source_kind, source_id))");
  // The Telegram group the note goes to; none means the team chat group, or every group without one.
  const columns = (db.prepare("PRAGMA table_info(automation_team_reports)").all() as { name: string }[]).map(column => column.name);
  if (!columns.includes("chat_id")) db.exec("ALTER TABLE automation_team_reports ADD COLUMN chat_id TEXT");
  // How the Chief should write the note, from the automation's settings.
  if (!columns.includes("instructions")) db.exec("ALTER TABLE automation_team_reports ADD COLUMN instructions TEXT");
  if (!columns.includes("direct")) db.exec("ALTER TABLE automation_team_reports ADD COLUMN direct INTEGER DEFAULT 0");
  if (!columns.includes("on_request")) db.exec("ALTER TABLE automation_team_reports ADD COLUMN on_request INTEGER NOT NULL DEFAULT 0");
  if (!columns.includes("enabled_at")) {
    db.exec("ALTER TABLE automation_team_reports ADD COLUMN enabled_at TEXT");
    db.prepare("UPDATE automation_team_reports SET enabled_at=?").run(new Date().toISOString());
  }
  db.exec("CREATE TABLE IF NOT EXISTS report_ledger(request TEXT PRIMARY KEY,automation TEXT,team TEXT,root TEXT,answer TEXT,step TEXT,finished INTEGER,chat TEXT,direct INTEGER)");
  return db;
}

export interface AutomationTeamReport { onRequest?: boolean; direct?: boolean; teamId: string; chatId: string | null; instructions: string | null }

export async function automationTeamReport(kind: ReportedKind, automationId: string): Promise<AutomationTeamReport | null> {
  const row = (await reportsDatabase()).prepare("SELECT team_id teamId, chat_id chatId, instructions,direct,on_request onRequest FROM automation_team_reports WHERE source_kind=? AND source_id=?").get(kind, automationId) as AutomationTeamReport | undefined;
  return row ? {teamId:row.teamId,chatId:row.chatId,instructions:row.instructions,...(row.onRequest ? {onRequest:true} : {}),...(row.direct ? {direct:true} : {})} : null;
}

export async function setAutomationTeamReport(kind: ReportedKind, automationId: string, teamId: string | null, chatId: string | null = null, instructions: string | null = null, direct=false, onRequest=false): Promise<void> {
  const db = await reportsDatabase();
  if (teamId) db.prepare("INSERT OR REPLACE INTO automation_team_reports (source_kind, source_id, team_id, chat_id, instructions,direct,on_request,enabled_at) VALUES(?,?,?,?,?,?,?,?)").run(kind, automationId, teamId, chatId, instructions,Number(direct),Number(onRequest),new Date().toISOString());
  else db.prepare("DELETE FROM automation_team_reports WHERE source_kind=? AND source_id=?").run(kind, automationId);
}

/** The run's last answer, or why there is none. */
async function runAnswer(ended: EndedAutomationExecution): Promise<string> {
  if (ended.status !== "succeeded") return `The run ${ended.status}${ended.error ? `: ${ended.error}` : "."}`;
  const db=await reportsDatabase();
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_answers'").get()){
    const saved=db.prepare("SELECT answer FROM delivery_answers WHERE request=?").get(ended.requestId);
    if(saved) return String(saved.answer);
  }
  if (!ended.sessionId || !ended.engine) return "";
  const project = await getProject(ended.projectId);
  if (!project) return "";
  const record = await getConversationRecord(ended.projectId, ended.engine, ended.sessionId);
  const { messages } = await loadConversationMessages(project, record?.conversationId ?? ended.sessionId);
  const accepted=db.prepare("SELECT accepted_at,finished_at FROM automation_executions WHERE request_id=?").get(ended.requestId);
  if(!accepted) return "";
  return [...messages].reverse().find(message => message.role === "assistant" && message.source!=="runtime" && message.timestamp && message.timestamp>=String(accepted.accepted_at) && message.timestamp<=String(accepted.finished_at) && !message.isError && message.text.trim())?.text ?? "";
}

export async function reportEndedRun(ended: EndedAutomationExecution): Promise<void> {
  const choice = await automationTeamReport(ended.sourceKind, ended.sourceId);
  if (!choice || choice.onRequest) return;
  const db = await reportsDatabase();
  db.prepare("INSERT OR IGNORE INTO report_ledger VALUES(?,?,?,NULL,NULL,'run finished',?,?,?)")
    .run(ended.requestId,ended.sourceName,choice.teamId,Date.now(),choice.chatId,Number(Boolean(choice.direct)));
  const held=db.prepare("SELECT team,chat,step,answer FROM report_ledger WHERE request=?").get(ended.requestId)!;
  if(held.team!==choice.teamId || held.chat!==choice.chatId || held.step!=="run finished") return;
  const answer = held.answer===null ? await asNode(() => runAnswer(ended)) : String(held.answer);
  if (!answer.trim()) return;
  db.prepare("UPDATE report_ledger SET answer=? WHERE request=?").run(answer,ended.requestId);
  if (choice.direct) return sendRunAnswer(ended.requestId);
  const text = `The ${ended.sourceKind === "webhook" ? "webhook" : "scheduled task"} "${ended.sourceName}" finished (${ended.status}).\n\n${answer}`;
  const view = await reportToTeam(choice.teamId, { text: text.slice(0, REPORT_MAX_CHARS), from: `automation "${ended.sourceName}"`, id: ended.requestId, ...(choice.chatId ? { chatId: choice.chatId } : {}), ...(choice.instructions ? { instructions: choice.instructions } : {}) });
  db.prepare("UPDATE report_ledger SET root=?,step='handed to assistant' WHERE request=? AND step='run finished'").run(view.id,ended.requestId);
}

export interface ReportGrant { kind: ReportedKind; sourceId: string; name: string; teamId: string; chatId: string }
type ReportCommand = { action: "send"; key: string; text: string } | { action: "status"; key: string };

/** The event key survives a fresh conversation. A retry cannot change the original report or its destination. */
export async function requestedReport(grant: ReportGrant, command: ReportCommand) {
  const { kind, sourceId, name, teamId, chatId } = grant;
  const db = await reportsDatabase();
  const choice = await automationTeamReport(kind, sourceId);
  if (!choice?.onRequest || choice.teamId !== teamId || choice.chatId !== chatId)
    throw new WebhookError(403, "Reporting to this group is no longer enabled");
  const request = "event-" + createHash("sha256").update(JSON.stringify([kind, sourceId, teamId, chatId, command.key])).digest("hex");
  const root = "report-" + request;
  const { deliveryDatabase } = await import("../assistant-teams/delivery.js");
  const outbox = await deliveryDatabase();
  if (command.action === "send") {
    const linked = db.prepare("SELECT 1 FROM assistant_team_telegram_groups WHERE team_id=? AND chat_id=?").get(teamId, chatId);
    if (!linked) throw new WebhookError(409, "The Telegram group is no longer linked");
    db.prepare("INSERT OR IGNORE INTO report_ledger VALUES(?,?,?,?,?,'run finished',?,?,1)")
      .run(request, name, teamId, root, command.text, Date.now(), chatId);
    const original = db.prepare("SELECT answer FROM report_ledger WHERE request=?").get(request)!;
    if (original.answer !== command.text) throw new WebhookError(409, "This event already has a different report. Check its status.");
    // The outbox keeps any previously accepted parts, including those with uncertain delivery.
    await sendRunAnswer(request, false);
  }
  const parts = outbox.prepare("SELECT state,json_extract(record,'$.receiptId') receipt FROM assistant_team_outbox WHERE team_id=? AND root_id=? ORDER BY rowid").all(teamId, root);
  const receipts = parts.flatMap(part => typeof part.receipt === "number" && part.state === "sent" ? [part.receipt] : []);
  if (!parts.length) {
    const saved = db.prepare("SELECT 1 FROM report_ledger WHERE request=?").get(request);
    return { state: saved ? "pending" : "absent", receipts };
  }
  const firstMissing = parts.find(part => part.state !== "sent" || !part.receipt);
  if (!firstMissing) return { state: "confirmed", receipts };
  return { state: firstMissing.state === "sent" ? "uncertain" : String(firstMissing.state), receipts };
}

export async function sendRunAnswer(request: string, plain = true) {
  const db = await reportsDatabase();
  const row = db.prepare("SELECT * FROM report_ledger WHERE request=?").get(request);
  if (!row?.answer) return;
  const teamId = String(row.team), text = String(row.answer);
  const {getTeam,teamCoordinator} = await import("../assistant-teams/store.js");
  const {requireTeamExecution} = await import("../assistant-teams/access.js");
  const {telegramDatabase,teamDefaultChat} = await import("../assistant-teams/telegram-store.js");
  const {deliveryDatabase,enqueueTeamOutput,deliverTeamOutbox,noticeSubject} = await import("../assistant-teams/delivery.js");
  const team = await getTeam(teamId);
  await requireTeamExecution(teamId,team.executorAccountId);
  const role = await teamCoordinator(team) ?? "chief";
  const selected = row.chat || await teamDefaultChat(teamId);
  const groups = (await telegramDatabase()).prepare("SELECT chat_id FROM assistant_team_telegram_groups WHERE team_id=?").all(teamId);
  const out = await deliveryDatabase();
  const rootId = String(row.root ?? "report-"+request);
  db.prepare("UPDATE report_ledger SET root=?,direct=1 WHERE request=?").run(rootId,request);
  for (const group of groups) {
    if (selected && selected !== group.chat_id) continue;
    const chatId = String(group.chat_id), id = rootId+":direct:"+chatId;
    enqueueTeamOutput(out,{id,rootId,teamId,chatId,text,kind:"notice",plain,role,requestedBy:team.executorAccountId,
      assignmentId:null,subjectId:noticeSubject(out,teamId,id,chatId,text),threadId:null,replyTo:0});
  }
  await deliverTeamOutbox(teamId);
  updateReportProgress(db,request,rootId);
}

export function updateReportProgress(db:Awaited<ReturnType<typeof reportsDatabase>>,request:string,rootId:string){
  const parts=db.prepare("SELECT state,record FROM assistant_team_outbox WHERE root_id=? AND json_extract(record,'$.kind')='notice'").all(rootId);
  if (!parts.length) return;
  const confirmed=parts.every(part=>part.state==="sent" && JSON.parse(String(part.record)).receiptId);
  if (confirmed || parts.some(part=>part.state!=="pending"))
    db.prepare("UPDATE report_ledger SET step=? WHERE request=?").run(confirmed?"confirmed":"sent to chat",request);
}

/** Only runs finished under the current destination are eligible for startup handoff. */
export async function recoverReportHandoffs(){
  const db=await reportsDatabase();
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_executions'").get())return;
  const rows=db.prepare(`SELECT e.source_kind sourceKind,e.source_id sourceId,e.source_name sourceName,e.project_id projectId,
    e.request_id requestId,e.session_id sessionId,e.engine,e.status,e.error,e.finished_at finishedAt
    FROM automation_executions e JOIN automation_team_reports r ON e.source_kind=r.source_kind AND e.source_id=r.source_id
    LEFT JOIN report_ledger l ON l.request=e.request_id
    WHERE r.on_request=0 AND e.finished_at>=r.enabled_at AND (l.request IS NULL OR l.step='run finished')`).all() as unknown as (EndedAutomationExecution & {finishedAt:string})[];
  for(const ended of rows) {
    try{await reportEndedRun(ended);}
    catch(error){console.error("Report handoff failed",ended.requestId,error);}
    db.prepare("UPDATE report_ledger SET finished=? WHERE request=?").run(Date.parse(ended.finishedAt),ended.requestId);
  }
}

onAutomationExecutionEnded(ended => {
  void reportEndedRun(ended).catch(error => console.warn(`The run of "${ended.sourceName}" was not reported to its team:`, error instanceof Error ? error.message : error));
});
