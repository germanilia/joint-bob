import assert from "node:assert/strict";
import test from "node:test";
import { classifyPoolAttemptFailure, resetTime } from "../src/provider-profiles/pool-execution.js";
import { legacyModels, preferredModelsSchema } from "../src/provider-profiles/preferred-models.js";

test("quota beats HTTP 429, Beijing reset is absolute and request pressure is transient", () => {
  const reason = (message: string, code: number) => classifyPoolAttemptFailure(Object.assign(new Error(message), {status:429,code}), true)?.reason;
  assert.equal(reason("Usage limit reached for 5 hour",1308),"quota");
  assert.equal(reason("Rate limit reached for requests",1302),"rate");
  assert.equal(reason("monthly usage limit",1308),"quota");
  assert.equal(resetTime("Usage limit reached for 5 hour. Reset at 2026-12-13 16:00:00", "zai"), Date.parse("2026-12-13T08:00:00Z"));
  assert.equal(resetTime("Usage limit reached for 5 hour","zai"),undefined);
});
test("Z.ai weekly and monthly exhaustion is a subscription quota", () => {
  const message = '429: {"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-20 02:58:43"}';
  assert.equal(classifyPoolAttemptFailure(new Error(message), false)?.reason, "quota");
  assert.equal(resetTime(message, "zai"), Date.parse("2026-12-19T18:58:43Z"));
});

test("legacy choices preserve provider paths, explicit lists allow several models per provider",()=>{
  assert.deepEqual(legacyModels({pi:"zai/glm-5.4",claude:"opus"}),[{provider:"zai",modelId:"glm-5.4"},{provider:"claude",modelId:"opus"}]);
  assert.equal(preferredModelsSchema.parse([{provider:"zai",modelId:"a"},{provider:"zai",modelId:"b"}]).length,2);
  assert.throws(()=>preferredModelsSchema.parse([{provider:"",modelId:"a"}]));
});

import { alertEpisode, reliabilityDatabase, modelResult, limitUntil } from "../src/provider-profiles/pool-health.js";
import { inspectDeliveries } from "../src/server/delivery-watchers.js";
import { checkedPrompt, retryDelivery, markTool } from "../src/server/ordered-pool.js";
import type { HarnessSession, HarnessEvent } from "../src/harnesses/runtime.js";
import { ensureAutomationExecutionSchema } from "../src/automation-executions.js";

test("an episode opens and resolves only once, probes restore only the right profile",()=>{
  const db=reliabilityDatabase();
  const entry={provider:"zai",modelId:"a"};
  const member={profileId:"A",label:"A",provider:"pi" as const,poolId:"pool"};
  modelResult(member,entry,"quota","monthly usage limit");
  assert.ok(limitUntil("A",entry)>Date.now());
  assert.equal(limitUntil("B",entry),0);
  modelResult(member,entry,"success","",true);
  assert.equal(limitUntil("A",entry),0);
  for(const value of [true,true,false,false]) alertEpisode("episode",value,"test episode");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM alert_outbox WHERE message LIKE '%test episode%'").get()!.n,2);
});

