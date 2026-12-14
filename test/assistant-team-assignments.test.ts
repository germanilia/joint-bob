import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createLocalUser } from '../src/auth.js';
import { fixture } from './assistant-team-fixture.js';
import { addClusterLocalMember, removeClusterLocalMember } from '../src/cluster-accounts.js';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { acceptTeamAssignment, routeTeamAssignment, recoverTeamWork, publishTeamResult, createTeamInquiry, confirmTeamInquiry, consumeTeamConfirmation, delegateTeamAssignment, assignmentDatabase, readTeamWork, teamDispatchActive } from '../src/assistant-teams/assignments.js';
import { deliverTeamOutbox, listTeamOutbox } from '../src/assistant-teams/delivery.js';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { beginPersonalAssistantTurn, finishPersonalAssistantTurn } from '../src/personal-assistants.js';
import { listTeamTools, callTeamTool } from '../src/assistant-teams/tools.js';
import { promptStarted, promptEnded } from '../src/assistant-collaboration/bridge-tools.js';
import { saveSecretAccount } from '../src/secrets.js';
import { systemAiDefaults } from '../src/system-ai-config.js';
import { save, settingsDatabase } from '../src/settings-store.js';
import { getClusterNode } from '../src/cluster.js';
import { setClusterAgentPolicy } from '../src/cluster-agent-policy.js';
import { agentPolicyBodySchema } from '../src/relay/resource-policy.js';
import { watchStatements } from '../src/sqlite-statements.js';

test('team recovery does not scan earlier assignments for each completed request', async () => {
 const f=await fixture();
 await assignmentDatabase();
 const insertAssignment=f.db.prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)');
 const insertWork=f.db.prepare('INSERT INTO assistant_team_work VALUES(?,?,?)');
 const rootId=randomUUID();
 for(let i=0;i<30;i++){
  const id=randomUUID();
  insertAssignment.run(id,f.team.id,id,JSON.stringify({id,teamId:f.team.id,rootId,role:'qa',subjectId:'same-topic',parentId:rootId,state:'completed',requestId:id,requestedBy:f.member.accountId,sourceMessageId:rootId,destination:{kind:'bob',parentAssignmentId:rootId}}));
  insertWork.run(id,'done',JSON.stringify({assignmentId:id,phase:'done',message:'fixture request',result:'fixture result',conversationId:null,consumed:true,reason:null}));
 }
 let workReads=0;
 const previous=watchStatements((_db,sql)=>{if(sql?.startsWith('SELECT phase,record FROM assistant_team_work WHERE assignment_id='))workReads++;});
 try{await recoverTeamWork(f.team.id);}finally{watchStatements(previous);}
 assert.ok(workReads<=30*4,`recovering 30 completed requests read ${workReads} work rows`);
});

