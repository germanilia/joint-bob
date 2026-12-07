// "When a run ends, report it to a team": a scheduled task or webhook on this machine hands each finished run's answer to
// a team hosted here, whose Chief posts a short note to the team's Telegram group (assistant-teams/reports.ts).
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
  return db;
}

export interface AutomationTeamReport { teamId: string; chatId: string | null; instructions: string | null }

export async function automationTeamReport(kind: ReportedKind, automationId: string): Promise<AutomationTeamReport | null> {
  const row = (await reportsDatabase()).prepare("SELECT team_id teamId, chat_id chatId, instructions FROM automation_team_reports WHERE source_kind=? AND source_id=?").get(kind, automationId) as AutomationTeamReport | undefined;
  return row ?? null;
}

export async function setAutomationTeamReport(kind: ReportedKind, automationId: string, teamId: string | null, chatId: string | null = null, instructions: string | null = null): Promise<void> {
  const db = await reportsDatabase();
  if (teamId) db.prepare("INSERT OR REPLACE INTO automation_team_reports (source_kind, source_id, team_id, chat_id, instructions) VALUES(?,?,?,?,?)").run(kind, automationId, teamId, chatId, instructions);
  else db.prepare("DELETE FROM automation_team_reports WHERE source_kind=? AND source_id=?").run(kind, automationId);
}

/** The run's last answer, or why there is none. */
async function runAnswer(ended: EndedAutomationExecution): Promise<string> {
  if (ended.status !== "succeeded") return `The run ${ended.status}${ended.error ? `: ${ended.error}` : "."}`;
  if (!ended.sessionId || !ended.engine) return "The run finished without a conversation to read.";
  const project = await getProject(ended.projectId);
  if (!project) return "The run finished, but its project is gone.";
  const record = await getConversationRecord(ended.projectId, ended.engine, ended.sessionId);
  const { messages } = await loadConversationMessages(project, record?.conversationId ?? ended.sessionId);
  return [...messages].reverse().find(message => message.role === "assistant" && message.text.trim())?.text.trim() ?? "The run finished without an answer.";
}

export async function reportEndedRun(ended: EndedAutomationExecution): Promise<void> {
  const choice = await automationTeamReport(ended.sourceKind, ended.sourceId);
  if (!choice) return;
  const answer = await asNode(() => runAnswer(ended));
  const text = `The ${ended.sourceKind === "webhook" ? "webhook" : "scheduled task"} "${ended.sourceName}" finished (${ended.status}).\n\n${answer}`;
  await reportToTeam(choice.teamId, { text: text.slice(0, REPORT_MAX_CHARS), from: `automation "${ended.sourceName}"`, id: ended.requestId, ...(choice.chatId ? { chatId: choice.chatId } : {}), ...(choice.instructions ? { instructions: choice.instructions } : {}) });
}

onAutomationExecutionEnded(ended => {
  void reportEndedRun(ended).catch(error => console.warn(`The run of "${ended.sourceName}" was not reported to its team:`, error instanceof Error ? error.message : error));
});
