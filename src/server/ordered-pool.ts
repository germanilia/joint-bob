import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { HarnessModelSettings, HarnessPrompt, HarnessSession } from "../harnesses/runtime.js";
import type { HarnessId } from "../types.js";
import { listHarnessModels } from "../harnesses.js";
import { nearestReasoning } from "./git-review-run.js";
import { withPoolProfile, type PoolProfileContext } from "../provider-profiles/context.js";
import { alertEpisode, limitUntil, modelResult, recordAttempt, reliabilityDatabase } from "../provider-profiles/pool-health.js";
import { canTryAnotherModel, classifyPoolAttemptFailure, PoolAttemptFailure } from "../provider-profiles/pool-execution.js";
import type { PreferredModel } from "../provider-profiles/preferred-models.js";
import { currentClaudeModel } from "../retired-models.js";
import type { RoutedPoolModel, TurnSubscriptionPool } from "./harness-chat.js";

export const modelEngine = (provider: string) => provider === "anthropic" ? "claude"
  : ["kiro","antigravity","claude","codex"].includes(provider) ? provider : "pi";

export function matches(member: PoolProfileContext, entry: PreferredModel) {
  return member.provider === "openai-codex" ? entry.provider === member.provider : member.provider === modelEngine(entry.provider);
}

export function markTool(request: string, tool: unknown) {
  if (["read","ls","grep","find","Read","Glob","Grep"].includes(String(tool))) return;
  reliabilityDatabase().prepare("INSERT INTO delivery_safety(request,effects) VALUES(?,1) ON CONFLICT(request) DO UPDATE SET effects=1").run(request);
}

export async function checkedPrompt(session: HarnessSession, input: HarnessPrompt, request: string, deferAcknowledgement = false) {
  const offset = session.messages.length;
  let text = "", tool = false, terminal: Error | undefined;
  let accepted = false, acknowledged = false, outputSeen = false;
  const acknowledge = () => {
    if (!accepted || acknowledged) return;
    acknowledged = true;
    input.onStarted?.();
  };
  const unsubscribe = session.subscribe(event => {
    if (deferAcknowledgement && (event.type === "thinkingDelta" || event.type === "textDelta" || event.type === "toolStart" || event.type === "assistantFinal")) {
      outputSeen = true;
      acknowledge();
    }
    if (event.type === "toolStart") { tool = true; markTool(request,event.toolName); }
    if (event.type === "textDelta") text += String(event.text ?? "");
    if (event.type === "assistantFinal" && typeof event.text === "string" && event.text.trim()) text = event.text;
    if (event.type === "error" || event.type === "interrupted") {
      const detail = event.error ?? event.message ?? event.type;
      const error = detail instanceof Error ? detail : new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
      if (!terminal || classifyPoolAttemptFailure(error,false)) terminal = error;
    }
  });
  try {
    // Some harnesses accept the prompt before its model is called. Commit that acknowledgement
    // on output, success, or an uncertain failure. A definite pre-output refusal can be retried.
    await session.prompt(deferAcknowledgement ? { ...input, onStarted: () => {
      accepted = true;
      if (outputSeen) acknowledge();
    } } : input);
    const errorMessage=session.messages.slice(offset).find(m=>m.isError && m.role==="assistant" && classifyPoolAttemptFailure(new Error(m.text),false));
    if(errorMessage) throw new Error(errorMessage.text);
    if (terminal) throw terminal;
    const messages = session.messages.slice(offset);
    const last = messages.at(-1);
    if (last?.isError) throw new Error(last.text);
    const answer=messages.filter(m=>m.role==="assistant"&&m.source!=="runtime"&&m.text.trim()).at(-1)?.text ?? text;
    if (answer.trim()) {
      const db=reliabilityDatabase();
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_team_reports'").get()
        && db.prepare("SELECT 1 FROM automation_executions e JOIN automation_team_reports r ON e.source_id=r.source_id AND e.source_kind=r.source_kind WHERE e.request_id=?").get(request))
        db.prepare("INSERT OR REPLACE INTO delivery_answers VALUES(?,?)").run(request,answer);
    }
    if (!tool && !answer.trim())
      throw new PoolAttemptFailure("empty",false,"Empty assistant answer");
    acknowledge();
  } catch (error) {
    const started = outputSeen || tool || Boolean(text.trim()) || session.messages.slice(offset).some(m =>
      m.role==="assistant" && !m.isError && m.source!=="runtime" && m.text.trim());
    const failure = classifyPoolAttemptFailure(error, started) ?? (terminal && !started ? new PoolAttemptFailure("other", false, terminal.message) : undefined);
    if (!canTryAnotherModel(failure)) acknowledge();
    throw classifyPoolAttemptFailure(failure, acknowledged) ?? failure ?? error;
  } finally { unsubscribe(); }
}

