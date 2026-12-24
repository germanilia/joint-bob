// Stands between the Bob Master test app and its helper. It starts the helper of this checkout, passes each request
// and each answer on, and writes both to a private log. Two things it changes:
// - the helper skips saving history and learning flows. Only memory scenarios learn preferences, always in the
//   private test folder. The installed app's memory is never read or written.
// - the settings it hands the test app have pictures off, and a decision to read the window from a picture is
//   refused, so that a test copy never takes a picture of the screen: macOS asks the person about each new program
//   that does. A scenario can choose the recognizer of this Mac for its recordings.
// With a plan file (BOB_LIVE_PLAN of run.sh), the steps in that file stand in for the helper's plan of the first
// request, once: given steps are carried out in the real windows, such as a flow learned from an earlier run.
// Started by the app as: node bridge-tap.mjs --stream ID --steps [--warm] or --serve --steps.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { createInterface } from "node:readline";

const here = new URL(".", import.meta.url).pathname;
const { cli, log, plan, memory, voice } = JSON.parse(readFileSync(here + "tap-config.json", "utf8"));
const args = process.argv.slice(2);
const serve = args.includes("--serve");
const id = serve ? undefined : args[args.indexOf("--stream") + 1];
const began = Date.now();
const note = entry => appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), ...(id ? { id } : {}), ms: Date.now() - began, ...entry }) + "\n", { mode: 0o600 });

// Voice is a continuous binary stream. Pass it straight to the real recognizer without logging audio.
if (args.includes("--ears")) {
  const ears = spawn(process.execPath, [cli, ...args], { stdio: ["inherit", "inherit", "ignore"] });
  const code = await new Promise(resolve => ears.once("exit", resolve));
  process.exit(code ?? 1);
}

const child = spawn(process.execPath, [cli, ...args, "--live-test"], { cwd: here, stdio: ["pipe", "pipe", "ignore"] });
const givenReqs = new Set();
let givenSingle = false;

function passed(line) {
  if (!line.startsWith("BOB_MASTER ")) return line;
  const cut = line.indexOf(" ", 11) + 1;
  const req = line.slice(11, cut - 1);
  let frame;
  try { frame = JSON.parse(line.slice(cut)); } catch { note({ dir: "answer", ...(serve ? { req } : {}), frame: { unreadable: line.length } }); return line; }
  if (frame.config) {
    frame.config.pictures = false;
    frame.config.sight = false;
    if (voice) frame.config.voice = voice;
    line = line.slice(0, cut) + JSON.stringify(frame);
  }
  // Reading a window from a picture of it takes a picture of the screen too.
  if (frame.decision?.kind === "look") {
    note({ dir: "answer", ...(serve ? { req } : {}), frame, refused: "look" });
    return line.slice(0, cut) + JSON.stringify({ error: "The live test takes no pictures of the screen, and the model asked to read the window from one." });
  }
  const replace = (serve ? givenReqs.has(req) : givenSingle) && (frame.steps || frame.reply !== undefined);
  if (replace && existsSync(plan)) {
    givenReqs.delete(req);
    givenSingle = false;
    const steps = JSON.parse(readFileSync(plan, "utf8"));
    renameSync(plan, plan + ".used");
    note({ dir: "answer", ...(serve ? { req } : {}), frame, replacedBy: steps });
    const { reply: _, ...rest } = frame;
    return line.slice(0, cut) + JSON.stringify({ ...rest, steps });
  }
  note({ dir: "answer", ...(serve ? { req } : {}), frame });
  return line;
}

if (serve) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", line => {
    if (!line.trim()) return;
    let envelope;
    try { envelope = JSON.parse(line); } catch { child.stdin.write(line + "\n"); return; }
    const { req, payload } = envelope;
    if (payload !== undefined) {
      note({ dir: "request", req, request: payload });
      if (payload?.op === "record" && !memory) {
        process.stdout.write(`BOB_MASTER ${req} {}\n`);
        return;
      }
      if (payload?.op === "plan" && payload.probe !== true && Boolean(plan) && existsSync(plan)) givenReqs.add(req);
    }
    child.stdin.write(line + "\n");
  });
  rl.on("close", () => child.stdin.end());
} else {
  let input = "", held = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { input += chunk; });
  process.stdin.on("end", () => {
    if (!input) { child.stdin.end(); return; }
    let request;
    try { request = JSON.parse(input); } catch { request = { unreadable: input.length }; }
    note({ dir: "request", request });
    if (request.op === "record" && !memory) {
      held = true;
      child.kill();
      process.stdout.write(`BOB_MASTER ${id} {}\n`, () => process.exit(0));
      return;
    }
    // A probe asks while the person may still be speaking. The plan file answers the request itself.
    givenSingle = request.op === "plan" && request.probe !== true && Boolean(plan) && existsSync(plan);
    child.stdin.end(input);
  });
  child.on("exit", code => {
    if (held) return;
    if (pending) process.stdout.write(passed(pending));
    process.stdout.write("", () => process.exit(code ?? 0));
  });
}

let pending = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", chunk => {
  pending += chunk;
  let end;
  while ((end = pending.indexOf("\n")) >= 0) {
    process.stdout.write(passed(pending.slice(0, end)) + "\n");
    pending = pending.slice(end + 1);
  }
});
if (serve) {
  child.on("exit", code => {
    if (pending) process.stdout.write(passed(pending));
    process.stdout.write("", () => process.exit(code ?? 0));
  });
}