test('durable acceptance, one acknowledgment, scoped final receipts and unknown delivery holds',async()=>{
 const f=await fixture(); const original=globalThis.fetch; const sends:any[]=[]; let fail=false;
 // Opt out of default cluster Guardian so background dispatch does not race with simulated turn recovery below.
 setClusterAgentPolicy(f.db,(await getClusterNode()).id,f.team.clusterId,{policy:agentPolicyBodySchema.parse({guardian:null}),sourceRelayNodeId:null},1);
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(String(init?.body)); sends.push(body); if(fail)throw new Error('timeout after send'); return Response.json({ok:true,result:{message_id:1000+sends.length}});};
 try {
 const source=await f.message('/qa /product inspect',{message_thread_id:23});
 const assignments=await acceptTeamAssignment(f.member,source,['qa','product'],null);
 assert.equal(assignments.length,2); assert.equal(sends.length,0,'accept commits before any send');
 assert.deepEqual(await acceptTeamAssignment(f.member,source,['qa','product'],null),assignments);
 await deliverTeamOutbox(f.team.id); assert.equal(sends.length,1); assert.deepEqual(sends[0].reaction,[{type:'emoji',emoji:'👀'}],'the request is marked as seen, not answered with a message'); assert.equal(sends[0].message_id,source.telegramMessageId);
 for(const assignment of assignments) await routeTeamAssignment(assignment.id,{kind:'new'});
 assert.equal((await getTeamAssignment(assignments[0].id))!.subjectId,(await getTeamAssignment(assignments[1].id))!.subjectId);
 // Simulate crash after the runtime persisted its confirmed receipt, before the assignment callback.
 for(const originalAssignment of assignments){
 const a=(await getTeamAssignment(originalAssignment.id))!;
 const resolved=await teamAssignmentDestination(a);
 await beginPersonalAssistantTurn(f.team.executorAccountId,resolved.profile.id,a.requestId,`pi:${resolved.destination.sessionId}`,'fixture','assistant');
 await finishPersonalAssistantTurn(f.team.executorAccountId,resolved.profile.id,a.requestId,`${a.role} result`);
 f.db.prepare('UPDATE assistant_team_work SET phase=? WHERE assignment_id=?').run('dispatched',a.id);
 }
 await f.message('yes',{message_thread_id:99});
 await recoverTeamWork(f.team.id);
 // Direct specialist work queues an immediate coordinator review before group publication.
 const reviewAssignment=(f.db.prepare('SELECT record FROM assistant_team_assignments WHERE team_id=?').all(f.team.id) as Array<{record:string}>)
  .map(r=>JSON.parse(r.record)).find(a=>a.rootId===assignments[0].rootId&&a.role==='bob')!;
 assert.ok(reviewAssignment,'coordinator review assignment queued for direct specialist work');
 // Wait for background readiness check (blocked by Guardian=null above) to finish executing before simulating crash recovery.
 for(let i=0;i<100;i++){const w=(await readTeamWork(f.team.id)).find(item=>item.assignmentId===reviewAssignment.id);if(w?.phase==='held'&&!teamDispatchActive(reviewAssignment.id))break;await new Promise(r=>setTimeout(r,10));}
 const activeReview={...(await getTeamAssignment(reviewAssignment.id))!,state:'running' as const};
 f.db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify(activeReview),activeReview.id);
 const reviewDest=await teamAssignmentDestination(activeReview);
 await beginPersonalAssistantTurn(f.team.executorAccountId,reviewDest.profile.id,activeReview.requestId,`pi:${reviewDest.destination.sessionId}`,'review','assistant');
 await finishPersonalAssistantTurn(f.team.executorAccountId,reviewDest.profile.id,activeReview.requestId,'Reviewed qa and product results');
 f.db.prepare('UPDATE assistant_team_work SET phase=? WHERE assignment_id=?').run('dispatched',activeReview.id);
 await recoverTeamWork(f.team.id);
 const sendCountAfterReview=sends.length;
 const originalReplies=sends.filter(send=>send.message_thread_id===23);
 assert.ok(originalReplies.some(send=>/bob: Reviewed qa and product results/i.test(send.text)));
 const clarification=sends.find(send=>send.message_thread_id===99);assert.match(clarification.text,/reply.*question/i);
 for(const send of originalReplies){assert.equal(send.chat_id,'-1');assert.equal(send.reply_parameters.message_id,source.telegramMessageId);}
 await recoverTeamWork(f.team.id);assert.equal(sends.length,sendCountAfterReview);
 assert.ok((await listTeamOutbox(f.team.id)).every(row=>row.state==='sent'&&(row.kind==='ack'||row.receiptId!>0)));
 const [finalInitial]=await acceptTeamAssignment(f.member,await f.message('/bob final timeout'),['bob'],null);
 await deliverTeamOutbox(f.team.id);await routeTeamAssignment(finalInitial.id,{kind:'new'});
 const finalAssignment=(await getTeamAssignment(finalInitial.id))!,finalDestination=await teamAssignmentDestination(finalAssignment);
 await beginPersonalAssistantTurn(f.team.executorAccountId,finalDestination.profile.id,finalAssignment.requestId,`pi:${finalDestination.destination.sessionId}`,'fixture final','assistant');
 const finalText='final stored result '.repeat(400);
 await finishPersonalAssistantTurn(f.team.executorAccountId,finalDestination.profile.id,finalAssignment.requestId,finalText);
 f.db.prepare('UPDATE assistant_team_work SET phase=? WHERE assignment_id=?').run('dispatched',finalAssignment.id);
 fail=true;await recoverTeamWork(f.team.id);fail=false;
 const failedFinal=(await listTeamOutbox(f.team.id)).find(row=>row.assignmentId===finalAssignment.id&&row.kind==='result')!;
 assert.equal(failedFinal.state,'uncertain');
 const sendsAfterFail=sends.length;
 await recoverTeamWork(f.team.id);assert.equal(sends.length,sendsAfterFail,'unknown final is not resent or rerun');
 assert.equal((await readTeamWork(f.team.id)).find(w=>w.assignmentId===finalAssignment.id)!.result,finalText);
 const uncertain=await acceptTeamAssignment(f.member,await f.message('/bob timeout'),['bob'],null);fail=true;
 await deliverTeamOutbox(f.team.id);
 const lost=(await listTeamOutbox(f.team.id)).at(-1)!;
 assert.equal(lost.state,'rejected');assert.ok(lost.retryAt!>Date.now(),'a lost seen mark is tried again shortly: marking twice changes nothing');
 const sendsAfterLostAck=sends.length;
 fail=false;await publishTeamResult(uncertain[0].id);assert.equal(sends.length,sendsAfterLostAck,'the answer waits for the mark');
 f.db.prepare('UPDATE assistant_team_outbox SET record=? WHERE id=?').run(JSON.stringify({...lost,retryAt:Date.now()-1}),lost.id);
 await deliverTeamOutbox(f.team.id);
 assert.equal((await listTeamOutbox(f.team.id)).find(row=>row.id===lost.id)!.state,'sent');
 assert.deepEqual(sends[sendsAfterLostAck].reaction,[{type:'emoji',emoji:'👀'}]);
 }finally{globalThis.fetch=original;}
});

