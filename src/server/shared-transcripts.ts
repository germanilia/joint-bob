import { conversationPrivacy, keepConversationPrivate, privateConversationMayTravel, privateAttachmentCwd, type PrivateConversation } from "../conversation-privacy.js";
import { confinedToRuntime, currentRuntime } from "../account-runtime.js";
import { withProjectRuntime } from "../project-runtime.js";
import { projectAdditionalPaths } from "./session-scope.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, readFileSync, lstatSync, type Stats } from "node:fs";
import { forkLocalConversation } from "./conversation-fork.js";
import { findHarnessSession, harnessSessionBusy } from "./harness-sessions.js";
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getClusterNode } from "../cluster.js";
import { projectMetadataVisible } from "../cluster-project-metadata.js";
import { signClusterRequest } from "../cluster-protocol.js";
import type { PeerEndpoint } from "../cluster-peer-endpoints.js";
import { ClusterV2HttpError } from "../cluster-v2-errors.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { resolveDataDirectory } from "../data-directory.js";
import { clearHarnessSessionCache, getHarness, harnessForSessionPath, listHarnessSessions, refreshHarnessSessions } from "../harnesses.js";
import { getProject } from "../store.js";
import type { ProjectRecord } from "../types.js";
import { getConversationOwnership, type ConversationOwnership } from "../conversation-ownership.js";
import { deletedConversationKeys, ensureConversationRecord, ensureConversationRecordSchema } from "../conversation-records.js";
import { presentReplicationPeers, replicationPeers, signedPeerPost } from "./replication-v2.js";
import { mayShareProject, sharedProjectIds } from "./sharing-files.js";
import { fetchPeer, isPeerUnreachable, PeerUnreachableError, whilePeerOptional } from "./peer-availability.js";
import { onSessionListingChange, projectListingRevision } from "../session-listing-revisions.js";