export async function fixedPrompt(session:HarnessSession,input:HarnessPrompt,request:string,signal?:AbortSignal, automatic?: { tryNextModel: boolean }) {
  const {provider,modelId}=session.settings();
  const entry={provider,modelId};
  const log=(reason:string)=>recordAttempt(request,"Fixed","",entry,reason,[entry]);
  for (let retry=0;;retry++) {
    signal?.throwIfAborted();
    const checkpoint=await session.checkpointPoolAttempt?.();
    try {
      log(retry ? "retry "+retry : "started");
      await checkedPrompt(session, input, request, Boolean(automatic));
      log("success");
      return;
    } catch (error) {
      const failure=classifyPoolAttemptFailure(error,false);
      log(failure?.reason ?? "failed");
      if (!failure || failure.started) throw failure ?? error;
      if (session.restorePoolAttempt && session.checkpointPoolAttempt) await session.restorePoolAttempt(checkpoint);
      if (automatic?.tryNextModel || failure.reason!=="rate" || retry>=3) throw error;
      await rateBackoff(retry,signal);
    }
  }
}

function rateBackoff(retry:number,signal?:AbortSignal) {
  return delay([20000,60000,180000][retry]*(0.9+Math.random()*0.2),undefined,{signal});
}

interface Options {
  catalog?: (engine:string)=>Promise<Array<{provider:string; id:string; thinkingLevels:string[]; resolvedModelId?:string}>>;
  request?: string;
  report?: boolean;
  signal?: AbortSignal;
  change?: (engine: string) => Promise<{session: HarnessSession; context: string}>;
  piModels: (member: PoolProfileContext) => Promise<Set<string> | undefined>;
  continuation: string;
  announce: (member: PoolProfileContext) => void;
}

async function memberModels(member: PoolProfileContext, engine: ReturnType<typeof modelEngine>, options: Options) {
  if (options.catalog) return options.catalog(engine);
  if (!member.profile) return listHarnessModels(engine);
  const {profileModels} = await import("./automation-model-catalog.js");
  return profileModels(member.profile);
}

async function findMemberModel(member: PoolProfileContext, entry: PreferredModel, target: HarnessId, options: Options) {
  const offered = await memberModels(member, target, options);
  if (!offered.length) throw new PoolAttemptFailure("auth",false,"No signed-in models for this profile");
  const usable = (m: {provider: string}) => m.provider===entry.provider || entry.provider==="pi" || target==="claude" || target==="codex";
  // "default" is the agent's own default, which Codex takes as the first model it offers (codex/runtime.ts),
  // not a model a profile lists. Matched by name it was "unavailable", and the turn went to the next agent.
  // fix: a Codex turn on the Personal pool skipped its signed-in Codex member for Antigravity (HomeMac, 2026-12-14).
  // The Claude CLI lists aliases ("opus") that resolve to a pinned id ("claude-opus-5-5"). A turn on the pinned id
  // matched no listed model, so every Claude member was "unavailable"; the member now runs the pinned id it resolves to.
  // fix: an Opus 5.5 turn on sela-pool failed on all three Claude profiles (Mac, 2026-12-14).
  const pinned = target==="claude" ? offered.find(m => "resolvedModelId" in m && m.resolvedModelId===entry.modelId) : undefined;
  return offered.find(m => m.id===entry.modelId && usable(m)) ?? (pinned && {...pinned,id:entry.modelId})
    ?? (entry.modelId==="default" ? offered.find(usable) : undefined);
}