test('exact inquiry reply and current membership; delegated receipts are internal and durable',async()=>{
 const f=await fixture();const original=globalThis.fetch;let sends=0;
 globalThis.fetch=async()=>Response.json({ok:true,result:{message_id:2000+ ++sends}});
 try{
 const source=await f.message('Could investigate');const inquiry=await createTeamInquiry(f.member,source,['bob'],{kind:'new'});
 await deliverTeamOutbox(f.team.id);assert.equal(sends,1);
 const unrelated=await f.message('yes');
 assert.equal(await consumeTeamConfirmation(unrelated),false);
 assert.equal(await consumeTeamConfirmation({...unrelated,replyToMessageId:2001}),false,'caller-shaped reply metadata cannot approve a question');
 assert.equal((await readTeamWork(f.team.id)).length,0);
 assert.equal(await consumeTeamConfirmation(await f.message('yes',{reply_to_message:{message_id:2001}})),true);
 await confirmTeamInquiry(f.member,inquiry.id,'confirm');const work=await readTeamWork(f.team.id);assert.equal(work.length,1);
 const parent=(await getTeamAssignment(work[0].assignmentId))!;
 // A server-issued running turn, not an arbitrary persisted assignment, grants delegation.
 const resolved=await teamAssignmentDestination(parent);
 await beginPersonalAssistantTurn(f.team.executorAccountId,resolved.profile.id,parent.requestId,`pi:${resolved.destination.sessionId}`,'fixture','assistant');
 promptStarted(f.team.projectId,resolved.destination.sessionId,parent.requestId);
 const identity={account:{accountId:f.member.accountId,username:f.member.username,role:null,homeNodeId:f.member.homeNodeId,isRemoteLogin:false},projectId:f.team.projectId,conversationId:resolved.destination.sessionId,engine:'pi' as const};
 assert.deepEqual((await listTeamTools(identity)).map(t=>t.name),['team_list_agents','team_inspect_agent','team_node_catalog','team_list_proposals','team_delegate','team_list_subteams','team_delegate_subteam','team_subteam_memory','team_read_assignment','team_propose_changes','team_decide_automation','team_telegram_groups','team_telegram_post','team_report_back_link','team_list_automations','team_propose_automation','team_request_access','team_memory_read','team_memory_list','team_memory_write','team_memory_note_add','team_memory_note_drop','team_memory_delete']);
 // A pool can hand this live turn to another harness (Pi out of quota, so Antigravity): that session's token names the
 // new engine while the turn keeps the topic it started in, and the chief must keep its team tools there too.
 assert.deepEqual((await listTeamTools({...identity,engine:'antigravity' as const})).map(t=>t.name),(await listTeamTools(identity)).map(t=>t.name),'a turn handed to another harness keeps its team tools');
 const child=await delegateTeamAssignment(parent.id,'qa','Check it');
 assert.deepEqual(await delegateTeamAssignment(parent.id,'qa','Check it'),child);
 assert.equal(child.destination.kind,'bob');assert.match((await readTeamWork(f.team.id)).find(w=>w.assignmentId===child.id)!.message,/INTERNAL ONLY/);
 await assert.rejects(delegateTeamAssignment(child.id,'support','loop'),/Bob|live/i);
 for(let i=1;i<10;i++)await delegateTeamAssignment(parent.id,'qa',`Explicit continuation ${i}`);
 await assert.rejects(delegateTeamAssignment(parent.id,'qa','eleventh'),/Ten delegated/);
 assert.equal((await readTeamWork(f.team.id)).length,11);
 promptEnded(f.team.projectId,resolved.destination.sessionId,parent.requestId);
 assert.deepEqual(await listTeamTools(identity),[],'a stale running receipt alone never grants live tools');
 assert.equal((await callTeamTool(identity,'team_delegate',{role:'qa',message:'nonlive'})).isError,true);
 await assert.rejects(delegateTeamAssignment(parent.id,'qa','after turn'),/live/i);
 await publishTeamResult(child.id);assert.equal(sends,1,'child cannot send');
 const next=await createTeamInquiry(f.member,await f.message('second inquiry'),['bob'],{kind:'new'});
 const other=createLocalUser({username:'remainingmember',email:'remaining@example.test'}).user;
 addClusterLocalMember(f.db,f.team.clusterId,other.accountId);
 removeClusterLocalMember(f.db,f.team.clusterId,f.member.accountId);
 await assert.rejects(confirmTeamInquiry(f.member,next.id,'confirm'),/member/i);
 assert.equal((await assignmentDatabase()).prepare('SELECT state FROM assistant_team_inquiries WHERE id=?').get(next.id)!.state,'pending');
 addClusterLocalMember(f.db,f.team.clusterId,f.member.accountId);
 }finally{globalThis.fetch=original;}
});