export const transcriptQuery=z.object({projectId:z.string().min(1).max(300),engine:z.string().min(1).max(80).optional(),sessionId:z.string().min(1).max(300).optional()}).strict();
export const privateAttachmentName=z.string().regex(/^\d+-[a-f0-9-]{36}-[a-zA-Z0-9._-]{1,240}$/);
const attachmentSchema=z.object({name:privateAttachmentName,size:z.number().int().min(0).max(20*1024*1024),hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const entrySchema=z.object({engine:z.string().min(1).max(80),sessionId:z.string().min(1).max(300),relativePath:z.string().min(1).max(4096),size:z.number().int().min(0).max(1024*1024*1024),hash:z.string().regex(/^[a-f0-9]{64}$/),privacy:z.object({sessionId:z.string().min(1).max(300),homeNodeId:z.string().uuid(),accountId:z.null()}).strict().optional(),attachmentSessionId:z.string().uuid().optional(),attachments:z.array(attachmentSchema).optional()}).strict();
type Entry=z.infer<typeof entrySchema>;
const inventorySchema=z.object({entries:z.array(entrySchema).max(10000)}).strict();
function ensureSchema(db:DatabaseSync):void{
 db.exec(`CREATE TABLE IF NOT EXISTS cluster_v2_transcript_receipts(peer_id TEXT NOT NULL,project_id TEXT NOT NULL,engine TEXT NOT NULL,session_id TEXT NOT NULL,path TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(peer_id,project_id,engine,session_id));
 CREATE TABLE IF NOT EXISTS cluster_v2_transcript_progress(peer_id TEXT NOT NULL,project_id TEXT NOT NULL,PRIMARY KEY(peer_id,project_id));
 CREATE TABLE IF NOT EXISTS cluster_v2_transcript_errors(peer_id TEXT NOT NULL,project_id TEXT NOT NULL,error TEXT NOT NULL,PRIMARY KEY(peer_id,project_id));
 CREATE TABLE IF NOT EXISTS cluster_v2_transcript_conflicts(peer_id TEXT NOT NULL,project_id TEXT NOT NULL,engine TEXT NOT NULL,session_id TEXT NOT NULL,path TEXT NOT NULL,remote_hash TEXT NOT NULL,local_hash TEXT NOT NULL,artifact TEXT NOT NULL,detected_at TEXT NOT NULL,PRIMARY KEY(peer_id,project_id,engine,session_id));
 CREATE TABLE IF NOT EXISTS transcript_hashes(file TEXT PRIMARY KEY,mtime_ms REAL NOT NULL,size INTEGER NOT NULL,hash TEXT NOT NULL);`);
}
function within(root:string,file:string):boolean{
 const relative=path.relative(path.resolve(root),path.resolve(file));return relative!==''&&relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative);
}
// A twin polls every shared project's inventory, so unchanged transcripts reuse their hash.
const hashCache=new Map<string,{mtimeMs:number;size:number;hash:string}>();
// The hashes are also kept in node.db (local-only), so a restart does not re-read every
// transcript on disk to answer the first inventory.
async function fileHash(file:string,info:{mtimeMs:number;size:number}):Promise<string>{
 const db=await clusterV2Database();ensureSchema(db);
 const row=hashCache.get(file)??(db.prepare('SELECT mtime_ms mtimeMs,size,hash FROM transcript_hashes WHERE file=?').get(file) as {mtimeMs:number;size:number;hash:string}|undefined);
 if(row&&row.mtimeMs===info.mtimeMs&&row.size===info.size){hashCache.set(file,row);return row.hash;}
 // Transcripts can grow between stat and the read. Hash exactly that snapshot's
 // prefix, so the advertised size and digest always describe the same bytes.
 const hash=createHash('sha256');let bytes=0;
 if(info.size>0)for await(const chunk of createReadStream(file,{start:0,end:info.size-1})){bytes+=chunk.length;hash.update(chunk);}
 if(bytes!==info.size)throw new TranscriptChangedError();
 const digest=hash.digest('hex');hashCache.set(file,{mtimeMs:info.mtimeMs,size:info.size,hash:digest});
 db.prepare('INSERT INTO transcript_hashes VALUES(?,?,?,?) ON CONFLICT(file) DO UPDATE SET mtime_ms=excluded.mtime_ms,size=excluded.size,hash=excluded.hash').run(file,info.mtimeMs,info.size,digest);
 return digest;
}
class TranscriptChangedError extends Error{constructor(){super('Transcript changed during hashing');}}
/** A transcript rewritten or replaced between the stat and the read comes up shorter than the
    stat said. That is a passing race, not a failure of the whole inventory: stat it again and
    hash what is there now. */
async function transcriptSnapshot(file:string,checked?:{mtimeMs:number;size:number}):Promise<{size:number;hash:string}>{
 for(let attempt=1;;attempt++){
  // The first attempt can use what the containment check just read of a regular file.
  const info=attempt===1&&checked?checked:await stat(file);
  try{return {size:info.size,hash:await fileHash(file,info)};}
  catch(error){if(!(error instanceof TranscriptChangedError)||attempt===3)throw error;}
 }
}
export async function sharedTranscriptProject(peer:string,id:string){
 const db=await clusterV2Database(),local=await getClusterNode();
 if(!mayShareProject(db,local.id,peer,id))throw new ClusterV2HttpError(403,"Project is not shared with this node");
 const project=await getProject(id);if(!project)throw new ClusterV2HttpError(404,"Project not found");return project;
}
type SourceTranscript={engine:string;id:string;path:string;subagent?:boolean;conversationId:string};
/** A project's shareable transcripts are the same for every peer. A twin asks for the whole
    inventory, for one conversation's entry, and for single files, often several times a
    minute; each of those listed the project's whole history. The list is kept until the
    project's conversations change, and for two minutes at most, like the inventory. Whether
    the project is still shared with the asking peer is settled on every request. */
const SOURCES_MAX_AGE_MS=120_000;
const sourceLists=new Map<string,{revision:string;at:number;rows:Promise<SourceTranscript[]>}>();
async function sourceTranscripts(peer:string,projectId:string,fresh=false):Promise<SourceTranscript[]>{
 const project=await sharedTranscriptProject(peer,projectId);
 const revision=projectListingRevision(projectId),kept=sourceLists.get(projectId);
 if(!fresh&&kept&&kept.revision===revision&&Date.now()-kept.at<SOURCES_MAX_AGE_MS)return kept.rows;
 const entry={revision,at:Date.now(),rows:listSourceTranscripts(project)};
 sourceLists.set(projectId,entry);
 entry.rows.catch(()=>{if(sourceLists.get(projectId)===entry)sourceLists.delete(projectId);});
 return entry.rows;
}
/** One conversation from the kept list; a conversation it does not know yet lists the project again. */
async function sourceTranscript(peer:string,projectId:string,engine:string,sessionId:string):Promise<SourceTranscript|undefined>{
 const find=(rows:SourceTranscript[])=>rows.find(row=>row.engine===engine&&row.id===sessionId);
 return find(await sourceTranscripts(peer,projectId))??find(await sourceTranscripts(peer,projectId,true));
}
async function listSourceTranscripts(project:ProjectRecord):Promise<SourceTranscript[]>{
 // Every conversation, not the 50 most recent a history list shows: one never copied before it dropped out of those
 // could not be copied, or moved, afterwards.
 const projectId=project.id,sessions=await listHarnessSessions({...project,additionalPaths:await projectAdditionalPaths(projectId)},[],[],Infinity,{usage:false});
 const local=await getClusterNode();
 const entries:SourceTranscript[]=sessions.flatMap(session=>session.segments?.length?session.segments.map(segment=>({engine:segment.engine,id:segment.sessionId,path:segment.path,conversationId:session.conversationId??session.id})): [{engine:session.harnessId,id:session.id,path:session.path,subagent:Boolean(session.parentSessionPath),conversationId:session.conversationId??session.id.split('/',1)[0]}]);
 // A leftover copy of a conversation deleted on any node is never offered.
 const deleted=await deletedConversationKeys(projectId);
 const unique=[...new Map(entries.filter(entry=>!entry.path.startsWith('draft:')&&!deleted.has(`${entry.engine}:${entry.id}`)).map(entry=>[`${entry.engine}:${entry.id}`,entry])).values()];
 // A sub-agent transcript travels with its parent but is never a conversation of its own.
 for(const entry of unique)if(!entry.subagent)await ensureConversationRecord(projectId,entry.engine,entry.id,local.id);
 return unique;
}
async function transcriptPrivacy(peer:string,allowPrivate:boolean){
 const db=await clusterV2Database(),local=await getClusterNode();
 return (id:string):PrivateConversation | false | undefined=>{
  const privacy=conversationPrivacy(id,db);
  if(!privacy)return undefined;
  return allowPrivate&&privateConversationMayTravel(db,local.id,peer,privacy)?privacy:false;
 };
}
export function sharedTranscriptFile(peer:string,projectId:string,engine:string,sessionId:string,allowPrivate=false):Promise<string>{
 return withProjectRuntime(projectId,()=>sharedTranscriptFileNow(peer,projectId,engine,sessionId,allowPrivate));
}
async function sharedTranscriptFileNow(peer:string,projectId:string,engine:string,sessionId:string,allowPrivate:boolean):Promise<string>{
 const permission=await transcriptPrivacy(peer,allowPrivate);
 const session=await sourceTranscript(peer,projectId,engine,sessionId);
 if(!session||permission(sessionId)===false)throw new ClusterV2HttpError(404,"Conversation not found in shared project");
 return localTranscriptFile(session);
}
function attachmentDirectory(id:string):string{
 return path.join(privateAttachmentCwd(id),'.joint-bob-attachments');
}
async function privateAttachmentEntries(id:string):Promise<Array<z.infer<typeof attachmentSchema>>>{
 const directory=attachmentDirectory(id);
 const rows=await readdir(directory,{withFileTypes:true}).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;});
 return Promise.all(rows.filter(row=>row.isFile()&&privateAttachmentName.safeParse(row.name).success).map(async row=>{
  const file=path.join(directory,row.name),info=await stat(file);
  return {name:row.name,size:info.size,hash:await fileHash(file,info)};
 }));
}
export async function sharedPrivateAttachment(peer:string,projectId:string,engine:string,sessionId:string,name:string):Promise<string>{
 await sharedTranscriptProject(peer,projectId);
 const permission=await transcriptPrivacy(peer,true);
 const session=await sourceTranscript(peer,projectId,engine,sessionId);
 if(!session||!permission(sessionId)||!permission(session.conversationId))throw new ClusterV2HttpError(404,'Attachment not found');
 const directory=path.resolve(attachmentDirectory(session.conversationId)),file=path.resolve(directory,privateAttachmentName.parse(name));
 if(!file.startsWith(`${directory}${path.sep}`))throw new ClusterV2HttpError(404,'Attachment not found');
 const info=await lstat(file).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
 if(!info?.isFile()||await realpath(file)!==path.join(await realpath(resolveDataDirectory()),path.relative(resolveDataDirectory(),file)))throw new ClusterV2HttpError(404,'Attachment not found');
 return file;
}
async function localTranscriptFile(session:{engine:string;path:string}):Promise<string>{
 return (await checkedTranscript(session,realpath)).file;
}
/** Each folder's real path, resolved once for every transcript of one inventory. */
function folderRealPaths():(folder:string)=>Promise<string>{
 const known=new Map<string,Promise<string>>();
 return folder=>{let real=known.get(folder);if(!real)known.set(folder,real=realpath(folder));return real;};
}
/** A transcript's file, checked to be a regular file inside its agent's root: not a link, and not reached through one
    that leads out of the root. A regular file's real path is its folder's real path and its name, so an inventory
    resolves each folder once instead of the root and every transcript (over 10,000 calls in 40 s on the Mac on
    2026-12-11, with three twins asking). */
