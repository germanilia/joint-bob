import { settingsDatabase } from "../settings-store.js";
import type { PreferredModel } from "./preferred-models.js";
import type { PoolProfileContext } from "./context.js";
import { resetTime, type PoolFailureReason } from "./pool-execution.js";

export function reliabilityDatabase() {
  const db = settingsDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS model_health (
    profile TEXT, provider TEXT, model TEXT, limited_until INTEGER, probe_at INTEGER, result TEXT,
    empty_count INTEGER, context TEXT, PRIMARY KEY(profile,provider,model));
    CREATE TABLE IF NOT EXISTS turn_attempts (
    id INTEGER PRIMARY KEY, request TEXT, pool TEXT, profile TEXT, provider TEXT, model TEXT, reason TEXT, at INTEGER, preferences TEXT);
    CREATE INDEX IF NOT EXISTS attempts_request ON turn_attempts(request);
    CREATE TABLE IF NOT EXISTS silent_answers(subject TEXT PRIMARY KEY, count INTEGER);
    CREATE TABLE IF NOT EXISTS attempt_targets(request TEXT PRIMARY KEY, project TEXT, conversation TEXT, assistant TEXT);
    CREATE INDEX IF NOT EXISTS attempt_conversation ON attempt_targets(project,conversation);
    CREATE TABLE IF NOT EXISTS delivery_alerts (subject TEXT PRIMARY KEY, opened INTEGER, message TEXT, resolved INTEGER);
    CREATE TABLE IF NOT EXISTS alert_outbox (id INTEGER PRIMARY KEY, message TEXT, created INTEGER, channel TEXT, status TEXT);
    CREATE TABLE IF NOT EXISTS alert_options (id INTEGER PRIMARY KEY, options TEXT);
    CREATE TABLE IF NOT EXISTS delivery_answers (request TEXT PRIMARY KEY,answer TEXT);
    CREATE TABLE IF NOT EXISTS delivery_safety (request TEXT PRIMARY KEY, retries INTEGER DEFAULT 0, effects INTEGER DEFAULT 0);`);
  return db;
}

export interface AlertOptions { inApp: boolean; teamId?: string; chatId?: string; serviceId?: string; topic?: string; cooldown: number; probeMinutes: number }
export function alertOptions(): AlertOptions {
  const row = reliabilityDatabase().prepare("SELECT options FROM alert_options WHERE id=1").get();
  return row ? JSON.parse(String(row.options)) : {inApp:true, cooldown:60, probeMinutes:10};
}

export function alertEpisode(subject: string, active: boolean, message: string) {
  const db = reliabilityDatabase();
  const now = Date.now();
  const changed = active
    ? db.prepare(`INSERT INTO delivery_alerts VALUES(?,?,?,NULL) ON CONFLICT(subject) DO UPDATE SET
      opened=excluded.opened,message=excluded.message,resolved=NULL WHERE resolved IS NOT NULL`).run(subject,now,message)
    : db.prepare("UPDATE delivery_alerts SET resolved=? WHERE subject=? AND resolved IS NULL").run(now,subject);
  if (!changed.changes) return;
  const config = alertOptions();
  for (const channel of [config.topic && "ntfy", config.chatId && "telegram", config.inApp && "app"]) {
    if (channel) db.prepare("INSERT INTO alert_outbox(message,created,channel,status) VALUES(?,?,?,?)")
      .run(active ? message : "Resolved: " + message, now, channel, channel === "app" ? "sent" : "pending");
  }
}

export function profileHealth(profile: string) {
  return reliabilityDatabase().prepare("SELECT provider,model,limited_until AS limitedUntil,result,empty_count AS emptyCount FROM model_health WHERE profile=?").all(profile);
}

export function limitUntil(profile: string, entry: PreferredModel) {
  return Number(reliabilityDatabase().prepare("SELECT limited_until FROM model_health WHERE profile=? AND provider=? AND model=?")
    .get(profile,entry.provider,entry.modelId)?.limited_until ?? 0);
}

export function modelResult(member: PoolProfileContext, entry: PreferredModel, reason: PoolFailureReason | "success", message: string, probe = false) {
  const db = reliabilityDatabase(), config = alertOptions();
  const key = [member.profileId,entry.provider,entry.modelId] as const;
  const previous = db.prepare("SELECT * FROM model_health WHERE profile=? AND provider=? AND model=?").get(...key);
  const empty = reason === "empty" ? Number(previous?.empty_count ?? 0)+1 : reason === "success" ? 0 : Number(previous?.empty_count ?? 0);
  const now = Date.now(), reset = resetTime(message,entry.provider);
  const limited = reason === "quota" || empty >= 2;
  const until = reason === "success" ? 0 : probe ? Number(previous?.limited_until)
    : limited ? reset && reset > now ? reset : now + config.cooldown*60000 : Number(previous?.limited_until ?? 0);
  const {profileId,provider,label,poolId,clusterId,poolOwnerNodeId} = member;
  db.prepare("INSERT OR REPLACE INTO model_health VALUES(?,?,?,?,?,?,?,?)").run(...key,until,now+config.probeMinutes*60000,
    probe ? "Probe: "+reason : reason,empty,JSON.stringify({profileId,provider,label,poolId,clusterId,poolOwnerNodeId}));
  const name = entry.provider+"/"+entry.modelId, subject = JSON.stringify(key);
  alertEpisode("empty:"+subject,empty>=2,`${name} on ${label}: ${empty} consecutive empty answers`);
  if (reason === "success" || reason === "auth" || reason === "unavailable")
    alertEpisode("auth:"+subject,reason!=="success",`${name} on ${label}: ${reason}`);
  if (reason === "success") alertEpisode("limit:"+subject,false,name+" ready");
  return until;
}

export function recordAttempt(request: string, pool: string, profile: string, entry: PreferredModel, reason: string, preferences: PreferredModel[]) {
  const db = reliabilityDatabase();
  db.prepare("INSERT INTO turn_attempts(request,pool,profile,provider,model,reason,at,preferences) VALUES(?,?,?,?,?,?,?,?)")
    .run(request,pool,profile,entry.provider,entry.modelId,reason,Date.now(),JSON.stringify(preferences));
  if (reason !== "success" && reason !== "empty") return;
  const assistant = db.prepare("SELECT assistant FROM attempt_targets WHERE request=?").get(request)?.assistant;
  const model = entry.provider+"/"+entry.modelId;
  if (assistant) {
    const name = db.prepare("SELECT name FROM personal_assistants WHERE id=?").get(assistant)?.name;
    trackSilence("assistant:"+assistant, String(name ?? assistant)+" · "+model, reason);
  }
  if (pool==="Fixed") trackSilence("fixed:"+model,model,reason);
}

function trackSilence(subject:string, label:string, reason:string) {
  const db=reliabilityDatabase();
  const result=db.prepare(`INSERT INTO silent_answers VALUES(?,?) ON CONFLICT(subject) DO UPDATE SET
    count=CASE WHEN excluded.count=0 THEN 0 ELSE count+1 END RETURNING count`).get(subject,Number(reason==="empty"))!;
  alertEpisode(subject,Number(result.count)>=2,label+(reason==="empty" ? " · consecutive empty answers" : " answered"));
}
export function latestPoolAttempts(project:string, conversation:string) {
  const row = reliabilityDatabase().prepare(`SELECT t.request FROM attempt_targets t JOIN turn_attempts a ON a.request=t.request
    WHERE project=? AND conversation=? ORDER BY a.id DESC LIMIT 1`).get(project,conversation);
  return row ? turnAttempts(String(row.request)) : [];
}

export function turnAttempts(request: string) {
  return reliabilityDatabase().prepare("SELECT pool,profile,provider,model,reason,at,preferences FROM turn_attempts WHERE request=? ORDER BY id").all(request);
}
