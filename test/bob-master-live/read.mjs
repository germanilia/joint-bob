// A short account of a live test of Bob Master with the person's own words hidden: names of meetings, subjects and
// the text of pages become blocks, word by word. A word stays when it is a word of Bob's own flow files (the names of
// menus, buttons and views), of Bob's own messages (the string literals of its sources), or one of the general words
// below. Digits and punctuation stay.
// Usage: node test/bob-master-live/read.mjs summary OUT_DIR             (reads events.jsonl and tap.jsonl there)
//        node test/bob-master-live/read.mjs controls OUT_DIR N [ROLE…]  (the controls of the N-th in-window decision)
import { readdirSync, readFileSync, statSync } from "node:fs";

const root = new URL("../../", import.meta.url).pathname;
const known = new Set(("am pm monday tuesday wednesday thursday friday saturday sunday january february march april may june july august " +
  "september october november december mon tue wed thu fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec event events busy free tentative " +
  "all day minutes minute hours hour bob live test untitled calendar reminder reminders organizer location attendees required optional teams meeting " +
  "online recurring private show as starts ends start end date time title save close cancel delete edit discard yes no ok done more less details " +
  "price rating stars star sold reviews review cart shipping delivery orders order buy now store flight flights stops stop nonstop " +
  "departure arrival return round trip one way economy business class adults passengers airline airlines duration cheapest best fastest sort filter " +
  "results result page further down up loading select selected choose option options color size quantity created updated moved changed deleted " +
  "added opened found saved set scheduled has have had there here it its is are was were be been not none no any some each every first second third " +
  "from to at on in of and or but the a an for with this that these those you your my me i we they he she them his her their what which who when where " +
  "how why do does did can could would should will shall may might must so then than too very just only also still already yet again").split(/\s+/));
