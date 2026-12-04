import assert from "node:assert/strict";
import {mkdtemp,mkdir,rm,writeFile,readFile,symlink} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import test from "node:test";
import type {FileSyncStatusAnswer} from "../src/file-sync/index.js";
import {api,freePort,seedDevEnvironment,signIn,startDevNode,stopDevNode,type SeededNode,type SignedIn} from "./dev-nodes.js";
import {signedNodeRequest} from './signed-node-request.js';
import { openNodeDatabase } from "../src/node-database.js";

async function eventually(check:()=>Promise<void>):Promise<void>{
 const deadline=Date.now()+90000;
 while(true){try{await check();return;}catch(error){if(Date.now()>deadline)throw error;}await new Promise(r=>setTimeout(r,200));}
}
// Every node runs built-in file sync and takes the projects shared with it over by itself.
const fileSyncEnvironment=async()=>({JOINT_BOB_FILE_SYNC:'1',JOINT_BOB_FILE_SYNC_SETTLE_MS:'1000',JOINT_BOB_FILE_SYNC_PORT:String(await freePort()),JOINT_BOB_FILE_SYNC_LISTEN:'127.0.0.1'});
/** The projects whose files this node's file sync exchanges with `peer`. */
async function projectsSyncedWith(node:SeededNode,session:SignedIn,peer:string):Promise<string[]>{
 const answer=await api<FileSyncStatusAnswer>(node,session,'GET','/file-sync/status');
 assert.equal(answer.status,200,JSON.stringify(answer.body));
 return [...new Set(answer.body.shares.filter(share=>share.peers.some(candidate=>candidate.peer===peer)).map(share=>share.projectId))].sort();
}
test("selected projects transfer only their files, transcripts and attached eligible secrets; deselection revokes",{timeout:300000},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"selected-runtime-"));
 const children:Awaited<ReturnType<typeof startDevNode>>[]=[];
 try{
  const a=await seedDevEnvironment(path.join(root,"a"),1),b=await seedDevEnvironment(path.join(root,"b"),1),left=a.nodes[0],right=b.nodes[0];
  // Independently seeded nodes reuse demo conversation UUIDs. Start the recipient's
  // transcript roots empty rather than manufacturing cross-project identity collisions.
  await rm(path.join(b.home,'.pi','sessions'),{recursive:true,force:true});
  await rm(path.join(b.home,'.claude','projects'),{recursive:true,force:true});
  for(const [env,node]of[[a,left],[b,right]]as const)children.push(await startDevNode(env,node,await fileSyncEnvironment()));
  const sa=await signIn(a,left),sb=await signIn(b,right);
  const cluster=await api<{snapshot:{body:{clusterId:string}}}>(left,sa,"POST","/clusters",{name:"Selected runtime"});assert.equal(cluster.status,201);
  const clusterId=cluster.body.snapshot.body.clusterId;
  const invitation=await api<{link:string}>(left,sa,"POST",`/clusters/${clusterId}/invitations`,{expectedEpoch:1});assert.equal(invitation.status,201,JSON.stringify(invitation.body));
  assert.equal((await api(right,sb,"POST","/clusters/join",{link:invitation.body.link,requestId:randomUUID()})).status,201);
  const shared=left.projects.find(p=>p.name==='Internal Assistant')!,hidden=left.projects.find(p=>p.name==='Infra Scripts')!;
  await writeFile(path.join(shared.path,"selected.txt"),"selected file bytes");
  const selectedAccount=await api<{account:{id:string}}>(left,sa,'POST','/secrets/accounts',{label:'Selected credential',provider:'custom',replicate:true,variables:[{name:'SELECTED_SECRET',kind:'value',value:'synthetic-selected-value'}]});
  const hiddenAccount=await api<{account:{id:string}}>(left,sa,'POST','/secrets/accounts',{label:'Private credential',provider:'custom',replicate:true,variables:[{name:'PRIVATE_SECRET',kind:'value',value:'synthetic-private-value'}]});
  const websiteAccount=await api<{account:{id:string}}>(left,sa,'POST','/secrets/accounts',{label:'Selected login',provider:'website',websiteOrigin:'https://app.example.com',replicate:true,variables:[{name:'LOGIN_PASSWORD',kind:'value',value:'synthetic-login-value'}]});
  assert.equal(selectedAccount.status,201);assert.equal(hiddenAccount.status,201);assert.equal(websiteAccount.status,201,JSON.stringify(websiteAccount.body));
  assert.equal((await api(left,sa,'PUT',`/secrets/scopes/project/${shared.id}`,{accountIds:[selectedAccount.body.account.id,websiteAccount.body.account.id]})).status,200);
  assert.equal((await api(left,sa,'PUT',`/secrets/scopes/project/${hidden.id}`,{accountIds:[hiddenAccount.body.account.id]})).status,200);
  const selection=`/clusters/${clusterId}/sharing`;
  assert.equal((await api(left,sa,"PUT",selection,{projectIds:[shared.id],workspaceIds:[],confirmOwnedData:true})).status,200);
  let remotePath='';
  await eventually(async()=>{
   const inventory=await api<{projects:Array<{id:string;path:string}>}>(right,sb,"GET","/projects");
   assert.equal(inventory.body.projects.some(p=>p.id===hidden.id),false,'unselected project metadata stays local');
   const project=inventory.body.projects.find(p=>p.id===shared.id);assert.ok(project);remotePath=project.path;
   assert.equal(await readFile(path.join(remotePath,"selected.txt"),'utf8'),'selected file bytes');
  });
  const source=await api<{sessions:Array<{id:string;harnessId:string}>}>(left,sa,"GET",`/projects/${shared.id}/sessions`);assert.ok(source.body.sessions.length>0);
  await eventually(async()=>{
   const sessions=await api<{sessions:Array<{id:string;draft?:boolean}>}>(right,sb,"GET",`/projects/${shared.id}/sessions`);
   const db=openNodeDatabase(path.join(right.dataDir,'node.db'));
   let errors:unknown;try{errors=db.prepare('SELECT error FROM cluster_v2_transcript_errors').all();}finally{db.close();}
   assert.ok(source.body.sessions.every(session=>sessions.body.sessions.some(remote=>remote.id===session.id&&!remote.draft)),`selected conversations must arrive without global transcript enrollment: ${JSON.stringify(errors)}`);
  });
  const conversation=source.body.sessions[0];
  const ownershipTarget='/api/cluster/v2/runtime/sessions/ownership?'+new URLSearchParams({engine:conversation.harnessId,sessionId:conversation.id});
  await eventually(async()=>{assert.equal((await signedNodeRequest(a,left,right,'GET',ownershipTarget)).status,200,'selected runtime must authorize the shared conversation');});
  await eventually(async()=>{
   const secrets=await api<{accounts:Array<{id:string}>}>(right,sb,'GET','/secrets');
   assert.ok(secrets.body.accounts.some(account=>account.id===selectedAccount.body.account.id),'selected project credentials must arrive');
   assert.equal(secrets.body.accounts.some(account=>account.id===hiddenAccount.body.account.id),false,'unselected credentials must stay local');
   const website=(secrets.body.accounts as Array<{id:string;websiteOrigin?:string}>).find(account=>account.id===websiteAccount.body.account.id);
   assert.equal(website?.websiteOrigin,'https://app.example.com','selected website credentials arrive bound to their origin');
  });
  // File sync on both sides exchanges the selected project only, and the owner refuses locations for any other.
  assert.deepEqual(await projectsSyncedWith(left,sa,right.nodeId),[shared.id]);
  assert.deepEqual(await projectsSyncedWith(right,sb,left.nodeId),[shared.id]);
  const unselectedLocation=await signedNodeRequest(b,right,left,'POST','/api/cluster/v2/files/enroll',{projects:[hidden.id],locations:[{projectId:hidden.id,path:'/elsewhere'}]});
  assert.equal(unselectedLocation.status,403,'an unselected project is not exchanged');
  const privateSessions=await api<{sessions:Array<{id:string;harnessId:string}>}>(left,sa,'GET',`/projects/${hidden.id}/sessions`);
  const privateSession=privateSessions.body.sessions[0];assert.ok(privateSession);
  const privateTranscript='/api/cluster/v2/transcripts/file?'+new URLSearchParams({projectId:hidden.id,engine:privateSession.harnessId,sessionId:privateSession.id});
  assert.equal((await signedNodeRequest(b,right,left,'GET',privateTranscript)).status,403,'unselected transcript project is forbidden');
  const disguisedTranscript='/api/cluster/v2/transcripts/file?'+new URLSearchParams({projectId:shared.id,engine:privateSession.harnessId,sessionId:privateSession.id});
  assert.equal((await signedNodeRequest(b,right,left,'GET',disguisedTranscript)).status,404,'shared project cannot authorize another project transcript ID');
  await writeFile(path.join(hidden.path,'private.txt'),'private file canary');
  await symlink(path.join(hidden.path,'private.txt'),path.join(shared.path,'escape.txt'));
  const fileTarget=(projectId:string,file:string)=>'/api/cluster/v2/runtime/project-file-content?'+new URLSearchParams({projectId,path:file});
  assert.equal((await signedNodeRequest(b,right,left,'GET',fileTarget(hidden.id,'private.txt'))).status,403);
  assert.equal((await signedNodeRequest(b,right,left,'GET',fileTarget(shared.id,'escape.txt'))).status,403,'shared file symlink cannot escape project');
  assert.equal((await signedNodeRequest(b,right,left,'GET',fileTarget(shared.id,'../private.txt'))).status,403,'shared file traversal rejected');
  await rm(path.join(shared.path,'escape.txt'));
  const c=await seedDevEnvironment(path.join(root,'c'),1),third=c.nodes[0];
  await rm(path.join(c.home,'.pi','sessions'),{recursive:true,force:true});await rm(path.join(c.home,'.claude','projects'),{recursive:true,force:true});
  children.push(await startDevNode(c,third,await fileSyncEnvironment()));
  const sc=await signIn(c,third);
  const twin=await api<{link:string}>(right,sb,'POST','/twins/invitations',{confirmOwnedData:true});
  assert.equal((await api(third,sc,'POST','/twins/accept',{link:twin.body.link,confirmOwnedData:true})).status,201);
  const canaryPath=path.join(root,'b-owned');await mkdir(canaryPath);await writeFile(path.join(canaryPath,'canary.txt'),'authorized B-owned bytes');
  const canary=await api<{project:{id:string}}>(right,sb,'POST','/projects',{name:'B owned canary',type:'personal',path:canaryPath,synced:true});assert.equal(canary.status,201);
  await eventually(async()=>{
   const inventory=await api<{projects:Array<{id:string;path:string}>}>(third,sc,'GET','/projects');
   assert.ok(inventory.body.projects.some(p=>p.id===shared.id),'a twin keeps the project its twin holds from another machine');
   const project=inventory.body.projects.find(p=>p.id===canary.body.project.id);assert.ok(project);
   assert.equal(await readFile(path.join(project.path,'canary.txt'),'utf8'),'authorized B-owned bytes');
  });
  // B's file sync exchanges with its twin B's own projects and the one a third party shared with B; the twin gets that one's conversations from B.
  await eventually(async()=>{
   const withTwin=await projectsSyncedWith(right,sb,third.nodeId);
   assert.ok(withTwin.includes(canary.body.project.id),JSON.stringify(withTwin));
   assert.ok(withTwin.includes(shared.id),'a project shared by a third party is passed on to a twin');
   const sessions=await api<{sessions:Array<{id:string;draft?:boolean}>}>(third,sc,'GET',`/projects/${shared.id}/sessions`);
   assert.ok(source.body.sessions.every(session=>sessions.body.sessions.some(remote=>remote.id===session.id&&!remote.draft)),'the twin holds the conversations of the passed-on project');
   assert.equal((await signedNodeRequest(c,third,right,'GET',ownershipTarget)).status,200,'the twin may ask its twin about a conversation of the passed-on project');
  });
  // The owner's own credentials for it stay with the machines the owner shared them with.
  const thirdSecrets=await api<{accounts:Array<{id:string}>}>(third,sc,'GET','/secrets');assert.equal(thirdSecrets.body.accounts.some(account=>account.id===selectedAccount.body.account.id),false);
  assert.deepEqual(await projectsSyncedWith(left,sa,third.nodeId),[],'the owner exchanges no files with its member\'s twin');
  assert.equal((await api(left,sa,"PUT",selection,{projectIds:[],workspaceIds:[],confirmOwnedData:true})).status,200);
  await eventually(async()=>{
   const inventory=await api<{projects:Array<{id:string}>}>(right,sb,"GET","/projects");assert.equal(inventory.body.projects.some(p=>p.id===shared.id),false);
   const twinInventory=await api<{projects:Array<{id:string}>}>(third,sc,"GET","/projects");assert.equal(twinInventory.body.projects.some(p=>p.id===shared.id),false,'a project taken back leaves the twin it was passed on to');
   assert.deepEqual(await projectsSyncedWith(left,sa,right.nodeId),[],'deselection ends the file sync share');
   const secrets=await api<{accounts:Array<{id:string}>}>(right,sb,'GET','/secrets');assert.equal(secrets.body.accounts.some(account=>account.id===selectedAccount.body.account.id),false,'revocation removes only received scoped credential copies');
  });
  assert.equal(await readFile(path.join(remotePath,'selected.txt'),'utf8'),'selected file bytes');
 }finally{await Promise.all(children.map(stopDevNode));await rm(root,{recursive:true,force:true});}
});