export async function runOrderedPool(session: HarnessSession, pool: TurnSubscriptionPool, initial: HarnessModelSettings, input: HarnessPrompt, options: Options) {
  const request = options.request ?? randomUUID();
  // A pool saved on a retired Claude release ("claude-opus-5-5") tries the family's current model, once.
  const choices = (pool.preferredModels ?? []).map(model => model.provider === "claude" ? { ...model, modelId: currentClaudeModel(model.modelId) } : model)
    .filter((model, index, all) => all.findIndex(other => other.provider === model.provider && other.modelId === model.modelId) === index);
  const current = {provider:pool.harnessId==="codex"?"codex":initial.provider,modelId:initial.modelId};
  const startsWithCurrent = !choices.length || Object.keys(pool.fallbackModels).length > 0;
  const order: Array<PreferredModel | RoutedPoolModel> = pool.routedModels ?? (startsWithCurrent
    ? [current, ...choices.filter(model => model.provider !== current.provider || model.modelId !== current.modelId)]
    : [...choices]);
  if (!pool.routedModels && startsWithCurrent) {
    for (const member of pool.candidates) {
      if (order.some(entry => matches(member,entry))) continue;
      const engine = modelEngine(member.provider);
      const models = await withPoolProfile(member, () => memberModels(member,engine,options)).catch(error => {
        modelResult(member,current,"unavailable",String(error));
        return [];
      });
      const model = models.find(m => member.provider==="codex" || matches(member,{provider:m.provider,modelId:m.id}));
      if (model) order.push({provider:member.provider==="codex"?"codex":model.provider,modelId:model.id});
    }
  }
  const preferences = order.map(({ provider, modelId, reasoning }) => ({ provider, modelId, reasoning }));
  let engine = pool.harnessId, context = "", continuing = false;
  let failure: PoolAttemptFailure | undefined;
  const limits = new Map<string,string>();
  let winner = "none";
  let emptyReport: PoolAttemptFailure | undefined;
  const skip = new Set<string>();
  try {
    for (const entry of order) {
      const route = "harnessId" in entry ? entry : undefined;
      const members = route?.candidates ?? pool.candidates.filter(m => matches(m,entry));
      const log = (label: string, reason: string) => recordAttempt(request,pool.name,label,entry,reason,preferences);
      if (!members.length) log("","no member");
      for (const member of members) {
        if (skip.has(member.profileId)) { log(member.label,"unavailable"); continue; }
        if (limitUntil(member.profileId,entry)>Date.now()) {
          log(member.label,"limited");
          failure ??= new PoolAttemptFailure("quota",false,"Pool usage limit reached");
          continue;
        }
        const target = route?.harnessId ?? modelEngine(entry.provider);
        if (target !== engine && (!options.change || continuing && !options.request)) { log(member.label,"unsupported harness"); continue; }
        for (let retry=0; ; retry++) {
          options.signal?.throwIfAborted();
          let restore: (()=>Promise<void>) | undefined;
          try {
            await withPoolProfile(member,async()=>{
              const keys = member.profile ? undefined : await options.piModels(member);
              const model = route?.model ?? await findMemberModel(member, entry, target, options);
              if (!model || keys && !keys.has(model.provider+"/"+model.id))
                throw new PoolAttemptFailure("unavailable",false,"Model unavailable in this profile");
              if (target !== engine) {
                const next = await options.change!(target);
                session = next.session; context = next.context; engine = target;
              }
              const checkpoint = await session.checkpointPoolAttempt?.();
              if (session.restorePoolAttempt && session.checkpointPoolAttempt) restore = () => session.restorePoolAttempt!(checkpoint);
              // Tool names belong to a harness. The responder applies its tools-off policy when opening the new session.
              const enabledTools = options.request || engine !== pool.harnessId ? session.settings().enabledTools : initial.enabledTools;
              await session.configure({...initial,enabledTools,provider:model.provider,modelId:model.id,reasoning:nearestReasoning(model.thinkingLevels,route?.thinkingLevel ?? entry.reasoning ?? initial.reasoning)});
              await session.preflight();
              options.signal?.throwIfAborted();
              options.announce(member);
              log(member.label,retry ? "retry "+retry : "started");
              await checkedPrompt(session,{...input,text:context+(continuing ? options.continuation : input.text),images:continuing ? undefined : input.images},request);
            });
            winner = entry.provider+"/"+entry.modelId;
            log(member.label,"success");
            modelResult(member,entry,"success","");
            const preferred = order[0].provider+"/"+order[0].modelId;
            alertEpisode("failover:"+pool.id+":"+preferred,winner!==preferred,
              (winner===preferred ? "Restored "+winner : preferred+" → "+winner)+" at "+new Date().toISOString());
            return;
          } catch (error) {
            const cause = classifyPoolAttemptFailure(error,false);
            if (!cause || cause.reason==="other" || cause.reason==="model" && cause.started) {
              log(member.label,"failed");
              throw error;
            }
            failure = cause;
            log(member.label,cause.reason);
            if (cause.started) continuing = true;
            else if (restore) await restore();
            if (cause.reason==="rate" && retry<3) {
              await rateBackoff(retry,options.signal);
              continue;
            }
            if (cause.reason==="auth" || cause.reason==="unavailable" && !cause.message.startsWith("Model unavailable")) skip.add(member.profileId);
            if (cause.message==="Model unavailable in this profile") break;
            const until = modelResult(member,entry,cause.reason,cause.message);
            if (emptyReport && !cause.started && cause.reason!=="unavailable" && cause.reason!=="auth") throw emptyReport;
            if (options.report && cause.reason==="empty") emptyReport = cause;
            if (cause.reason==="quota") limits.set(JSON.stringify([member.profileId,entry.provider,entry.modelId]),
              entry.provider+"/"+entry.modelId+" limited until "+new Date(until).toISOString());
            break;
          }
        }
      }
    }
    if (emptyReport && !continuing) throw emptyReport;
    if (failure && continuing) throw classifyPoolAttemptFailure(failure,true);
    throw failure ?? new PoolAttemptFailure("unavailable",false,"No eligible pool model");
  } finally {
    for (const [key,message] of limits) alertEpisode("limit:"+key,true,message+" · replacement "+winner);
  }
}

export async function retryDelivery(request:string, automation:boolean, team:boolean, run:()=>Promise<void>, stopped:()=>boolean) {
  for (;;) {
    try { await run(); return; }
    catch (error) {
      const failure = classifyPoolAttemptFailure(error,false);
      if (stopped() || !failure || failure.started || failure.reason==="model" || team && failure.reason==="empty"
        || automation && !["quota","rate","empty"].includes(failure.reason)) throw error;
      const db = reliabilityDatabase();
      db.prepare("INSERT OR IGNORE INTO delivery_safety(request) VALUES(?)").run(request);
      if (!db.prepare("UPDATE delivery_safety SET retries=retries+1 WHERE request=? AND effects=0 AND retries<?")
        .run(request,automation ? 2 : 1).changes) throw error;
      await delay(1000);
      if (stopped()) throw error;
    }
  }
}