test('real classifier ordering and 90-percent inquiry dispatch nothing until its exact confirmation',async()=>{
 const f=await fixture(),original=globalThis.fetch;
 const secret=await saveSecretAccount({label:'synthetic central',provider:'typesafe',variables:[{name:'TYPESAFE_AI_API_KEY',kind:'value',value:'synthetic-key'}]});
 const config=systemAiDefaults();config.decision.typesafeAccountId=secret.id;save(settingsDatabase(),'systemAI',JSON.stringify(config));
 const order:string[]=[];let receipt=4000;let expectDirect=false;
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body));
  if(String(input).includes('/sendMessage')){order.push(body.text);return Response.json({ok:true,result:{message_id:++receipt}});}
  order.push('classifier');
  if(expectDirect){assert.ok((await readTeamWork(f.team.id)).length>=1);assert.match(order.at(-2)!,/Bob: accepted; queued/);assert.equal(body.questions.attention,undefined);}
  return Response.json({answers:Object.fromEntries(Object.keys(body.questions).map(name=>[name,{type:'choice',choice:name==='attention'?'act':name==='subject'?'new':'none',confidence:name==='attention'?.90:1}]))});
 };
 try{
  await f.message('Investigate the failing case');await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,0);
  const question=(await listTeamOutbox(f.team.id)).find(row=>row.kind==='inquiry')!;assert.equal(question.receiptId,4001);
  await f.message('yes');await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,0);
  await f.message('yes',{reply_to_message:{message_id:question.receiptId}});await recoverTeamWork(f.team.id);
  assert.equal((await readTeamWork(f.team.id)).length,1);assert.ok((await getTeamAssignment((await readTeamWork(f.team.id))[0].assignmentId))!.subjectId);
  expectDirect=true;await f.message('/qa inspect directly');await recoverTeamWork(f.team.id);
  assert.equal((await readTeamWork(f.team.id)).length,2);
 }finally{globalThis.fetch=original;save(settingsDatabase(),'systemAI',JSON.stringify(systemAiDefaults()));}
});