const walk = dir => readdirSync(dir).flatMap(name => { const path = dir + "/" + name; return statSync(path).isDirectory() ? walk(path) : [path]; });
for (const file of walk(root + "scripts/bob-master/flows")) {
  if (file.endsWith(".md")) for (const word of readFileSync(file, "utf8").toLowerCase().split(/[^a-z]+/)) if (word.length > 1) known.add(word);
}
for (const file of [...walk(root + "scripts/bob-master"), ...walk(root + "src/bob-master")]) {
  if (!/\.(swift|ts)$/.test(file)) continue;
  for (const literal of readFileSync(file, "utf8").match(/"(?:[^"\\\n]|\\.)*"/g) ?? []) {
    for (const word of literal.toLowerCase().split(/[^a-z]+/)) if (word.length > 1) known.add(word);
  }
}
// Names of people in Bob's own tests and examples are not general words.
for (const word of ["dana", "levi", "tom", "baker", "alex", "sam", "maria", "john", "smith"]) known.delete(word);
// Words only the test's own items carry, such as the title of its calendar entry, stay readable.
const markers = (process.env.BOB_LIVE_MARKERS ?? "").split(",").filter(Boolean);
function mask(text) {
  return String(text ?? "").replace(/[\p{L}][\p{L}\p{M}'’]*/gu, word =>
    known.has(word.toLowerCase()) || markers.some(marker => marker.includes(word)) ? word : "▒".repeat(Math.min(word.length, 6)));
}

const [mode, folder, ...rest] = process.argv.slice(2);
if (!["summary", "controls"].includes(mode) || !folder) {
  console.error("Usage: node test/bob-master-live/read.mjs summary OUT_DIR | controls OUT_DIR N [ROLE…]");
  process.exit(1);
}
const cut = (text, most) => { const flat = String(text ?? "").replace(/\s+/g, " "); return flat.length > most ? flat.slice(0, most) + "…(" + flat.length + ")" : flat; };
const safe = (text, most) => cut(mask(text), most);
const lines = file => readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
const tap = lines(folder + "/tap.jsonl");

if (mode === "controls") {
  const asked = tap.filter(entry => entry.dir === "request" && entry.request?.op === "interact").at(Number(rest[0] ?? 0));
  const input = asked.request.interaction, roles = rest.slice(1);
  console.log("app", input.appName, "| site", input.site, "| controls", input.controls.length, "| completed", JSON.stringify(input.completed.map(done => [done.kind, done.changed])), "| newVisibleText", input.newVisibleText?.length ?? 0);
  const count = {};
  for (const control of input.controls) count[control.role] = (count[control.role] ?? 0) + 1;
  console.log("roles", JSON.stringify(count));
  for (const [index, control] of input.controls.entries()) {
    if (roles.length && !roles.includes(control.role)) continue;
    console.log(String(index).padStart(3), control.role.padEnd(16), control.actions.join(",").padEnd(30), (control.state ?? "").padEnd(10), safe(control.label, 90));
  }
  process.exit(0);
}

console.log("== what the test app saw");
for (const { t, event, detail } of lines(folder + "/events.jsonl")) {
  const own = ["say", "hear", "config", "asking-before", "front", "front-again", "probe", "system-dialog", "done", "timeout"].includes(event);
  console.log(String(t).padStart(7), event.padEnd(7), own ? cut(detail, 300) : safe(detail, event === "result" ? 700 : 260));
}
console.log("\n== helper requests");
const requests = new Map();
for (const entry of tap) {
  if (entry.dir === "request") { requests.set(entry.id, entry); continue; }
  const asked = requests.get(entry.id), request = asked?.request ?? {}, frame = entry.frame;
  const took = entry.ms - (asked?.ms ?? 0);
  const head = (asked?.at ?? entry.at).slice(11, 23) + " " + String(request.op ?? "?").padEnd(9);
  if (frame.progress) { console.log(head, "progress:", safe(frame.progress, 80)); continue; }
  if (frame.earlyStep) { console.log(head, "early step:", JSON.stringify({ ...frame.earlyStep, goal: undefined }), "| route", safe(JSON.stringify(frame.route ?? []), 200)); continue; }
  if (request.op === "config" || request.op === "record") continue;
  if (request.op === "interact") {
    const state = request.interaction ?? {}, controls = state.controls ?? [], decision = frame.decision ?? {};
    const chosen = decision.index === undefined ? "" : " #" + decision.index + " " + (controls[decision.index]?.role ?? "?") + " “" + safe(controls[decision.index]?.label, 60) + "”";
    const value = decision.value === undefined ? "" : " · value “" + safe(decision.value, 60) + "”";
    console.log(head, "in " + (state.appName ?? state.target) + (state.site ? " @" + state.site : "") + " | " + controls.length + " controls"
      + (state.holding ? " | carrying " + state.holding.length + " chars" : "") + " | new text " + (state.newVisibleText?.length ?? 0)
      + " | done: " + (state.completed ?? []).map(done => done.kind + (done.changed === false ? "(no change)" : "") + " “" + safe(done.label, 30) + "”" + (done.verifiedInput ? "=“" + safe(done.verifiedInput, 24) + "”" : "")).join(", "));
    console.log(" ".repeat(22) + "→ " + (frame.error ? "ERROR " + safe(frame.error, 220) : decision.kind + chosen + value + (decision.reply ? " · " + safe(decision.reply, 300) : "")
      + (decision.links !== undefined ? " · links " + decision.links : "") + (decision.irreversible ? " · IRREVERSIBLE" : "")) + (entry.refused ? " [refused by the test]" : ""), "|", took + " ms");
    continue;
  }
  const shown = { ...request };
  for (const key of ["plannerKey", "history", "menu", "open", "systemApps", "named", "linkTitles", "page", "image", "interaction", "turn", "have", "apps"]) {
    if (shown[key] !== undefined) shown[key] = Array.isArray(shown[key]) ? shown[key].length + " items" : typeof shown[key] === "string" ? shown[key].length + " chars" : "…";
  }
  if (shown.text) shown.text = cut(shown.text, 200);
  console.log(head, cut(JSON.stringify(shown), 400));
  const answer = frame.error ? "ERROR " + safe(frame.error, 300)
    : [frame.route ? "route " + safe(JSON.stringify(frame.route), 300) : "", frame.steps ? "steps " + cut(JSON.stringify(frame.steps.map(step => ({ ...step, goal: step.goal ? cut(step.goal, 120) : undefined }))), 700) : "",
      frame.reply ? "reply " + safe(frame.reply, 400) : "", frame.linkIndices ? "links chosen " + frame.linkIndices.length : "", frame.decision ? "decision " + safe(JSON.stringify(frame.decision), 200) : ""]
      .filter(Boolean).join(" | ");
  console.log(" ".repeat(22) + "→ " + (answer || cut(JSON.stringify({ ...frame, config: undefined }), 200)), "|", took + " ms");
}