test("watchers count consecutive failed deliveries and require every Telegram receipt",()=>{
  const db=reliabilityDatabase();
  ensureAutomationExecutionSchema(db);
  db.exec(`CREATE TABLE webhooks(id TEXT,name TEXT,enabled INTEGER);
    INSERT INTO webhooks VALUES('one','First',1),('two','Second',1);
    CREATE TABLE report_ledger(request TEXT PRIMARY KEY,automation TEXT,team TEXT,root TEXT,answer TEXT,step TEXT,finished INTEGER,chat TEXT,direct INTEGER);
    INSERT INTO report_ledger VALUES('r','First','team','root','answer','assistant answered',0,NULL,0);
    CREATE TABLE assistant_team_outbox(root_id TEXT,state TEXT,record TEXT);
    INSERT INTO assistant_team_outbox VALUES('root','sent','{"kind":"notice","receiptId":1}'),('root','uncertain','{"kind":"notice"}');`);
  const now=Date.now();
  for(let i=0;i<3;i++) db.prepare("INSERT INTO automation_executions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run("id"+i,"scheduled","one","First",null,"proj","node","pi","run"+i,null,"[]","failed","quota",new Date(now-i).toISOString(),null,new Date(now-i).toISOString());
  inspectDeliveries(now);
  inspectDeliveries(now);
  assert.equal(db.prepare("SELECT count(*) n FROM delivery_alerts WHERE subject LIKE 'watch:%' AND resolved IS NULL").get()!.n,2);
  db.exec(`UPDATE assistant_team_outbox SET state='sent',record='{"kind":"notice","receiptId":2}' WHERE state='uncertain';
    UPDATE automation_executions SET status='succeeded' WHERE id='id0'`);
  inspectDeliveries(now);
  assert.equal(db.prepare("SELECT step FROM report_ledger").get()!.step,"confirmed");
  assert.equal(db.prepare("SELECT count(*) n FROM delivery_alerts WHERE subject LIKE 'watch:%' AND resolved IS NULL").get()!.n,0);
});

test("whitespace fails, tool-only work succeeds, uncertain writes block replay",async()=>{
  let listener:(event:HarnessEvent)=>void;
  let event:HarnessEvent={type:"textDelta",text:"  "};
  const session={messages:[],subscribe:(fn:typeof listener)=>{listener=fn;return ()=>{};},prompt:async()=>listener(event)} as unknown as HarnessSession;
  await assert.rejects(checkedPrompt(session,{text:"x"},"empty"),/Empty/);
  event={type:"toolStart",toolName:"write"};
  await checkedPrompt(session,{text:"x"},"write");
  let calls=0;
  await assert.rejects(retryDelivery("write",true,false,async()=>{calls++;throw new Error("monthly usage limit");},()=>false));
  assert.equal(calls,1);
  markTool("read","read");
  assert.equal(reliabilityDatabase().prepare("SELECT effects FROM delivery_safety WHERE request='read'").get(),undefined);
});

import { runOrderedPool } from "../src/server/ordered-pool.js";
import { turnAttempts } from "../src/provider-profiles/pool-health.js";

test("a quota after a tool continues on Claude, then a new delivery skips the limited model", async () => {
  const inputs:string[] = [];
  const settings:string[] = [];
  function fake(limited:boolean) {
    let emit:(event:HarnessEvent)=>void;
    return {
      messages:[], settings:()=>({}),
      subscribe(fn:typeof emit) { emit=fn;return ()=>{}; },
      configure(value:{reasoning:string}) { settings.push(value.reasoning); },
      preflight() {},
      prompt(input:{text:string}) {
        inputs.push(input.text);
        if(limited) {
          emit({type:"toolStart",toolName:"write"});
          throw new Error("Usage limit reached for 5 hour");
        }
        emit({type:"assistantFinal",text:"ok"});
      }
    } as unknown as HarnessSession;
  }
  const preferredModels=[{provider:"zai",modelId:"glm"},{provider:"anthropic",modelId:"opus"}];
  const candidates=(["pi","claude"] as const).map(provider=>({provider,profileId:provider,label:provider,poolId:"test"}));
  for(const request of ["first","second"]) {
    await runOrderedPool(fake(true),{id:"test",name:"test",candidates,preferredModels,harnessId:"pi",fallbackModels:{},sameProviderOnly:false},
      {...preferredModels[0],reasoning:"medium"},{text:"original"},{
        request, continuation:"continue", announce:()=>{}, piModels:async()=>undefined,
        catalog:async()=>preferredModels.map(m=>({provider:m.provider,id:m.modelId,thinkingLevels:["low","high","max"]})),
        change:async engine=>{assert.equal(engine,"claude");return {session:fake(false),context:""};}
      });
  }
  assert.deepEqual(inputs,["original","continue","original"]);
  assert.deepEqual(settings,["high","high","high"]);
  assert.deepEqual(turnAttempts("second").map(r=>r.reason),["limited","started","success"]);
});

test("a turn on the agent's default model runs on that agent's member, not the next agent's", async () => {
  const configured:string[] = [];
  let emit:(event:HarnessEvent)=>void = ()=>{};
  const session = {
    messages:[], settings:()=>({}),
    subscribe(fn:typeof emit) { emit=fn; return ()=>{}; },
    configure(value:{provider:string;modelId:string}) { configured.push(value.provider+"/"+value.modelId); },
    preflight() {},
    prompt() { emit({type:"assistantFinal",text:"ok"}); },
  } as unknown as HarnessSession;
  const candidates=(["codex","antigravity"] as const).map(provider=>({provider,profileId:provider,label:provider,poolId:"personal"}));
  await runOrderedPool(session,{id:"personal",name:"Personal",candidates,preferredModels:[],harnessId:"codex",fallbackModels:{},sameProviderOnly:false},
    {provider:"codex",modelId:"default",reasoning:"medium"},{text:"hello"},{
      request:"codex-default", continuation:"continue", announce:()=>{}, piModels:async()=>undefined,
      catalog:async engine=>engine==="codex" ? [{provider:"codex",id:"gpt-6.3-astra",thinkingLevels:["medium"]}] : [{provider:"antigravity",id:"default",thinkingLevels:["medium"]}],
      change:async engine=>{throw new Error("switched to "+engine);},
    });
  assert.deepEqual(configured,["codex/gpt-6.3-astra"]);
  assert.deepEqual(turnAttempts("codex-default").map(r=>r.reason),["started","success"]);
});

test("a turn on a pinned Claude model runs on a member whose CLI lists only the alias", async () => {
  const configured:string[] = [];
  let emit:(event:HarnessEvent)=>void = ()=>{};
  const session = {
    messages:[], settings:()=>({}),
    subscribe(fn:typeof emit) { emit=fn; return ()=>{}; },
    configure(value:{provider:string;modelId:string}) { configured.push(value.provider+"/"+value.modelId); },
    preflight() {},
    prompt() { emit({type:"assistantFinal",text:"ok"}); },
  } as unknown as HarnessSession;
  const listed = [["default","claude-opus-5-6"],["opus","claude-opus-5-6"],["sonnet","claude-sonnet-5-6"]]
    .map(([id,resolvedModelId])=>({provider:"claude",id,resolvedModelId,thinkingLevels:["default","medium"]}));
  await runOrderedPool(session,{id:"sela",name:"sela-pool",candidates:[{provider:"claude",profileId:"sela",label:"claude - sela",poolId:"sela"}],
    preferredModels:[{provider:"claude",modelId:"claude-opus-5-6"}],harnessId:"claude",fallbackModels:{},sameProviderOnly:false},
    {provider:"claude",modelId:"claude-opus-5-6",reasoning:"medium"},{text:"hello"},{
      request:"claude-pinned", continuation:"continue", announce:()=>{}, piModels:async()=>undefined,
      catalog:async()=>listed,
    });
  assert.deepEqual(configured,["claude/claude-opus-5-6"]);
  assert.deepEqual(turnAttempts("claude-pinned").map(r=>r.reason),["started","success"]);
});

// fix: sela-pool kept claude-opus-5-5 as its preferred and fallback model after Opus 5.6 shipped (Mac, 2026-12-24).
test("a pool saved on a retired Claude release runs the family's current model, once", async () => {
  const configured:string[] = [];
  let emit:(event:HarnessEvent)=>void = ()=>{};
  const session = {
    messages:[], settings:()=>({}),
    subscribe(fn:typeof emit) { emit=fn; return ()=>{}; },
    configure(value:{provider:string;modelId:string}) { configured.push(value.provider+"/"+value.modelId); },
    preflight() {},
    prompt() { emit({type:"assistantFinal",text:"ok"}); },
  } as unknown as HarnessSession;
  const listed = [["default","claude-opus-5-6"],["opus","claude-opus-5-6"],["claude-opus-5-5","claude-opus-5-5"]]
    .map(([id,resolvedModelId])=>({provider:"claude",id,resolvedModelId,thinkingLevels:["default","medium"]}));
  await runOrderedPool(session,{id:"sela",name:"sela-pool",candidates:[{provider:"claude",profileId:"sela",label:"claude - sela",poolId:"sela"}],
    preferredModels:[{provider:"claude",modelId:"claude-opus-5-5"},{provider:"claude",modelId:"opus"}],harnessId:"claude",fallbackModels:{},sameProviderOnly:false},
    {provider:"claude",modelId:"opus",reasoning:"medium"},{text:"hello"},{
      request:"claude-retired", continuation:"continue", announce:()=>{}, piModels:async()=>undefined,
      catalog:async()=>listed,
    });
  assert.deepEqual(configured,["claude/opus"]);
  assert.deepEqual(JSON.parse(String(turnAttempts("claude-retired")[0]?.preferences)).map((entry:{modelId:string})=>entry.modelId),["opus"]);
});

test("retry budgets survive a new dispatch of the same delivery",async()=>{
  for(const automation of [true,false]){
    let attempts=0;
    const run=()=>retryDelivery("budget"+automation,automation,false,async()=>{attempts++;throw new Error("monthly usage limit");},()=>false);
    await assert.rejects(run());
    assert.equal(attempts,automation?3:2);
    await assert.rejects(run());
    assert.equal(attempts,automation?4:3);
  }
});

test("a background responder switching from Pi uses the destination harness's tool categories", async () => {
  for (const tools of [["terminal"], []]) {
    let emit: (event: HarnessEvent) => void;
    const destination = {
      messages: [], settings: () => ({ enabledTools: tools }),
      subscribe(fn: typeof emit) { emit = fn; return () => {}; },
      configure(value: { enabledTools: string[] }) { assert.deepEqual(value.enabledTools, tools); },
      preflight() {},
      prompt() { emit({ type: "assistantFinal", text: "ok" }); },
    } as unknown as HarnessSession;
    const member = { provider: "antigravity" as const, profileId: "responder", label: "AG", poolId: "auto" };
    await runOrderedPool({} as HarnessSession, {
      id: "auto", name: "Auto", candidates: [member], harnessId: "pi", fallbackModels: {}, sameProviderOnly: false,
      preferredModels: [{ provider: "antigravity", modelId: "gemini" }],
    }, { provider: "zai", modelId: "glm", reasoning: "medium", enabledTools: tools.length ? ["bash"] : [] }, { text: "Check" }, {
      continuation: "continue", announce: () => {}, piModels: async () => undefined,
      catalog: async () => [{ provider: "antigravity", id: "gemini", thinkingLevels: ["medium"] }],
      change: async () => ({ session: destination, context: "" }),
    });
  }
});
