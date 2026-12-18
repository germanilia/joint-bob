import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import type WebSocket from "ws";
import { masterStepsSchema } from "../bob-master/core.js";
import { windowSocket } from "../bob-master/window.js";
import { resolveDataDirectory } from "../data-directory.js";
import { sessionForId } from "../auth.js";
import { isNodeAdmin } from "./admin.js";

const windows = new Map<WebSocket, { sessionId: string; standalone: boolean }>();

function deliver(connection: Socket, body: string) {
  let data;
  try { data = JSON.parse(body); }
  catch { connection.end("invalid"); return; }
  const result = masterStepsSchema.safeParse([data]);
  if (!result.success || result.data[0].kind !== "bob") { connection.end("invalid"); return; }
  const visible = [...windows].filter(([ws, client]) => {
    const session = sessionForId(client.sessionId);
    return ws.readyState === ws.OPEN && session && !session.mustChangePassword && isNodeAdmin(session);
  });
  if (!visible.length) { connection.end("unavailable"); return; }
  const apps = visible.filter(([, client]) => client.standalone);
  const candidates = apps.length ? apps : visible;
  const [ws, selected] = candidates[candidates.length - 1];
  if (candidates.some(([, client]) => client.sessionId !== selected.sessionId)) { connection.end("ambiguous"); return; }
  const id = randomUUID();
  const confirm = (message: WebSocket.RawData) => {
    if (!connection.writable) return;
    const text = message.toString();
    // A project lookup adds how it ended, never the name it looked for.
    if ([id, id + ":opened", id + ":choices", id + ":none"].includes(text)) {
      connection.end((selected.standalone ? "standalone" : "accepted") + text.slice(id.length));
    }
    if (text === "hidden:" + id) connection.end("unavailable");
  };
  ws.on("message", confirm);
  connection.once("close", () => ws.off("message", confirm));
  ws.send(JSON.stringify({ id, step: result.data[0] }));
}

const listener = createServer({ allowHalfOpen: true }, connection => {
  connection.setTimeout(11_000, () => connection.destroy());
  connection.on("error", () => connection.destroy());
  connection.setEncoding("utf8");
  let body = "";
  connection.on("data", chunk => {
    body += chunk;
    if (body.length > 4096) connection.destroy();
  });
  connection.once("end", () => deliver(connection, body));
});
listener.on("error", error => {
  console.error("Bob Master window connection failed", error.message);
  for (const ws of windows.keys()) ws.close(1011, "Window connection unavailable");
});

export function attachMasterWindow(ws: WebSocket, sessionId: string, standalone: boolean) {
  const activate = () => {
    if (ws.readyState !== ws.OPEN) return;
    windows.delete(ws);
    windows.set(ws, { sessionId, standalone });
  };
  ws.on("message", message => { if (message.toString() === "focus") activate(); });
  ws.once("close", () => windows.delete(ws));
  const ready = () => { activate(); if (ws.readyState === ws.OPEN) ws.send("ready"); };
  if (listener.listening) { ready(); return; }
  const path = windowSocket(resolveDataDirectory());
  // A node has one owner of the data directory. A crash can leave its socket behind.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  listener.listen(path).unref();
  chmodSync(path, 0o600);
  ready();
}