async function checkedTranscript(session:{engine:string;path:string},realFolder:(folder:string)=>Promise<string>):Promise<{file:string;info:Stats}>{
 const adapter=getHarness(session.engine),file=adapter.paths.transcriptFile?.(session.path);
 if(!file||!within(adapter.sync.transcriptRoot(),file)||!confinedToRuntime(currentRuntime(),file))throw new ClusterV2HttpError(409,"Conversation transcript is not available");
 // The project list is kept for up to two minutes, so a transcript deleted since is still on it.
 const info=await lstat(file).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
 if(!info)throw new ClusterV2HttpError(404,"Conversation transcript is no longer on this node");
 if(!info.isFile()||!within(await realFolder(adapter.sync.transcriptRoot()),path.join(await realFolder(path.dirname(file)),path.basename(file))))throw new ClusterV2HttpError(409,"Conversation transcript is not a regular local file");
 return {file,info};
}
/** A peer catching up on one conversation names it, so only that transcript is hashed and sent. */
export async function sharedTranscriptInventory(peer:string,projectId:string,only?:{engine:string;sessionId:string},allowPrivate=false):Promise<Entry[]>{
 const build=()=>withProjectRuntime(projectId,()=>sharedTranscriptInventoryNow(peer,projectId,only,allowPrivate));
 if(only)return build();
 // Whether the project is still shared with this peer is settled on every request.
 await sharedTranscriptProject(peer,projectId);
 const key=`${peer}\n${projectId}\n${allowPrivate}`,revision=projectListingRevision(projectId),kept=inventories.get(key);
 if(kept&&kept.revision===revision&&Date.now()-kept.at<INVENTORY_MAX_AGE_MS)return kept.entries;
 const entry={revision,at:Date.now(),entries:build()};
 inventories.set(key,entry);
 entry.entries.catch(()=>{if(inventories.get(key)===entry)inventories.delete(key);});
 return entry.entries;
}
/** A twin asks for every shared project's inventory twice a minute, and each answer listed the
    project's whole history. An answer is kept until the project's conversations change, and
    for two minutes at most: on Linux the file watcher can miss a change. */
const INVENTORY_MAX_AGE_MS=120_000;
const inventories=new Map<string,{revision:string;at:number;entries:Promise<Entry[]>}>();
export function forgetSharedTranscriptInventories():void{inventories.clear();sourceLists.clear();}
/** A transcript deleted since the project was listed, even while it is hashed, is no longer offered. */
async function presentTranscript(session:SourceTranscript,realFolder:(folder:string)=>Promise<string>):Promise<{file:string;size:number;hash:string}|undefined>{
 try{const {file,info}=await checkedTranscript(session,realFolder);return {file,...await transcriptSnapshot(file,info)};}
 catch(error){
  if((error instanceof ClusterV2HttpError&&error.statusCode===404)||(error as NodeJS.ErrnoException).code==='ENOENT')return undefined;
  throw error;
 }
}
async function sharedTranscriptInventoryNow(peer:string,projectId:string,only:{engine:string;sessionId:string}|undefined,allowPrivate:boolean):Promise<Entry[]>{
 const entries:Entry[]=[],realFolder=folderRealPaths();
 const permission=await transcriptPrivacy(peer,allowPrivate);
 const sessions=only?[await sourceTranscript(peer,projectId,only.engine,only.sessionId)].filter((row):row is SourceTranscript=>Boolean(row)):await sourceTranscripts(peer,projectId);
 for(const session of sessions){
  const privacy=permission(session.id);
  if(privacy===false||session.path.startsWith('draft:'))continue;
  const present=await presentTranscript(session,realFolder);
  if(!present)continue;
  const adapter=getHarness(session.engine),{file,size,hash}=present;
  const attachmentSessionId=privacy&&/^[0-9a-f-]{36}$/i.test(session.conversationId)?session.conversationId:undefined;
  const attachments=attachmentSessionId?await privateAttachmentEntries(attachmentSessionId):undefined;
  entries.push(entrySchema.parse({engine:session.engine,sessionId:session.id,relativePath:path.relative(adapter.sync.transcriptRoot(),file),size,hash,privacy,attachmentSessionId,attachments}));
 }
 return entries;
}
async function peerGet(peer:PeerEndpoint,target:string,headers:Record<string,string>={},signal:AbortSignal=AbortSignal.timeout(30000)):Promise<Response>{
 const db=await clusterV2Database(),local=await getClusterNode();
 const response=await fetchPeer(db,peer.nodeId,new URL(target,peer.url),{redirect:'error',signal,headers:{...headers,'X-Joint-Bob-Private-History':'1',Authorization:signClusterRequest(db,local.id,peer.nodeId,'GET',target,Buffer.alloc(0))}});
 if(!response.ok)throw new Error(`Transcript request rejected (${response.status})`);return response;
}
/** A transcript download is limited by how long it may go without receiving anything, not
    by its total time: a large transcript on a slow link takes minutes, and a cap on the
    whole transfer made it fail on every attempt. */
