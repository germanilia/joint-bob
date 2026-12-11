import { settingsDatabase } from './settings-store.js';

function db() {
  const db = settingsDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_local_state(project TEXT NOT NULL,id TEXT NOT NULL,last_use INTEGER NOT NULL,fenced INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(project,id))`);
  return db;
}
export function localWorkspaceState(project:string,id:string) {
  return db().prepare('SELECT last_use AS lastUse,fenced FROM workspace_local_state WHERE project=? AND id=?').get(project,id) as {lastUse:number;fenced:number}|undefined;
}
export function touchLocalWorkspace(project:string,id:string) {
  db().prepare('INSERT INTO workspace_local_state(project,id,last_use) VALUES(?,?,?) ON CONFLICT(project,id) DO UPDATE SET last_use=excluded.last_use').run(project,id,Date.now());
}
export function fenceLocalWorkspace(project:string,id:string,fenced:boolean) {
  db().prepare('INSERT INTO workspace_local_state(project,id,last_use,fenced) VALUES(?,?,?,?) ON CONFLICT(project,id) DO UPDATE SET fenced=excluded.fenced').run(project,id,Date.now(),Number(fenced));
}