test('crash claims, album consolidation, clarification, send uncertainty and removal are durable',async()=>{
 const f=await fixture();const original=globalThis.fetch;let sends=0;
 globalThis.fetch=async()=>Response.json({ok:true,result:{message_id:3000+ ++sends}});
 try {
  const source=await f.message('/qa recover claimed event');
  const db=await assignmentDatabase();
  const event=db.prepare('SELECT id FROM assistant_team_inbox WHERE message_id=?').get(source.id)!;
  db.prepare('INSERT INTO assistant_team_inbox_claims VALUES(?,?,?)').run(event.id,f.team.id,'claimed');
  await recoverTeamWork(f.team.id);
  assert.equal((await readTeamWork(f.team.id)).length,1,'crash between inbox claim and accept is recovered');
  const recovered=(await readTeamWork(f.team.id))[0];assert.notEqual((await getTeamAssignment(recovered.assignmentId))!.state,'waiting_for_human','a call that names its member does not wait for the classifier');
  await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,1);
  await f.message('/qa album work',{media_group_id:'album-1'});await f.message('',{media_group_id:'album-1'});
  await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,2);
  await f.message('/qa late album component',{media_group_id:'album-1'});await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,2);
  await f.message('/unknown work');await f.message('/qa');await f.message('/qa /unknown work');
  await recoverTeamWork(f.team.id);assert.equal((await readTeamWork(f.team.id)).length,2,'unknown aliases and empty calls clarify without dispatch');
  const [a]=await acceptTeamAssignment(f.member,await f.message('/qa interrupted acknowledgment'),['qa'],null);
  const ack=(await listTeamOutbox(f.team.id)).find(r=>r.rootId===a.rootId&&r.kind==='ack')!;
  db.prepare("UPDATE assistant_team_outbox SET state='sending',record=? WHERE id=?").run(JSON.stringify({...ack,state:'sending'}),ack.id);
  const before=sends;await deliverTeamOutbox(f.team.id);await deliverTeamOutbox(f.team.id);
  assert.equal(sends,before);assert.equal((await listTeamOutbox(f.team.id)).find(r=>r.id===ack.id)!.state,'uncertain');
  const outsider=createLocalUser({username:`outside${randomUUID().slice(0,6)}`,email:'outside@example.test'}).user;
  addClusterLocalMember(f.db,f.team.clusterId,outsider.accountId);removeClusterLocalMember(f.db,f.team.clusterId,f.member.accountId);
  await recoverTeamWork(f.team.id);assert.equal((await getTeamAssignment(a.id))!.state,'cancelled');
 }finally{globalThis.fetch=original;}
});

test('a filed message stops asking which conversation it is for while it waits its turn',async()=>{
 const f=await fixture();
 const [a]=await acceptTeamAssignment(f.member,await f.message('/qa inspect'),['qa'],null);
 const reason=async()=>(await readTeamWork(f.team.id)).find(item=>item.assignmentId===a.id)!.reason;
 await routeTeamAssignment(a.id,{kind:'clarify'});
 assert.equal(await reason(),'subject_clarification');
 await routeTeamAssignment(a.id,{kind:'new'});
 assert.equal((await getTeamAssignment(a.id))!.state,'queued');
 assert.equal(await reason(),null);
});

test('long member results never stop the coordinator: they pass whole when they fit and are shortened to equal shares when they do not',async()=>{
 const {fitChildResults,CHILD_RESULTS_ROOM}=await import('../src/assistant-teams/assignments.js');
 // The 5 December evening briefing: four results of about 49,000 characters together were refused at 20,000.
 const briefing=[17399,23968,3969,3769].map((size,index)=>`member${index}:`+'x'.repeat(size));
 assert.deepEqual(fitChildResults(briefing),briefing);
 assert.ok(CHILD_RESULTS_ROOM>=briefing.join('').length);
 const fitted=fitChildResults(briefing,20_000);
 assert.equal(fitted[2],briefing[2]);assert.equal(fitted[3],briefing[3]);
 for(const index of [0,1]){assert.ok(fitted[index].startsWith(briefing[index].slice(0,5_000)));assert.match(fitted[index],/\[shortened: this member's full result is in its conversation\]$/);}
 assert.ok(fitted.join('').length<20_000+200);
});

test('a formatted answer Telegram refuses goes out as readable plain text, not raw markdown',async()=>{
 const f=await fixture();const original=globalThis.fetch;const sends:any[]=[];
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(String(init?.body));sends.push(body);if(body.parse_mode==='HTML')return Response.json({ok:false,description:"Bad Request: can't parse entities"});return Response.json({ok:true,result:{message_id:1000+sends.length}});};
 try{
  const {deliveryDatabase,enqueueTeamOutput}=await import('../src/assistant-teams/delivery.js');
  enqueueTeamOutput(await deliveryDatabase(),{id:`${randomUUID()}:notice`,teamId:f.team.id,rootId:randomUUID(),kind:'notice',text:'**Done.**\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\\*provisional\\*',chatId:'-1',threadId:null,replyTo:0,requestedBy:f.member.accountId,role:'bob',subjectId:null});
  await deliverTeamOutbox(f.team.id);
  assert.equal(sends.length,2);
  assert.equal(sends[0].parse_mode,'HTML');
  assert.equal(sends[1].parse_mode,undefined);
  assert.match(sends[1].text,/Done\./);
  assert.doesNotMatch(sends[1].text,/\*\*|\|/);
  assert.match(sends[1].text,/\*provisional\*/);
 }finally{globalThis.fetch=original;}
});