let stallMs=30_000;
export function setTranscriptStallTimeout(ms:number):void{stallMs=ms;}
function stallGuard():{signal:AbortSignal;touch:()=>void;done:()=>void}{
 const controller=new AbortController();let timer:NodeJS.Timeout|undefined;
 const touch=():void=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(new DOMException('Transcript transfer stalled','TimeoutError')),stallMs);};
 touch();
 return {signal:controller.signal,touch,done:()=>clearTimeout(timer)};
}
async function safeParent(root:string,destination:string):Promise<void>{
 await mkdir(root,{recursive:true});
 let current=root;
 for(const segment of path.relative(root,path.dirname(destination)).split(path.sep).filter(Boolean)){
  current=path.join(current,segment);
  try{await mkdir(current);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const info=await lstat(current);if(!info.isDirectory()||info.isSymbolicLink())throw new Error('Transcript parent is not a local directory');
 }
}
async function extendsTranscript(existing:string,incoming:string,size:number):Promise<void>{
 const left=await open(existing,'r'),right=await open(incoming,'r');
 try{
  const a=Buffer.alloc(65536),b=Buffer.alloc(65536);
  for(let offset=0;offset<size;offset+=65536){
   const length=Math.min(65536,size-offset);
   const old=await left.read(a,0,length,offset),next=await right.read(b,0,length,offset);
   if(old.bytesRead!==length||next.bytesRead!==length||!a.subarray(0,length).equals(b.subarray(0,length)))throw new DivergentTranscriptError();
  }
 }finally{await left.close();await right.close();}
}
class DivergentTranscriptError extends Error{constructor(){super('Divergent transcript requires review');}}
type ConflictRow={path:string;remoteHash:string;localHash:string;artifact:string};
const conflictColumns='path,remote_hash remoteHash,local_hash localHash,artifact';
const conflictKey='peer_id=? AND project_id=? AND engine=? AND session_id=?';
/** Where the two versions of a conversation both machines continued are kept for review:
    outside every harness's transcript root, so neither is listed as a conversation. */
function conflictFile(peer:string,engine:string,sessionId:string,suffix=''):string{
 return path.join(resolveDataDirectory(),'transcript-conflicts',peer,`${engine}-${encodeURIComponent(sessionId)}${suffix}.jsonl`);
}
async function clearConflict(db:DatabaseSync,peer:string,projectId:string,engine:string,sessionId:string):Promise<void>{
 needsReview.delete(JSON.stringify([peer,projectId,engine,sessionId]));
 const row=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peer,projectId,engine,sessionId) as ConflictRow|undefined;
 if(!row)return;
 db.prepare(`DELETE FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).run(peer,projectId,engine,sessionId);
 await rm(row.artifact,{force:true});
}
const FORK_TAIL_LIMIT=32*1024*1024;
/** This machine's entries from the first line where its history and the kept one part.
    Undefined when there is too much to judge here. */
async function entriesSinceFork(mine:string,theirs:string):Promise<string[]|undefined>{
 const left=await open(mine,'r'),right=await open(theirs,'r');
 try{
  const size=(await left.stat()).size,a=Buffer.alloc(65536),b=Buffer.alloc(65536);
  let start=0;
  for(let offset=0;offset<size;offset+=65536){
   const old=await left.read(a,0,65536,offset),next=await right.read(b,0,65536,offset);
   let same=Math.min(old.bytesRead,next.bytesRead);
   if(!a.subarray(0,same).equals(b.subarray(0,same))){same=0;while(a[same]===b[same])same++;}
   const newline=a.subarray(0,same).lastIndexOf(10);
   if(newline>=0)start=offset+newline+1;
   if(same<old.bytesRead)break;
  }
  if(size-start>FORK_TAIL_LIMIT)return undefined;
  const tail=Buffer.alloc(size-start);
  await left.read(tail,0,tail.length,start);
  return tail.toString('utf8').split('\n').filter(line=>line.trim());
 }finally{await left.close();await right.close();}
}
// Forks a person has to settle, by the two hashes compared: an unchanged one is not read again on every pull.
const needsReview=new Map<string,string>();
/** A conversation continued on two machines settles itself when the peer owns it and nothing
    a person sent is only in this machine's history: what stays behind is the end of a run its
    owner never received. That history is saved to a file first, as when a person settles it. */
async function settleForkUnreviewed(db:DatabaseSync,peer:string,projectId:string,engine:string,sessionId:string,ownership:ConversationOwnership|undefined):Promise<boolean>{
 const sentByPerson=getHarness(engine).sync.sentByPerson;
 if(!sentByPerson||ownership?.ownerNodeId!==peer||!['owned','transferring'].includes(ownership.status))return false;
 const row=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peer,projectId,engine,sessionId) as ConflictRow|undefined;
 if(!row)return false;
 const key=JSON.stringify([peer,projectId,engine,sessionId]),compared=`${row.remoteHash}\n${row.localHash}`;
 if(needsReview.get(key)===compared)return false;
 // An entry that cannot be read counts as a person's, so it is never dropped unseen.
 const fromPerson=(line:string):boolean=>{
  try{const entry:unknown=JSON.parse(line);return !entry||typeof entry!=='object'||Array.isArray(entry)||sentByPerson(entry as Record<string,unknown>);}
  catch{return true;}
 };
 const mine=await entriesSinceFork(row.path,row.artifact);
 if(!mine||mine.some(fromPerson)){needsReview.set(key,compared);return false;}
 const {saved}=await acceptOwnerTranscriptNow(db,peer,projectId,engine,sessionId);
 console.log(`${engine} conversation ${sessionId} was continued on two machines; its owner's history was taken and this machine's ${mine.length} unsent entries were saved to ${saved}`);
 return true;
}
// The background flush and a takeover can fetch the same transcript at once; the loser would
// see the winner's rename as a local edit. One receive per conversation at a time.
const activeReceives=new Map<string,Promise<void>>();
function oneAtATime<T>(peer:string,engine:string,sessionId:string,action:()=>Promise<T>):Promise<T>{
 const key=JSON.stringify([peer,engine,sessionId]);
 const run=(activeReceives.get(key)??Promise.resolve()).then(action);
 const settled=run.then(()=>undefined,()=>undefined).finally(()=>{if(activeReceives.get(key)===settled)activeReceives.delete(key);});
 activeReceives.set(key,settled);
 return run;
}
function receiveTranscript(db:DatabaseSync,peer:PeerEndpoint,projectId:string,entry:Entry,signal?:AbortSignal):Promise<void>{
 return oneAtATime(peer.nodeId,entry.engine,entry.sessionId,()=>receiveTranscriptNow(db,peer,projectId,entry,signal));
}
function receiveTranscriptNow(db:DatabaseSync,peer:PeerEndpoint,projectId:string,entry:Entry,signal?:AbortSignal):Promise<void>{
 return withProjectRuntime(projectId,()=>receiveTranscriptInRuntime(db,peer,projectId,entry,signal));
}
async function syncPrivateAttachments(peer:PeerEndpoint,projectId:string,entry:Entry):Promise<void>{
 if(!entry.privacy||!entry.attachmentSessionId||!entry.attachments?.length)return;
 const directory=attachmentDirectory(entry.attachmentSessionId);
 await mkdir(directory,{recursive:true,mode:0o700});
 for(const attachment of entry.attachments){
  const file=path.join(directory,attachment.name);
  const existing=await lstat(file).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
  if(existing?.isFile()&&existing.size===attachment.size&&await fileHash(file,existing)===attachment.hash)continue;
  const query=new URLSearchParams({projectId,engine:entry.engine,sessionId:entry.sessionId,name:attachment.name});
  const response=await peerGet(peer,`/api/cluster/v2/transcripts/private-attachment?${query}`);
  const bytes=Buffer.from(await response.arrayBuffer());
  if(bytes.length!==attachment.size||createHash('sha256').update(bytes).digest('hex')!==attachment.hash)throw new Error('Private attachment changed during transfer');
  const temporary=`${file}.${randomUUID()}.tmp`;
  try{await writeFile(temporary,bytes,{flag:'wx',mode:0o600});await rename(temporary,file);}
  finally{await rm(temporary,{force:true});}
 }
}
const refusedSeeds=new Set<string>();
async function receiveTranscriptInRuntime(db:DatabaseSync,peer:PeerEndpoint,projectId:string,entry:Entry,signal?:AbortSignal):Promise<void>{
 signal?.throwIfAborted();
 const adapter=getHarness(entry.engine),root=path.resolve(adapter.sync.transcriptRoot()),destination=path.resolve(root,entry.relativePath);
 if(!within(root,destination)||!confinedToRuntime(currentRuntime(),destination)||!adapter.paths.ownsTranscript(destination)||(adapter.paths.sessionId(destination)??adapter.paths.sessionId(`${entry.engine}:${destination}`))!==entry.sessionId)throw new Error('Invalid shared transcript identity');
 if(entry.privacy){
  const local=await getClusterNode();
  if(entry.privacy.sessionId!==entry.sessionId.split('/',1)[0]||!privateConversationMayTravel(db,local.id,peer.nodeId,entry.privacy))throw new Error('Private transcript is not shared with this node');
  keepConversationPrivate(entry.privacy,db);
  if(entry.attachmentSessionId)keepConversationPrivate({...entry.privacy,sessionId:entry.attachmentSessionId},db);
  await syncPrivateAttachments(peer,projectId,entry);
 }
 const receipt=db.prepare('SELECT path,hash FROM cluster_v2_transcript_receipts WHERE peer_id=? AND project_id=? AND engine=? AND session_id=?').get(peer.nodeId,projectId,entry.engine,entry.sessionId) as {path:string;hash:string}|undefined;
 const ownership=await getConversationOwnership(entry.engine,entry.sessionId);
 if(ownership&&ownership.ownerNodeId!==peer.nodeId){await clearConflict(db,peer.nodeId,projectId,entry.engine,entry.sessionId);return;}
 const existing=await lstat(destination).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
 if(existing&&(!existing.isFile()||existing.isSymbolicLink()))throw new Error('Shared transcript destination is not a regular file');
 // A receipt describes the bytes we installed, not the bytes still on disk.
 // Another file synchronizer can replace the local copy after the receipt is saved.
 const localHash=existing?await fileHash(destination,existing):undefined;
 if(existing&&receipt?.path===destination&&receipt.hash===entry.hash&&localHash===entry.hash)return;
 // Neither side has changed since this conversation was found to differ. Its owner's copy is
 // already kept for review, so it is not downloaded again on every pull only to be refused.
 const conflict=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peer.nodeId,projectId,entry.engine,entry.sessionId) as ConflictRow|undefined;
 if(conflict&&conflict.remoteHash===entry.hash&&conflict.localHash===localHash){
  if(await settleForkUnreviewed(db,peer.nodeId,projectId,entry.engine,entry.sessionId,ownership).catch(()=>false))return;
  throw new DivergentTranscriptError();
 }
 await safeParent(root,destination);
 const target='/api/cluster/v2/transcripts/file?'+new URLSearchParams({projectId,engine:entry.engine,sessionId:entry.sessionId});
 // A transfer that was cut off continues from the bytes already held instead of starting
 // over. The digest still covers every byte, so a prefix that no longer matches fails the
 // check below and is dropped.
 const partial=`${destination}.${peer.nodeId}.part`,guard=stallGuard();
 let hash=createHash('sha256'),bytes=0,keep=false;
 // A conversation that grew on its owner was downloaded again from its first byte on every
 // pull. When the local copy is still the one installed from this peer, it seeds the transfer
 // and only the new bytes are asked for. The digest covers every byte; a seed that turns out
 // not to be a prefix of the owner's copy is not used again for that snapshot.
 const seedKey=`${peer.nodeId}\0${entry.engine}\0${entry.sessionId}\0${entry.hash}`;
 let seeded=false;
 try{
  if(existing&&receipt?.path===destination&&receipt.hash===localHash&&existing.size<entry.size&&!refusedSeeds.has(seedKey)&&!await lstat(partial).catch(()=>undefined)){
   await copyFile(destination,partial,constants.COPYFILE_EXCL);seeded=true;
  }
  const held=await lstat(partial).catch(()=>undefined);
  if(held?.isFile()&&held.size>0&&held.size<=entry.size)for await(const chunk of createReadStream(partial,{start:0,end:held.size-1})){bytes+=chunk.length;hash.update(chunk);}
  if(bytes===0||bytes!==held?.size){await rm(partial,{force:true});hash=createHash('sha256');bytes=0;}
  const resumed=bytes>0;
  // sendFile already supports Range, including on older peers. Later appends
  // belong to the next inventory; an empty snapshot needs no download.
  let body:Response['body']=null;
  if(bytes<entry.size){
   guard.touch();
   const response=await peerGet(peer,target,{Range:`bytes=${bytes}-${entry.size-1}`},signal?AbortSignal.any([signal,guard.signal]):guard.signal);
   if(!response.body)throw new Error('Empty transcript response');
   if(resumed&&response.status!==206)throw new Error('Transcript transfer could not be resumed');
   body=response.body;
  }
  const sink=(await open(partial,resumed?constants.O_WRONLY|constants.O_APPEND|constants.O_NOFOLLOW:'wx',0o600)).createWriteStream();
  // Opened only now: a stream whose peer drops before the pipeline reads it has no error listener, and the node exits.
  const source=body?Readable.fromWeb(body as never):Readable.from([]);
  try{
   await pipeline(source,new Transform({transform(chunk,_encoding,callback){guard.touch();bytes+=chunk.length;if(bytes>entry.size){callback(new Error('Transcript exceeds advertised size'));return;}hash.update(chunk);callback(null,chunk);}}),sink,{signal});
  }catch(error){
   // What arrived before the connection dropped is kept for the next attempt.
   keep=bytes<=entry.size;
   throw signal?.aborted?signal.reason:guard.signal.aborted?guard.signal.reason:error;
  }
  if(bytes!==entry.size||hash.digest('hex')!==entry.hash){if(seeded)refusedSeeds.add(seedKey);throw new Error('Transcript changed during transfer');}
  // A local copy changed since the last receipt may contain unsent work. Repair
  // truncated copies, but never overwrite divergent bytes without review.
  if(existing&&(!ownership||receipt?.hash!==localHash)){
   try{await extendsTranscript(destination,partial,Math.min(existing.size,entry.size));}
   catch(error){
    if(!(error instanceof DivergentTranscriptError))throw error;
    const artifact=conflictFile(peer.nodeId,entry.engine,entry.sessionId);
    await mkdir(path.dirname(artifact),{recursive:true,mode:0o700});
    await copyFile(partial,artifact);
    db.prepare('INSERT OR REPLACE INTO cluster_v2_transcript_conflicts VALUES(?,?,?,?,?,?,?,?,?)').run(peer.nodeId,projectId,entry.engine,entry.sessionId,destination,entry.hash,localHash!,artifact,new Date().toISOString());
    // A settlement that fails leaves the conflict recorded for review.
    if(await settleForkUnreviewed(db,peer.nodeId,projectId,entry.engine,entry.sessionId,ownership).catch(()=>false))return;
    throw error;
   }
   if(existing.size>entry.size){await clearConflict(db,peer.nodeId,projectId,entry.engine,entry.sessionId);return;}
  }
  // The finished download is kept: the same snapshot needs no second transfer.
  if(existing){const current=await stat(destination);if(current.size!==existing.size||current.mtimeMs!==existing.mtimeMs){keep=true;throw new Error('Local transcript changed during transfer');}}
  // A peer that has not heard of a deletion yet may still offer the conversation, and a
  // deletion may arrive while its transcript downloads or while tombstones are read.
  if((await deletedConversationKeys(projectId)).has(`${entry.engine}:${entry.sessionId}`))return;
  await sharedTranscriptProject(peer.nodeId,projectId);
  signal?.throwIfAborted();
  await rename(partial,destination);
  // Rename yields to other requests; a deletion may have committed while it ran.
  await sharedTranscriptProject(peer.nodeId,projectId);
  db.prepare('INSERT OR REPLACE INTO cluster_v2_transcript_receipts VALUES(?,?,?,?,?,?)').run(peer.nodeId,projectId,entry.engine,entry.sessionId,destination,entry.hash);
  await clearConflict(db,peer.nodeId,projectId,entry.engine,entry.sessionId);
  // This one conversation is read again, as for a transcript written here. Throwing the project's catalog away made
  // the next list read every transcript folder of the project again, eleven times a minute on the Mac (2026-12-11).
  await refreshHarnessSessions(projectId,[destination]).catch(()=>clearHarnessSessionCache(projectId));
 }finally{guard.done();if(!keep)await rm(partial,{force:true});}
}
// Preserve the local branch as a usable conversation, without changing either
// original history or its ownership. Never route this operation to the owner.
export async function forkConflictedTranscript(peerId:string,projectId:string,engine:string,sessionId:string,viewer:{userId:string;username:string}) {
 const db=await clusterV2Database();ensureSchema(db);
 return oneAtATime(peerId,engine,sessionId,()=>withProjectRuntime(projectId,async()=>{
  await sharedTranscriptProject(peerId,projectId);
  const project=await getProject(projectId);
  if(!project)throw new ClusterV2HttpError(404,'Project not found');
  const ownership=await getConversationOwnership(engine,sessionId);
  if(ownership&&ownership.ownerNodeId!==peerId)throw new ClusterV2HttpError(409,'Conversation owner changed; check again');
  const conflict=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peerId,projectId,engine,sessionId) as ConflictRow|undefined;
  if(!conflict)throw new ClusterV2HttpError(409,'This conversation no longer needs review');
  const adapter=getHarness(engine);
  const source=(await adapter.sessions.refresh({...project,recordSessionIds:[`${engine}:${sessionId}`],includedSessionIds:[`${engine}:${sessionId}`]},[],[conflict.path])).find(item=>item.id===sessionId);
  if(!source)throw new ClusterV2HttpError(409,'Local conflict history could not be read');
  return forkLocalConversation(project,engine,sessionId,'[Local fork]',viewer,project,{source,validate:source=>{
   const row=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peerId,projectId,engine,sessionId) as ConflictRow|undefined;
   if(!row)throw new ClusterV2HttpError(409,'This conversation no longer needs review');
   const adapter=getHarness(engine),file=adapter.paths.transcriptFile?.(source.path);
   if(file!==row.path||!lstatSync(file).isFile()||lstatSync(file).isSymbolicLink()||createHash('sha256').update(readFileSync(file)).digest('hex')!==row.localHash)throw new ClusterV2HttpError(409,'Local history changed; check again before forking');
   for(const segment of source.segments??[{engine,sessionId}]){
    const live=findHarnessSession(projectId,segment.engine,segment.sessionId);
    if(live&&harnessSessionBusy(live))throw new ClusterV2HttpError(409,'Stop this conversation before forking its conflicting history');
   }
  }});
 }));
}

export function assertSharedTranscriptReady(projectId:string,sessionPath:string,ownerNodeId?:string,signal?:AbortSignal):Promise<void>{
 return withProjectRuntime(projectId,()=>assertSharedTranscriptReadyNow(projectId,sessionPath,ownerNodeId,signal));
}
async function assertSharedTranscriptReadyNow(projectId:string,sessionPath:string,ownerNodeId?:string,signal?:AbortSignal):Promise<void>{
 signal?.throwIfAborted();
 const db=await clusterV2Database(),local=await getClusterNode();ensureSchema(db);
 const adapter=harnessForSessionPath(sessionPath),sessionId=adapter.paths.sessionId(sessionPath);
 if(!sessionId)throw new Error('Conversation has no transcript identity');
 const ownership=await getConversationOwnership(adapter.id,sessionId);
 const sourceId=ownerNodeId??ownership?.ownerNodeId;
 if(!sourceId||sourceId===local.id)return;
 const peer=replicationPeers(db,local.id).find(peer=>peer.nodeId===sourceId);
 if(!peer||!mayShareProject(db,local.id,peer.nodeId,projectId))throw new Error('Conversation owner is unavailable');
 const target='/api/cluster/v2/transcripts?'+new URLSearchParams({projectId,engine:adapter.id,sessionId});
 const payload=inventorySchema.parse(await(await peerGet(peer,target,{},signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):undefined)).json());
 const entry=payload.entries.find(entry=>entry.engine===adapter.id&&entry.sessionId===sessionId);
 if(!entry)throw new Error('Conversation transcript is not available on its owner');
 await receiveTranscript(db,peer,projectId,entry,signal);
 // A destination may already have later entries. It is ready when it holds
 // every advertised owner byte; requiring equal lengths strands a safe extension.
 const destination=path.resolve(adapter.sync.transcriptRoot(),entry.relativePath),info=await stat(destination);
 if(info.size<entry.size||await fileHash(destination,{mtimeMs:info.mtimeMs,size:entry.size})!==entry.hash)throw new Error('Conversation transcript is not synchronized on this node');
}

/** Pulls one conversation from the peer that just ended a run in it, instead of waiting up
    to PULL_INTERVAL_MS for the periodic pull. An owner that ignores the filter answers with
    its whole inventory, which still contains the entry. Each inventory costs the owner a
    catalog build, so a catch-up already under way is joined rather than repeated. */
const activeCatchUps=new Map<string,Promise<void>>();
export function catchUpSharedTranscript(peerId:string,engine:string,sessionId:string):Promise<void>{
 const key=JSON.stringify([peerId,engine,sessionId]),active=activeCatchUps.get(key);
 if(active)return active;
 const run=catchUpSharedTranscriptNow(peerId,engine,sessionId).finally(()=>activeCatchUps.delete(key));
 activeCatchUps.set(key,run);
 return run;
}
async function catchUpSharedTranscriptNow(peerId:string,engine:string,sessionId:string):Promise<void>{
 const db=await clusterV2Database(),local=await getClusterNode();ensureSchema(db);ensureConversationRecordSchema(db);
 const peer=replicationPeers(db,local.id).find(peer=>peer.nodeId===peerId);
 if(!peer)return;
 // A transcript can arrive before its conversation metadata. Its receipt already names the shared project.
 const projects=db.prepare('SELECT project_id FROM conversation_records WHERE engine=? AND session_id=? UNION SELECT project_id FROM cluster_v2_transcript_receipts WHERE peer_id=? AND engine=? AND session_id=?').all(engine,sessionId,peerId,engine,sessionId) as unknown as Array<{project_id:string}>;
 for(const {project_id:projectId} of projects){
  if(!mayShareProject(db,local.id,peer.nodeId,projectId)||!await getProject(projectId))continue;
  const target='/api/cluster/v2/transcripts?'+new URLSearchParams({projectId,engine,sessionId});
  const entry=inventorySchema.parse(await(await peerGet(peer,target)).json()).entries.find(entry=>entry.engine===engine&&entry.sessionId===sessionId);
  if(entry)await receiveTranscript(db,peer,projectId,entry);
 }
}

let activeFlush:Promise<void>|undefined;
/** Whether a pull pass is under way. The two-second timer starts no pass while one runs: joining it only added a slow-operation line per tick for one pass waiting on a peer. */
export function sharedTranscriptFlushActive():boolean{return activeFlush!==undefined;}
export function flushSharedTranscripts():Promise<void>{
 if(!activeFlush)activeFlush=runSharedTranscripts().finally(()=>{activeFlush=undefined;});
 return activeFlush;
}
const conflictVersion=(row:Pick<ConflictRow,'remoteHash'|'localHash'>)=>createHash('sha256').update(`${row.localHash}\n${row.remoteHash}`).digest('hex');
export const transcriptConflictSchema=transcriptQuery.required().extend({
 projectName:z.string().nullable(),detectedAt:z.string(),title:z.string().optional(),version:z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
type TranscriptConflict=z.infer<typeof transcriptConflictSchema>;
export function sharedTranscriptStatus(db:DatabaseSync,local:string,peer:string):{pending:number;error?:string;conflicts?:TranscriptConflict[]}{
 ensureSchema(db);
 const projects=sharedProjectIds(db,local,peer).filter(id=>db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)&&projectMetadataVisible(db,local,id));
 // Keep policy/history markers, but discard local sync state for ineligible rows.
 const eligible=new Set(projects);
 for(const table of ['cluster_v2_transcript_errors','cluster_v2_transcript_progress']){
  const rows=db.prepare(`SELECT project_id FROM ${table} WHERE peer_id=?`).all(peer) as Array<{project_id:string}>;
  for(const row of rows)if(!eligible.has(row.project_id))db.prepare(`DELETE FROM ${table} WHERE peer_id=? AND project_id=?`).run(peer,row.project_id);
 }
 const errors=db.prepare(`SELECT e.project_id,p.name,e.error FROM cluster_v2_transcript_errors e
  LEFT JOIN projects p ON p.id=e.project_id WHERE e.peer_id=? ORDER BY p.name,e.project_id`).all(peer) as unknown as Array<{project_id:string;name:string|null;error:string}>;
 const failures=errors.filter(error=>projects.includes(error.project_id));
 const pending=projects.filter(id=>!db.prepare('SELECT 1 FROM cluster_v2_transcript_progress WHERE peer_id=? AND project_id=?').get(peer,id)).length;
 const details=failures.slice(0,10).map(row=>`${row.name??row.project_id}: ${row.error}`);
 if(failures.length>10)details.push(`And ${failures.length-10} more projects.`);
 // Named one by one, so each can be reviewed and settled from the twin's panel.
 const conflicts=(db.prepare(`SELECT c.project_id projectId,p.name projectName,c.engine,c.session_id sessionId,c.detected_at detectedAt,c.local_hash localHash,c.remote_hash remoteHash FROM cluster_v2_transcript_conflicts c
  LEFT JOIN projects p ON p.id=c.project_id WHERE c.peer_id=? ORDER BY p.name,c.detected_at,c.session_id`).all(peer) as unknown as Array<TranscriptConflict & Pick<ConflictRow,'localHash'|'remoteHash'>>)
  .filter(row=>eligible.has(row.projectId)).map(({localHash,remoteHash,...row})=>({...row,version:conflictVersion({localHash,remoteHash})}));
 return {pending,...(failures.length?{error:`Conversation history sync failed:\n${details.join('\n')}`}:{}),...(conflicts.length?{conflicts}:{})};
}
/** The reviewed answer for a conversation both machines continued: take its owner's history.
    This machine's version is saved next to the kept copy first, so nothing is lost. */
type RemoteReview={version:string;ownerEpoch:number};
export async function acceptOwnerTranscript(peerId:string,projectId:string,engine:string,sessionId:string,signal?:AbortSignal,review?:RemoteReview):Promise<{saved:string}>{
 const db=await clusterV2Database();ensureSchema(db);
 return oneAtATime(peerId,engine,sessionId,()=>acceptOwnerTranscriptNow(db,peerId,projectId,engine,sessionId,signal,review));
}
/** For a caller that already holds this conversation's turn in oneAtATime. */
async function acceptOwnerTranscriptNow(db:DatabaseSync,peerId:string,projectId:string,engine:string,sessionId:string,signal?:AbortSignal,review?:RemoteReview):Promise<{saved:string}>{
 signal?.throwIfAborted();
 await sharedTranscriptProject(peerId,projectId);
 const row=db.prepare(`SELECT ${conflictColumns} FROM cluster_v2_transcript_conflicts WHERE ${conflictKey}`).get(peerId,projectId,engine,sessionId) as ConflictRow|undefined;
 if(!row)throw new ClusterV2HttpError(404,'This conversation no longer needs review');
 const ownership=await getConversationOwnership(engine,sessionId);
 if(ownership&&ownership.ownerNodeId!==peerId)throw new ClusterV2HttpError(409,'This conversation now belongs to another machine; check again');
 if(review&&(ownership?.status!=='owned'||ownership.epoch!==review.ownerEpoch||conflictVersion(row)!==review.version))
  throw new ClusterV2HttpError(409,'The history or conversation owner changed; check again');
 const existing=await lstat(row.path).catch(()=>undefined),held=await lstat(row.artifact).catch(()=>undefined);
 if(!existing?.isFile()||await fileHash(row.path,existing)!==row.localHash)throw new ClusterV2HttpError(409,'This machine\'s copy changed since it was compared; check again');
 if(!held?.isFile()||await fileHash(row.artifact,held)!==row.remoteHash){
  // Without the kept copy there is nothing to install; the next pull fetches it again.
  await clearConflict(db,peerId,projectId,engine,sessionId);
  throw new ClusterV2HttpError(409,'The other machine\'s copy is being fetched again; check again shortly');
 }
 const saved=path.resolve(conflictFile(peerId,engine,sessionId,`.local-${new Date().toISOString().replace(/[:.]/g,'-')}`)),temporary=`${row.path}.${randomUUID()}.tmp`;
 const dataRoot=path.resolve(resolveDataDirectory());
 if(!saved.startsWith(`${dataRoot}${path.sep}`))throw new ClusterV2HttpError(400,'Invalid conflict backup path');
 await copyFile(row.path,saved,constants.COPYFILE_EXCL);
 try{
  await copyFile(row.artifact,temporary,constants.COPYFILE_EXCL);
  const current=await stat(row.path);
  if(current.size!==existing.size||current.mtimeMs!==existing.mtimeMs)throw new ClusterV2HttpError(409,'This machine\'s copy changed since it was compared; check again');
  if(review){
   const owner=await getConversationOwnership(engine,sessionId);
   if(owner?.ownerNodeId!==peerId||owner.status!=='owned'||owner.epoch!==review.ownerEpoch)
    throw new ClusterV2HttpError(409,'The conversation owner changed; check again');
  }
  signal?.throwIfAborted();
  await rename(temporary,row.path);
 }finally{await rm(temporary,{force:true});}
 db.prepare('INSERT OR REPLACE INTO cluster_v2_transcript_receipts VALUES(?,?,?,?,?,?)').run(peerId,projectId,engine,sessionId,row.path,row.remoteHash);
 await clearConflict(db,peerId,projectId,engine,sessionId);
 // The project's report clears now rather than at its next pull, unless another conversation still differs.
 if(!db.prepare('SELECT 1 FROM cluster_v2_transcript_conflicts WHERE peer_id=? AND project_id=?').get(peerId,projectId))
  db.prepare('DELETE FROM cluster_v2_transcript_errors WHERE peer_id=? AND project_id=? AND error=?').run(peerId,projectId,new DivergentTranscriptError().message);
 pulledAt.delete(`${peerId}\n${projectId}`);
 clearHarnessSessionCache(projectId);
 return {saved};
}
/** Each inventory makes the peer build that project's full conversation catalog, and the
    administration flush runs every 2 s: pulling on every flush kept a large project's
    catalog rebuilding nonstop on the peer, starving everything else it served. */
/** The least time between two pulls of one project from one peer, however often it says it changed. */
const PULL_INTERVAL_MS=30_000;
/** A project whose owner announced nothing is still pulled this often: an owner on an older release
    sends no notice, and a file watcher can miss a change. Every project used to be pulled from every
    peer every 30 seconds, changed or not; one pass took 7 s at the median and over a minute at worst. */
const UNCHANGED_PULL_INTERVAL_MS=10*60_000;
/** Peer and project pairs whose owner said its conversations changed since the last pull. */
const changed=new Set<string>();
const changedSchema=z.union([z.object({projectIds:z.array(z.string().min(1).max(300)).min(1).max(1000)}).strict(),z.object({all:z.literal(true)}).strict()]);
/** A peer says conversations of these projects changed on it: they are pulled on the next pass. */
export async function sharedTranscriptsChanged(peer:string,input:unknown):Promise<void>{
 const body=changedSchema.parse(input),db=await clusterV2Database(),local=await getClusterNode();
 const shared=sharedProjectIds(db,local.id,peer);
 for(const id of 'all' in body?shared:body.projectIds.filter(id=>shared.includes(id)))changed.add(`${peer}\n${id}`);
}
/** How long changes of one project collect before its peers are told (a running conversation changes constantly). */
const NOTICE_DELAY_MS=5_000;
const notices=new Map<string,NodeJS.Timeout>();
let announcing=false;
/** Tells the peers a project is shared with that its conversations changed, so they need not ask on a timer. */
function announceTranscriptChanges():void{
 if(announcing)return;
 announcing=true;
 onSessionListingChange((projectId,cause)=>{
  // An event another machine sent, or a notice to the pages, did not change this machine's transcripts.
  if(cause!=='local')return;
  const key=projectId??'';
  if(notices.has(key))return;
  const timer=setTimeout(()=>{notices.delete(key);void sendTranscriptNotice(projectId).catch(error=>console.warn('Conversation change notice failed',error));},NOTICE_DELAY_MS);
  timer.unref();notices.set(key,timer);
 });
}
async function sendTranscriptNotice(projectId:string|undefined):Promise<void>{
 const db=await clusterV2Database(),local=await getClusterNode();
 await Promise.all(presentReplicationPeers(db,local.id).map(async peer=>{
  if(projectId&&!sharedProjectIds(db,local.id,peer.nodeId).includes(projectId))return;
  // A peer on an older release has no such route; it keeps asking on its own timer.
  await signedPeerPost(peer,'/api/cluster/v2/transcripts/changed',projectId?{projectIds:[projectId]}:{all:true}).catch(()=>undefined);
 }));
}
/** A large project's inventory (thousands of conversations) takes the owner up to 15 s to build and
    then crosses a relay; 30 s for the whole answer failed Contigos and Joint Bob on every pass. */
const INVENTORY_PULL_TIMEOUT_MS=2*60*1000;
const pulledAt=new Map<string,number>();
export function resetSharedTranscriptPulls():void{pulledAt.clear();}
async function runSharedTranscripts():Promise<void>{
 const db=await clusterV2Database(),local=await getClusterNode();ensureSchema(db);
 announceTranscriptChanges();
 const eligible=async(peer:string,id:string)=>mayShareProject(db,local.id,peer,id)&&Boolean(await getProject(id));
 for(const peer of presentReplicationPeers(db,local.id))for(const projectId of sharedProjectIds(db,local.id,peer.nodeId)){const key=`${peer.nodeId}\n${projectId}`;try{
  // Decided before the project is read: this runs for every peer and project every two seconds.
  const age=Date.now()-(pulledAt.get(key)??0);
  if(age<PULL_INTERVAL_MS||(!changed.has(key)&&age<UNCHANGED_PULL_INTERVAL_MS))continue;
  if(!await getProject(projectId))continue;
  pulledAt.set(key,Date.now());changed.delete(key);
  const target='/api/cluster/v2/transcripts?'+new URLSearchParams({projectId});
  // A peer known to be down is skipped until its next probe instead of waited on.
  const payload=inventorySchema.parse(await(await whilePeerOptional(()=>peerGet(peer,target,{},AbortSignal.timeout(INVENTORY_PULL_TIMEOUT_MS)))).json());
  // A conversation its owner no longer offers (deleted there, or no longer shared) has nothing left to settle.
  const offered=new Set(payload.entries.map(entry=>`${entry.engine}\n${entry.sessionId}`));
  for(const row of db.prepare('SELECT engine,session_id sessionId FROM cluster_v2_transcript_conflicts WHERE peer_id=? AND project_id=?').all(peer.nodeId,projectId) as unknown as Array<{engine:string;sessionId:string}>)
   if(!offered.has(`${row.engine}\n${row.sessionId}`))await clearConflict(db,peer.nodeId,projectId,row.engine,row.sessionId);
  // One transcript that keeps failing (still growing, edited here) must not hold back the rest; a peer that stops answering ends the pass.
  let failure:unknown;
  for(const entry of payload.entries)try{await receiveTranscript(db,peer,projectId,entry);}catch(error){failure??=error;if(isPeerUnreachable(error))break;}
  if(failure)throw failure;
  if(await eligible(peer.nodeId,projectId)){
   db.prepare('DELETE FROM cluster_v2_transcript_errors WHERE peer_id=? AND project_id=?').run(peer.nodeId,projectId);
   db.prepare('INSERT OR IGNORE INTO cluster_v2_transcript_progress VALUES(?,?)').run(peer.nodeId,projectId);
  }
 }catch(error){
  // A peer in backoff was not asked, which says nothing about this project: its last result
  // stands, and it is pulled as soon as the peer answers instead of a full interval later.
  if(error instanceof PeerUnreachableError){pulledAt.delete(key);continue;}
  if(await eligible(peer.nodeId,projectId))db.prepare('INSERT OR REPLACE INTO cluster_v2_transcript_errors VALUES(?,?,?)').run(peer.nodeId,projectId,error instanceof Error?error.message:'Transcript transfer failed');
 }}
}
