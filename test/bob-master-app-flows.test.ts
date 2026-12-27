import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { indexText, listTopics } from "../src/control-center/memory-store.js";
import { appAliases, appFlowRoot, appRoutines, builtInFlows, compilePhrase, flowTopicSchema, linkSchemes, loadAppFlows, matchFlow, namedApps, namedWebsites, placedFlow,
  siteHome, siteSearch, titledFor, wayAsked, type FlowContext, type FlowMatch, type FlowTopic } from "../src/bob-master/app-flows.js";
import { masterSettingsSchema, masterStepsSchema, resolveMasterRequest } from "../src/bob-master/core.js";

const topic = (name: string, body: object): FlowTopic => ({ ...flowTopicSchema.parse(body), name, description: name });
const tunes = topic("tunes", { app: "Tunes", ids: ["org.test.Tunes"], names: ["tunes player"], flows: [
  { id: "pause", say: "Pause the music", phrases: ["pause [music|it]"], steps: [{ menu: ["Playback → Pause"], stay: true, else: "Nothing is playing." }] },
  { id: "settings", say: "Open the settings", phrases: ["[open] settings"], steps: [{ menu: ["Tunes → Settings…", "Tunes → Preferences…"], keys: "cmd+comma" }] },
  { id: "play", say: "Find music and play it", front: true, anywhere: true, phrases: ["(play|put on) [some] {input}"],
    steps: [{ link: "spotify:search:{{input}}" }, { work: true }] },
  { id: "find", say: "Search for music", phrases: ["(search|look) [for] {input}"], steps: [{ type: "{{input}}", via: ["Edit → Search"], submit: true }] },
  { id: "album", say: "Go to an album", phrases: ["go to album {input}"], steps: [{ type: "{{input}}", via: ["Go → Go to Album"], submit: true, names: "folder" }] },
  { id: "party", say: "Start a party", phrases: ["start party"], steps: [{ keys: "cmd+shift+p" }] },
  { id: "louder", say: "Turn its own volume up", front: false, phrases: ["volume up", "louder"], steps: [{ menu: ["Playback → Volume Up"], stay: true }] },
] });
// An app whose own name is an everyday word, and one whose name holds another's.
const pad = topic("pad", { app: "Pad", everyday: true, names: ["scratch pad"], ids: ["org.test.Pad"], flows: [
  { id: "page", say: "Start a new page", phrases: ["new page"], steps: [{ menu: ["File → New Page"] }] },
] });
const club = topic("club", { app: "Films Club", sites: ["club.example"], flows: [
  { id: "members", say: "Show the members", phrases: ["[show] members"], steps: [{ page: "https://club.example/members" }] },
] });
const films = topic("films", { app: "Films", sites: ["films.example"], flows: [
  { id: "list", say: "Show the watch list", phrases: ["[show|open] watch list"], steps: [{ page: "https://films.example/list" }] },
  { id: "find", say: "Search for a film", phrases: ["(search|look) [for] {input}"], steps: [{ page: "https://films.example/find?q={{input}}" }, { work: true }] },
] });
const mac = topic("mac", { app: "This Mac", scope: "mac", flows: [
  { id: "next", say: "Skip to the next song", phrases: ["(next|skip) (song|track)"], steps: [{ media: "next" }] },
  { id: "level", say: "Set the volume", phrases: ["[set] volume [to] {level:digits} [percent]"], steps: [{ volume: "{{level}}" }] },
  { id: "louder", say: "Turn the volume up", phrases: ["volume up", "louder"], steps: [{ volume: "up" }] },
  { id: "toggle", say: "Press play or pause", phrases: ["play pause"], steps: [{ media: "toggle" }] },
  { id: "left", say: "Put the window on the left half", phrases: ["[move] window [to] left [half]"], steps: [{ window: "left" }] },
  { id: "wifi", say: "Open the Wi-Fi settings", phrases: ["[open] (wifi|wi-fi) settings"], steps: [{ settings: "Wi-Fi" }] },
] });
const any = topic("any-app", { app: "The app in front", scope: "front", flows: [
  { id: "undo", say: "Undo the last change", phrases: ["undo [it|that]"], steps: [{ menu: ["Edit → Undo"], keys: "cmd+z" }] },
  { id: "rename", say: "Give the document another name", front: true, phrases: ["rename [document|it] to {input}"], steps: [{ type: "{{input}}", via: ["File → Rename"], submit: true }] },
] });
const library = [any, club, films, mac, pad, tunes];
const player = { id: "org.test.Tunes", name: "Tunes", active: false };
const other = { id: "org.test.Other", name: "Other", active: true };
const at = (apps: FlowContext["apps"], more: Partial<FlowContext> = {}): FlowContext => ({ apps, permits: () => true, ...more });
const find = (text: string, context: FlowContext) => matchFlow(text, context, library);

test("a request that names the app runs its flow, wherever the app is", () => {
  const paused = find("In Tunes, pause the music.", at([player, other]));
  assert.deepEqual(paused, { name: "Tunes · Pause the music", app: "Tunes",
    steps: [{ kind: "menu", target: player.id, control: "Playback → Pause", stay: true, ifMissing: "Nothing is playing." }],
    fallback: { kind: "operate", target: player.id, goal: "In Tunes, pause the music." } });
  for (const said of ["pause it on the tunes player app", "open Tunes and pause", "Tunes: pause please", "pause in my tunes", "Tunes, pause the music"]) {
    assert.equal(find(said, at([player, other]))?.name, paused.name, said);
  }
  assert.deepEqual(find("tunes settings", at([player]))?.steps,
    [{ kind: "menu", target: player.id, control: "Tunes → Settings…", options: ["Tunes → Preferences…"], value: "cmd+comma" }]);
  // Words to fill in count once the app is named. The name may also stand in the middle, as a label.
  assert.deepEqual(find("search for old jazz in tunes", at([player, other]))?.steps,
    [{ kind: "type", target: player.id, value: "old jazz", control: "Edit → Search", submit: true }]);
  assert.deepEqual(find("search tunes for old jazz", at([player, other]))?.steps,
    [{ kind: "type", target: player.id, value: "old jazz", control: "Edit → Search", submit: true }]);
  // The app is told that the words name a folder.
  assert.deepEqual(find("go to album blue hills in tunes", at([player, other]))?.steps,
    [{ kind: "type", target: player.id, value: "blue hills", control: "Go → Go to Album", submit: true, names: "folder" }]);
  assert.deepEqual(find("start a tunes party", at([player, other]))?.steps, [{ kind: "keys", target: player.id, value: "cmd+shift+p" }]);
  assert.equal(find("open my tunes settings", at([player, other]))?.name, "Tunes · Open the settings");
  // After "for" or "about" the name is what the request is about, not where it belongs.
  assert.equal(find("look for tunes settings", at([player, other])), undefined);
  assert.equal(find("put on something about tunes settings", at([player, other])), undefined);
  // Nothing runs on a Mac without the app, or in an app the person has not allowed.
  assert.equal(find("in tunes, pause", at([other])), undefined);
  assert.equal(find("in tunes, pause", { apps: [player], permits: () => false }), undefined);
});

test("with the app in front, only a phrase that can mean nothing else runs at once", () => {
  const front = at([{ ...player, active: true }]);
  assert.equal(find("pause", front)?.name, "Tunes · Pause the music");
  assert.deepEqual(find("put on some Nina Simone", front)?.steps, [
    { kind: "link", target: player.id, value: "spotify:search:Nina%20Simone" },
    { kind: "operate", target: player.id, goal: "put on some Nina Simone" }]);
  // A search may be meant for the web, so its flow waits for the app's name.
  assert.equal(find("search for old jazz", front), undefined);
  // Behind another app, the flows wait for the name too: Jev weighs them.
  assert.equal(find("pause", at([player, other])), undefined);
  assert.equal(find("put on some Nina Simone", at([player, other])), undefined);
  // A request that says where it belongs is for no other app.
  assert.equal(find("put on some Nina Simone on Films", front), undefined);
  // Words to fill in are the weakest claim: what the Mac offers under the very same words comes first.
  assert.deepEqual(find("play pause", front)?.steps, [{ kind: "media", target: "playback", value: "toggle" }]);
  // A flow that waits for its app's name leaves the words to the Mac.
  assert.deepEqual(find("volume up", front)?.steps, [{ kind: "volume", target: "output", value: "up" }]);
  assert.equal(find("tunes volume up", front)?.name, "Tunes · Turn its own volume up");
  assert.equal(find("louder in tunes", at([player, other]))?.name, "Tunes · Turn its own volume up");
  // A value that holds a further instruction is not one value, and neither are many words for a search.
  assert.equal(find("put on jazz and then turn it up", front), undefined);
  assert.equal(find("put on jazz. Then open my notes", front), undefined);
  assert.equal(find("search tunes for old jazz and save the first ten in a sheet", at([player, other])), undefined);
  assert.equal(find("put on " + "la ".repeat(80), front), undefined);
});

test("an everyday word names its app only where the request says so, and a longer name wins", () => {
  const sheet = { id: "org.test.Pad", name: "Pad", active: false };
  for (const said of ["in pad, new page", "new page in the pad app", "open pad and new page", "scratch pad new page", "new scratch pad page"]) {
    assert.equal(find(said, at([sheet, other]))?.name, "Pad · Start a new page", said);
  }
  assert.equal(find("pad new page", at([sheet, other])), undefined);
  assert.equal(find("new pad page", at([sheet, other])), undefined);
  // "Films Club" is not Films.
  const page = at([], { works: "com.apple.Safari" });
  assert.equal(find("show the watch list on films", page)?.name, "Films · Show the watch list");
  assert.equal(find("show the watch list on films club", page), undefined);
  assert.equal(find("films club members", page)?.name, "Films Club · Show the members");
});

test("flows of the Mac and of whichever app is in front", () => {
  assert.deepEqual(find("next song", at([other]))?.steps, [{ kind: "media", target: "playback", value: "next" }]);
  assert.deepEqual(find("skip this track", at([])), { name: "Skip to the next song", app: "This Mac", steps: [{ kind: "media", target: "playback", value: "next" }] });
  assert.deepEqual(find("set the volume to 40 percent", at([other]))?.steps, [{ kind: "volume", target: "output", value: "40" }]);
  assert.equal(find("volume 140", at([other])), undefined);
  assert.deepEqual(find("move the window to the left half", at([other]))?.steps, [{ kind: "window", target: "front", value: "left" }]);
  assert.deepEqual(find("open wifi settings", at([]))?.steps, [{ kind: "settings", target: "com.apple.wifi-settings-extension", value: "Wi-Fi" }]);
  // What any app may have counts where the Mac listed it in the menus of the app in front.
  // The Mac lists the titles as the app gives them: with dots, in the app's own case, some after an invisible mark.
  const listed = { menu: ["File → Save…", "Edit → \u200eUNDO..."] };
  assert.deepEqual(find("undo that", at([other], listed)), { name: "Undo the last change", app: "Other",
    steps: [{ kind: "menu", target: other.id, control: "Edit → Undo", value: "cmd+z" }],
    fallback: { kind: "operate", target: other.id, goal: "undo that" }, anyApp: true });
  assert.equal(find("undo that", at([other])), undefined);
  assert.equal(find("undo that", at([other], { menu: ["Edit → Undo Typing"] })), undefined);
  assert.equal(find("undo that", at([], listed)), undefined);
  // So does one that takes words, by the command that opens the field for them.
  assert.deepEqual(find("Rename this document to Harbour plan", at([other], { menu: ["File → Rename…"] }))?.steps,
    [{ kind: "type", target: other.id, control: "File → Rename", value: "Harbour plan", submit: true }]);
  assert.equal(find("Rename this document to Harbour plan", at([other], listed)), undefined);
  // Two topics that fit equally well leave the choice to Jev.
  assert.equal(matchFlow("next song", at([]), [mac, { ...mac, name: "mac-too" }]), undefined);
});

test("the app in front plays its own film, and the music keeps the keys of the keyboard", () => {
  const shipped = (request: string, menu?: string[], front = other) => matchFlow(request, at([front], menu ? { menu } : {}))?.steps;
  const film = ["File → New", "View → Play", "View → Play Full Screen"], keys = (value: string) => [{ kind: "media", target: "playback", value }];
  assert.deepEqual(shipped("play it", film), [{ kind: "menu", target: other.id, control: "View → Play" }]);
  assert.deepEqual(shipped("pause it", ["Controls → Play/Pause"]), [{ kind: "menu", target: other.id, control: "Controls → Play/Pause" }]);
  // By name the music, an app without such a command, and a Mac that has not listed the menus.
  assert.deepEqual(shipped("play music", film), keys("play"));
  assert.deepEqual(shipped("play it", ["File → New", "View → Play Full Screen"]), keys("play"));
  assert.deepEqual(shipped("play it"), keys("play"));
});

test("\"put this at the top\" names no half of the screen", () => {
  const shipped = (request: string) => matchFlow(request, at([other]))?.steps, half = (value: string) => [{ kind: "window", target: "front", value }];
  for (const words of ["put this at the top", "move it to the bottom"]) assert.equal(shipped(words), undefined, words);
  for (const words of ["put this window at the top", "put it on the top half", "top half"]) assert.deepEqual(shipped(words), half("top"), words);
  assert.deepEqual(shipped("move the window to the bottom"), half("bottom"));
  // Side by side is how people place windows, so a side alone is one.
  assert.deepEqual(shipped("put this on the left"), half("left"));
});

test("a website's flows open its pages, in the browser the request names", () => {
  const page = at([], { front: "Safari", site: "films.example", works: "com.apple.Safari" });
  assert.deepEqual(find("show the watch list", page)?.steps, [{ kind: "browser", target: "https://films.example/list" }]);
  assert.equal(find("show the watch list", at([], { front: "Safari", site: "other.example" })), undefined);
  assert.deepEqual(find("search Films for old westerns & more in Chrome", at([], { browser: "chrome", works: "com.google.Chrome" }))?.steps, [
    { kind: "browser", target: "https://films.example/find?q=old+westerns+%26+more", browser: "chrome" },
    { kind: "operate", target: "com.google.Chrome", goal: "search Films for old westerns & more in Chrome" }]);
  // Work in the page needs a browser Bob can work in.
  assert.equal(find("search Films for old westerns", at([])), undefined);
  // The browser's own topic takes no request for a website, whatever stands before its name.
  const article = { kind: "browser", target: "https://en.wikipedia.org/w/index.php?search=ferries", browser: "chrome" }, chrome = { id: "com.google.Chrome", name: "Google Chrome", active: false };
  for (const words of ["Open the Wikipedia page about ferries in Chrome", "Show me the Wikipedia article on ferries in Google Chrome", "In Chrome, open the Wikipedia entry for ferries"]) {
    assert.deepEqual(matchFlow(words, at([chrome], { browser: "chrome", works: chrome.id }))?.steps, [article], words);
  }
  // A web app with an address of its own on every Mac is in front when the Mac says its page is.
  assert.equal(find("show members", at([], { front: "Safari", page: "Films Club" }))?.name, "Films Club · Show the members");
  assert.equal(find("show members", at([], { front: "Safari" })), undefined);
});

test("a request Jev or the rules placed in one app takes any of its phrases", () => {
  assert.deepEqual(placedFlow("look for old jazz", player.id, at([player]), library)?.steps,
    [{ kind: "type", target: player.id, value: "old jazz", control: "Edit → Search", submit: true }]);
  assert.equal(placedFlow("look for old jazz", other.id, at([player, other]), library), undefined);
  assert.equal(placedFlow("change the equalizer", player.id, at([player]), library), undefined);
});

test("Jev is offered the flows closest to the request, with the values to fill in", () => {
  let used: FlowMatch | undefined;
  const offered = appRoutines("could you put something by the Beatles on", at([player, other]), flow => { used = flow; }, library);
  const play = offered.find(routine => routine.id === "app-tunes-play");
  assert.ok(play, offered.map(routine => routine.id).join());
  assert.equal(play.say, "In Tunes: Find music and play it");
  assert.deepEqual(Object.keys(play.slots), ["input"]);
  assert.deepEqual(play.plan({ input: "the Beatles" }), { working: "Tunes", steps: [
    { kind: "link", target: player.id, value: "spotify:search:the%20Beatles" },
    { kind: "operate", target: player.id, goal: "could you put something by the Beatles on" }] });
  assert.equal(used?.name, "Tunes · Find music and play it");
  const ids = (said: string, context: FlowContext, topics = library) => appRoutines(said, context, () => undefined, topics).map(routine => routine.id);
  // An app that is neither named, in front nor the last one offers only what it marks for anywhere. The Mac's own
  // flows are not offered: Jev decides those as its standard actions.
  assert.deepEqual(ids("pause", at([player, other])), []);
  assert.equal(ids("pause the music", at([player, other], { lastApp: player.id }))[0], "app-tunes-pause");
  assert.deepEqual(ids("skip this song", at([])), []);
  // A flow that waits for the app's name is offered once the request names the app.
  assert.deepEqual(ids("make the volume go up", at([{ ...player, active: true }])), []);
  assert.deepEqual(ids("make the volume go up in tunes", at([player, other])), ["app-tunes-louder"]);
  // An everyday word names its app only where the request says so.
  const scratch = { id: "org.test.Pad", name: "Pad", active: false };
  assert.deepEqual(ids("give me a new page about the pad", at([scratch, other])), []);
  assert.deepEqual(ids("give me a new page in pad", at([scratch, other])), ["app-pad-page"]);
});

test("Jev gets one choice per job, and the app in front comes first", () => {
  const ids = (said: string, context: FlowContext, topics: FlowTopic[]) => appRoutines(said, context, () => undefined, topics).map(routine => routine.id);
  // Two flows that carry out the same steps are one choice: the one whose words are closest to the request.
  const twice = topic("twice", { app: "Twice", ids: ["org.test.Twice"], flows: [
    { id: "keys", say: "Show the saved keys", phrases: ["[show] keys"], steps: [{ keys: "cmd+k" }] },
    { id: "keys-page", say: "Open the page of the saved keys", phrases: ["[open] keys page"], steps: [{ keys: "cmd+k" }] },
    { id: "lock", say: "Lock the saved keys", phrases: ["lock keys"], steps: [{ keys: "cmd+l" }] },
  ] });
  assert.deepEqual(ids("take me to the keys page", at([{ id: "org.test.Twice", name: "Twice", active: true }]), [twice]), ["app-twice-keys-page", "app-twice-lock"]);
  // Of two flows that fit the words equally well, the one of the app in front comes first.
  const radio = topic("radio", { app: "Radio", ids: ["org.test.Radio"], flows: [
    { id: "play", say: "Find music and play it", front: true, phrases: ["(play|put on) [some] {input}"], steps: [{ type: "{{input}}", via: "cmd+f" }] },
  ] });
  assert.deepEqual(ids("put on some jazz", at([player, { id: "org.test.Radio", name: "Radio", active: true }]), [radio, tunes]), ["app-radio-play", "app-tunes-play"]);
  assert.deepEqual(ids("put on some jazz", at([{ ...player, active: true }, { id: "org.test.Radio", name: "Radio", active: false }]), [radio, tunes]), ["app-tunes-play"]);
});

test("a switch asked one way never takes a shortcut that could turn it back", () => {
  const id = "org.test.Desk";
  const desk = topic("desk", { app: "Desk", ids: [id], flows: [
    { id: "queue", say: "Show or hide the queue", phrases: ["(show|hide|toggle) queue", "(start|stop) showing queue", "(see|no) queue", "queue"],
      steps: [{ menu: ["View → Show Queue", "View → Hide Queue"], keys: "cmd+opt+q", else: "There is no queue." }] },
    { id: "mic", say: "Mute or unmute the microphone", phrases: ["(mute|unmute) [mic]", "(turn|switch) (on|off) mic", "toggle (mic|mute)"],
      steps: [{ keys: "cmd+shift+m" }] },
    { id: "shuffle", say: "Turn shuffle on or off", phrases: ["[turn on|turn off] shuffle"], steps: [{ menu: ["Playback → Shuffle"], keys: "cmd+s" }] },
    { id: "away", say: "Set up the away message", phrases: ["[turn on|turn off|open] away message"], steps: [{ menu: ["Tools → Away Message…"] }] },
    { id: "sound", say: "Mute or unmute the sound", phrases: ["(mute|unmute) sound", "turn (on|off) (mute|sound)", "remove mute"],
      steps: [{ menu: ["Audio → Mute", "Audio → Unmute"] }] },
    { id: "shelf", say: "Show or hide the shelf", phrases: ["(show|hide) shelf", "shelf"], steps: [{ menu: ["View → Always Show Shelf"], keys: "cmd+b" }] },
  ] });
  const front = at([{ id, name: "Desk", active: true }]);
  const steps = (said: string) => matchFlow(said, front, [desk])?.steps;
  const menu = (control: string, more: object = {}) => [{ kind: "menu", target: id, control, ...more }];
  const window = (goal: string) => [{ kind: "operate", target: id, goal }];
  // Asked one way: the command titled for that way alone, with no shortcut and no words for when it is missing.
  // When the app lacks it, the switch may be that way already, and Bob looks at the window.
  assert.deepEqual(steps("hide the queue"), menu("View → Hide Queue"));
  assert.deepEqual(steps("show the queue"), menu("View → Show Queue"));
  assert.deepEqual(matchFlow("hide the queue", front, [desk])?.fallback, { kind: "operate", target: id, goal: "hide the queue" });
  // Asked neither way, the switch is turned over: whichever command the app has, or else the shortcut.
  assert.deepEqual(steps("toggle the queue"),
    menu("View → Show Queue", { options: ["View → Hide Queue"], value: "cmd+opt+q", ifMissing: "There is no queue." }));
  assert.deepEqual(steps("queue"), steps("toggle the queue"));
  // A shortcut cannot tell the two ways apart, and neither can a command whose title says neither: Bob works in the
  // window, where it sees how the switch stands. No other flow answers in its place.
  assert.deepEqual(steps("mute the mic"), window("mute the mic"));
  assert.deepEqual(steps("turn off the mic"), window("turn off the mic"));
  assert.deepEqual(steps("toggle the mic"), [{ kind: "keys", target: id, value: "cmd+shift+m" }]);
  assert.deepEqual(steps("turn off shuffle"), window("turn off shuffle"));
  assert.deepEqual(steps("shuffle"), menu("Playback → Shuffle", { value: "cmd+s" }));
  // A command that opens a dialog switches nothing by itself.
  assert.deepEqual(steps("turn on the away message"), menu("Tools → Away Message…"));
  // The app's own word for each way stands for the person's: off is "Mute" here.
  assert.deepEqual(steps("turn off the sound"), menu("Audio → Mute"));
  assert.deepEqual(steps("unmute the sound"), menu("Audio → Unmute"));
  // Two words for off can undo each other, so the window decides.
  assert.deepEqual(steps("turn off mute"), window("turn off mute"));
  assert.deepEqual(steps("turn on mute"), window("turn on mute"));
  assert.deepEqual(steps("remove the mute"), window("remove the mute"));
  // "Toggle" asks for neither way, whatever it is said with.
  assert.deepEqual(steps("toggle mute"), [{ kind: "keys", target: id, value: "cmd+shift+m" }]);
  // Words that turn any switch count as well as the flow's own.
  assert.deepEqual(steps("see the queue"), menu("View → Show Queue"));
  assert.deepEqual(steps("no queue"), menu("View → Hide Queue"));
  // One command whose title names a way may be a switch that turns back: only a title for each way tells them apart.
  assert.deepEqual(steps("show the shelf"), window("show the shelf"));
  assert.deepEqual(steps("hide the shelf"), window("hide the shelf"));
  assert.deepEqual(steps("shelf"), menu("View → Always Show Shelf", { value: "cmd+b" }));
  // Jev says the way for other wordings, in the flow's own words for each way, and the same holds.
  const [queue] = appRoutines("get the queue out of my sight", front, () => undefined, [desk]);
  assert.deepEqual(queue.slots.way, { kind: "choice", otherwise: "either", say: "It switches something either way. Which way does the person ask for?",
    values: { on: "The way these words mean: show, start", off: "The way these words mean: hide, stop" } });
  assert.deepEqual(queue.plan({ way: "off" }, "Desk").steps, menu("View → Hide Queue"));
  assert.deepEqual(queue.plan({ way: "either" }, "Desk").steps, steps("toggle the queue"));
  const [mic] = appRoutines("kill my mic", front, () => undefined, [desk]);
  assert.deepEqual(mic.plan({ way: "off" }, "Desk").steps, window("kill my mic"));
  assert.deepEqual(mic.plan({ way: "either" }, "Desk").steps, [{ kind: "keys", target: id, value: "cmd+shift+m" }]);
  // The same for a request Jev or the rules placed in the app.
  assert.deepEqual(placedFlow("unmute", id, front, [desk])?.steps, window("unmute"));
});

test("the names people use for an app find it among the installed ones", () => {
  assert.deepEqual(namedApps("ask the tunes player for jazz", [player, other], library), [player]);
  assert.deepEqual(namedApps("ask the player for jazz", [player, other], library), []);
  assert.deepEqual(appAliases(library), { "org.test.Pad": ["scratch pad", "pad"], "org.test.Tunes": ["tunes player", "tunes"] });
});

test("a phrase is words, (one|of these), [left out] and {a value}", () => {
  const phrase = compilePhrase("(show|open) [me] {name} folder [in {place}]");
  assert.deepEqual(phrase.slots, { name: "words", place: "words" });
  assert.equal(phrase.pattern.exec(" open the tax returns folder please")?.groups?.name, "the tax returns");
  assert.equal(phrase.pattern.exec(" show me tax folder in the cloud")?.groups?.place, "the cloud");
  assert.equal(phrase.pattern.test(" close the tax folder"), false);
  assert.equal(compilePhrase("(join|enter) meeting {id:digits}").pattern.exec(" join the meeting 123 456 789")?.groups?.id, "123 456 789");
  assert.equal(compilePhrase("(don't|do not) disturb").pattern.test(" dont disturb"), true);
  // The words a request has to hold before the pattern is tried: one of each part that cannot be left out.
  assert.deepEqual(phrase.needs, [["show", "open"], ["folder"]]);
  assert.deepEqual(compilePhrase("(don't|do not) disturb [me]").needs, [["dont", "do"], ["disturb"]]);
  assert.deepEqual(compilePhrase("([please] play|put on) {input}").needs, []);
  assert.throws(() => compilePhrase("(show|open {name}"), /Unbalanced/);
  assert.throws(() => compilePhrase("{name} and {name}"), /twice/);
});

test("a generic close shortcut cannot stand in for finding a named document", () => {
  const context = at([{ id: "com.apple.TextEdit", name: "TextEdit", active: true }]);
  const request = "In TextEdit close only the saved document Concert.txt and leave the others alone";
  const offered = appRoutines(request, context, () => {});
  assert.equal(offered.some(routine => routine.id === "app-textedit-close-doc"), false);
  assert.equal(matchFlow("In TextEdit close this document", context)?.steps?.[0].kind, "menu");
});

test("the search needs only the product name when the rest is work on the page", () => {
  const goal = "On AliExpress find USB-C cables and sort by orders";
  const safari = "com.apple.Safari";
  const routine = appRoutines(goal, at([], { works: safari }), () => {}).find(r => r.id === "app-aliexpress-search-refine")!;
  assert.deepEqual(Object.keys(routine.slots), ["input"]);
  assert.deepEqual(routine.plan({ input: "USB-C cables" }).steps, [
    { kind: "browser", target: "https://www.aliexpress.com/wholesale?SearchText=USB-C+cables" },
    { kind: "operate", target: safari, goal },
  ]);
});

test("a round trip opens with both dates and the requested fare and stop preferences", () => {
  const page = at([], { works: "com.apple.Safari" });
  for (const prefix of ["nonstop ", "direct ", "cheap ", "cheap nonstop ", ""]) {
    const match = matchFlow("On Google Flights find " + prefix + "flights from Tel Aviv to Rome on February 16 2027 and return on February 23 2027", page);
    assert.deepEqual(match?.steps?.map(step => step.kind), ["browser"]);
    const address = new URL(match!.steps[0].target);
    assert.equal(address.origin + address.pathname, "https://www.google.com/travel/flights");
    assert.equal(address.searchParams.get("q"), prefix + "flights from Tel Aviv to Rome on February 16 2027 returning February 23 2027");
  }
});

// The shipped library. Each app's topic is checked on its own, so one topic's mistake names that topic.

const namesOf = (topic: FlowTopic) => [...new Set([topic.app.toLowerCase(), ...topic.names])];
const title = (topic: FlowTopic, say: string) => (topic.scope === "app" ? topic.app + " · " : "") + say;

// The Mac app's own reading of a command that does something for good: sending, deleting, buying.
const commitWords = new Set(("send post publish submit delete remove erase clear empty trash bin discard revert reset replace uninstall " +
  "buy purchase pay order transfer subscribe checkout donate").split(" "));
const commits = (command: string) => {
  const words = command.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return (words.length <= 4 ? words : words.slice(0, 2)).some(word => commitWords.has(word));
};
// No flow sends, deletes or buys, so no phrase starts by asking for it. "Sent" and "trash" also name a folder to show.
const never = /^(?:sends?|sending|posts?|publish|submit|deletes?|removes?|erase|uninstall|buy|purchase|pay|checkout|donate|subscribe|unsubscribe|transfer|discard|revert|empty)$/;
const tokens = (phrase: string) => phrase.match(/\{[a-z]+(?::digits)?\}|[()[\]|]|[^\s()[\]|{}]+/g) ?? [];

// One way of saying a phrase: choice number `pick` of each group, with or without the parts in [brackets].
function saying(phrase: string, pick: number, full: boolean): string {
  const parts = tokens(phrase);
  let next = 0;
  const sequence = (): string[] => {
    const words: string[] = [];
    while (next < parts.length && !["|", ")", "]"].includes(parts[next])) {
      const part = parts[next++];
      if (part === "(" || part === "[") {
        const options = [sequence()];
        while (parts[next] === "|") { next++; options.push(sequence()); }
        next++;
        if (part === "(" || full) words.push(...options[pick % options.length]);
      } else words.push(part.endsWith(":digits}") ? "42" : part.startsWith("{") ? "blue report" : part);
    }
    return words;
  };
  return sequence().join(" ");
}
const sayings = (phrase: string) => [...new Set([0, 1, 2, 3, 4, 5, 6, 7].flatMap(pick => [saying(phrase, pick, false), saying(phrase, pick, true)]))];

// Every menu command the topic's flows name: the menus of an app that has them all.
const commandsOf = (topic: FlowTopic) => topic.flows.flatMap(flow => flow.steps.flatMap(step => "menu" in step ? step.menu : "type" in step ? [step.via].flat() : []));

// Where a topic's own app is in front.
function home(topic: FlowTopic): FlowContext {
  const works = "com.apple.Safari";
  if (topic.scope === "front") return at([{ id: "org.test.Front", name: "Front", active: true }], { menu: commandsOf(topic) });
  if (topic.scope === "mac") return at([], { settings: "com.apple.systempreferences" });
  if (topic.ids.length) return at([{ id: topic.ids[0], name: topic.app, active: true }], { front: topic.app, works });
  return at([], { front: topic.sites.length ? "Safari" : topic.app, site: topic.sites[0], works });
}

function stepProblems(topic: FlowTopic, flow: FlowTopic["flows"][number]): string[] {
  const found: string[] = [];
  const own = topic.ids.length > 0;
  for (const step of flow.steps) {
    const paths = "menu" in step ? step.menu : "type" in step && typeof step.via !== "string" ? step.via : [];
    for (const path of paths) {
      if (!/^[^→]+(?: → [^→]+)+$/.test(path)) found.push(`"${path}" is not a menu path such as "File → New Tab"`);
      if (path.split(" → ").some(commits)) found.push(`"${path}" does something for good, and no flow sends, deletes or buys`);
    }
    if ("page" in step) {
      const url = URL.parse(step.page.replace(/\{\{[a-z]+\}\}/g, "x"));
      if (url?.protocol !== "https:" || url.username || url.password) found.push(`"${step.page}" is not an https address`);
      else if (!topic.sites.some(site => url.hostname === site || url.hostname.endsWith("." + site))) found.push(`"${step.page}" is not on one of the topic's sites`);
    }
    const shortcut = "keys" in step ? step.keys : "type" in step && typeof step.via === "string" ? step.via : undefined;
    if (shortcut && (shortcut.endsWith("+q") || shortcut === "cmd+opt+escape")) found.push(`"${shortcut}" quits, locks or logs out`);
    if ("link" in step && !linkSchemes.some(scheme => step.link.startsWith(scheme + ":"))) found.push(`"${step.link}" is not a link of ${linkSchemes.join(", ")}`);
    const kind = Object.keys(step).find(key => !["keys", "stay", "else", "via", "submit"].includes(key)) ?? "keys";
    const allowed = topic.scope === "mac" ? ["media", "volume", "window", "folder", "settings", "work"]
      : topic.scope === "front" ? ["menu", "keys", "type"]
      : own ? ["menu", "keys", "type", "link", "open", "work", "media", "page"] : ["page", "work", "bob", "view"];
    if (!allowed.includes(kind)) found.push(`a "${kind}" step does not belong in ${own ? "an app's" : topic.scope === "app" ? "a website's" : "this"} topic`);
  }
  return found;
}

function phraseProblems(topic: FlowTopic, flow: FlowTopic["flows"][number], phrase: string): string[] {
  const found: string[] = [];
  let compiled;
  try { compiled = compilePhrase(phrase); }
  catch (error) { return [(error as Error).message]; }
  // A value takes every word it is given, so there the article has a place of its own.
  for (const word of tokens(phrase.replaceAll("[my|the] {", "{"))) {
    if (/^(?:the|a|an|my)$/i.test(word)) found.push(`"${phrase}": leave out "${word}", it is optional before every word`);
    if (word !== word.toLowerCase() && !word.startsWith("{")) found.push(`"${phrase}": write phrases in lower case`);
  }
  // A value a step uses has to be in every way of saying the phrase.
  const used = new Set([...JSON.stringify(flow.steps).matchAll(/\{\{([a-z]+)\}\}/g)].map(match => match[1]));
  const least = compiled.pattern.exec(" " + saying(phrase, 0, false))?.groups ?? {};
  for (const name of used) if (!least[name]) found.push(`"${phrase}" does not always give {${name}}, which a step uses`);
  const expected = title(topic, flow.say);
  // A flow that ends in work in the window sends nothing itself: that work asks before it sends.
  const hands = "work" in flow.steps[flow.steps.length - 1];
  for (const verb of new Set(sayings(phrase).map(said => said.split(" ")[0]).filter(word => !hands && never.test(word)))) found.push(`"${phrase}": no flow may ${verb}`);
  for (const said of sayings(phrase)) {
    const texts = topic.scope === "app" ? ["in " + topic.app + " " + said] : [said];
    if (topic.scope === "app" && flow.front !== false && (!Object.keys(compiled.slots).length || flow.front)) texts.push(said);
    // The app's name is no word of a phrase: the request says it, as "in Excel" or as "Excel settings".
    if (topic.scope === "app" && namesOf(topic).some(name => (" " + said + " ").includes(" " + name + " "))) found.push(`"${phrase}": leave the app's name out of a phrase`);
    // A switch asked one way takes no shortcut and no command titled for the other way or for neither.
    const way = wayAsked(flow, said);
    for (const text of texts) {
      const match = matchFlow(text, home(topic), [topic]);
      if (match?.name !== expected) found.push(`"${text}" runs ${match ? `"${match.name}"` : "nothing"}, not "${flow.id}"`);
      else if (!masterStepsSchema.safeParse(match.steps).success) found.push(`"${text}" gives steps Bob cannot run`);
      else if (way && match.steps.some(step => step.kind === "keys" || (step.kind === "menu"
        && (step.value !== undefined || [step.control, ...(step.options ?? [])].some(path => !titledFor(flow, path, way)))))) {
        found.push(`"${text}" could turn the switch the wrong way`);
      }
    }
  }
  return found;
}

function topicProblems(topic: FlowTopic): string[] {
  const found: string[] = [];
  const own = topic.ids.length > 0;
  if (topic.scope !== "app" && (own || topic.names.length || topic.sites.length)) found.push("only an app's topic has ids, names and sites");
  for (const [what, values] of [["id", topic.flows.map(flow => flow.id)], ["say", topic.flows.map(flow => flow.say)]] as const) {
    for (const value of new Set(values.filter((entry, index) => values.indexOf(entry) !== index))) found.push(`two flows share the ${what} "${value}"`);
  }
  for (const flow of topic.flows) {
    const problems = [...stepProblems(topic, flow), ...flow.phrases.flatMap(phrase => phraseProblems(topic, flow, phrase))];
    if (flow.anywhere && topic.scope !== "app" || flow.front !== undefined && topic.scope === "mac") problems.push("front and anywhere are for an app's topic");
    // What a native app offers can be asked for from anywhere, and so can a place in Joint Bob, which Bob opens itself.
    if (flow.anywhere && !own && !flow.steps.every(step => "bob" in step || "view" in step)) problems.push("anywhere needs an installed app");
    const slots = new Set(flow.phrases.flatMap(phrase => [...phrase.matchAll(/\{([a-z]+)(?::digits)?\}/g)].map(match => match[1])));
    for (const name of Object.keys(flow.ask ?? {})) if (!slots.has(name)) problems.push(`ask.${name} has no {${name}} in a phrase`);
    found.push(...problems.map(problem => flow.id + ": " + problem));
  }
  return found;
}

for (const { name, description, body } of listTopics(appFlowRoot)) {
  test("the built-in flows of " + name, () => {
    const parsed = flowTopicSchema.safeParse(JSON.parse(body));
    assert.deepEqual(parsed.error?.issues.map(issue => issue.path.join(".") + ": " + issue.message) ?? [], []);
    assert.deepEqual(topicProblems({ ...parsed.data!, name, description }), []);
  });
}

test("the index of the built-in flows lists every app", () => {
  assert.equal(readFileSync(join(appFlowRoot, "INDEX.md"), "utf8"), indexText(listTopics(appFlowRoot)));
  const [apps, ...more] = builtInFlows();
  assert.deepEqual(more, []);
  assert.ok(loadAppFlows().every(topic => apps.title.includes(topic.app)));
  assert.ok(builtInFlows("shuffle").some(found => found.title.startsWith("Spotify · ")));
});

test("a website opens on its own start page, and its search is a page for the words", () => {
  // The host of these is shared: its front page is another website.
  for (const [name, page] of [["google maps", "https://www.google.com/maps"], ["google sheets", "https://docs.google.com/spreadsheets/u/0/"],
    ["google slides", "https://docs.google.com/presentation/u/0/"], ["etsy", "https://www.etsy.com/"]]) assert.equal(siteHome(name), page);
  const place = at([], { works: "com.apple.Safari" });
  const etsy = siteSearch("etsy", place, "open etsy and show me blue vases");
  assert.deepEqual([etsy?.app, etsy?.page("blue vases")], ["Etsy", "https://www.etsy.com/search?q=blue+vases"]);
  assert.equal(siteSearch("notes", place, "open notes and show me blue vases"), undefined);
  // Bob searches Trello in its page: its topic knows no address for the results.
  assert.equal(siteSearch("trello", place, "open trello and search for blue vases"), undefined);
});

test("the websites a request names are known in the order it names them", () => {
  for (const [request, names] of [["Compare a brass lamp on Etsy and Amazon", ["etsy", "amazon"]], ["What do Reddit, Quora and Wikipedia say about tides?", ["reddit", "quora", "wikipedia"]],
    ["Compare a brass lamp on Etsy and Amazon in Chrome", ["etsy", "amazon"]], ["Show me brass lamps on Etsy", ["etsy"]], ["What is the tallest tower?", []],
    // An app is no website, and what is bought can have the name of one.
    ["Compare a wooden clock on Etsy and Amazon and put it into Notes", ["etsy", "amazon"]]] as const) assert.deepEqual(namedWebsites(request), names, request);
});

test("no two apps of the library answer to the same name or the same words", () => {
  const found: string[] = [], shipped = loadAppFlows();
  for (const key of ["names", "ids"] as const) {
    const seen = new Map<string, string>();
    for (const entry of shipped) {
      for (const value of key === "names" ? namesOf(entry) : entry.ids) {
        if (seen.has(value)) found.push(`${entry.name} and ${seen.get(value)} share "${value}"`);
        seen.set(value, entry.name);
      }
    }
  }
  // Where a topic's app is installed and another app is in front.
  const front = { id: "org.test.Front", name: "Front", active: true };
  const away = (entry: FlowTopic) => at([...entry.ids.slice(0, 1).map(id => ({ id, name: entry.app, active: false })), front], { works: "com.apple.Safari" });
  // A Mac that has every app of the library, with another app in front whose menus hold every general command.
  const full = at([...shipped.flatMap(entry => entry.ids.slice(0, 1).map(id => ({ id, name: entry.app, active: false }))), front],
    { works: "com.apple.Safari", settings: "com.apple.systempreferences", menu: shipped.filter(entry => entry.scope === "front").flatMap(commandsOf) });
  for (const entry of shipped) {
    for (const flow of entry.flows) {
      for (const phrase of flow.phrases) {
        const said = saying(phrase, 0, false);
        if (entry.scope !== "app" || (flow.anywhere && !/\{[a-z]+\}/.test(phrase))) {
          // What the Mac, the app in front and an app from anywhere offer is found whichever apps the Mac has.
          const match = matchFlow(said, full, shipped);
          if (match?.name !== title(entry, flow.say)) found.push(`${entry.name} �� ${flow.id}: "${said}" runs ${match ? `"${match.name}"` : "nothing"}`);
        }
        if (entry.scope === "app") {
          // A request that names the app reaches its flow among all the others.
          const text = "in " + entry.app + " " + said, match = matchFlow(text, away(entry), shipped);
          if (match?.name !== title(entry, flow.say)) found.push(`${entry.name} · ${flow.id}: "${text}" runs ${match ? `"${match.name}"` : "nothing"}`);
        }
      }
    }
  }
  assert.deepEqual(found, []);
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
const local = { plan: async () => assert.fail("unexpected planner call"), rank: async () => assert.fail("unexpected ranking") };
type Mac = { have?: { id: string; name: string }[]; apps?: FlowContext["apps"]; bobPage?: boolean; menu?: string[]; rules?: boolean };
// Asked while the person may still be speaking, only the rules answer.
const rulesOnly = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "local" } });
function plan(text: string, { apps = [], menu, ...mac }: Mac = {}) {
  const route: string[] = [];
  return resolveMasterRequest(text, mac.rules ? rulesOnly : settings, [], local, undefined, undefined, apps, undefined, undefined, undefined, [],
    name => route.push(name), menu, mac).then(result => ({ ...result, route }));
}

test("the planner runs a built-in flow before anything else, with no model", async () => {
  const spotify = { id: "com.spotify.client", name: "Spotify" };
  const shuffled = await plan("Hey Bob, can you toggle shuffle in Spotify please?", { have: [spotify] });
  assert.deepEqual(shuffled.steps, [{ kind: "menu", target: spotify.id, control: "Playback → Shuffle", stay: true }]);
  // Asked one way, a switch whose command does not say how it stands is work in the window, where Bob sees it.
  assert.deepEqual((await plan("turn on shuffle in Spotify", { have: [spotify] })).steps,
    [{ kind: "operate", target: spotify.id, goal: "turn on shuffle in Spotify" }]);
  assert.equal(shuffled.flow, "Spotify · Turn shuffle on or off");
  assert.equal(shuffled.fallback?.target, spotify.id);
  assert.deepEqual(shuffled.route.slice(-1), ["A built-in flow: Spotify · Turn shuffle on or off"]);
  // On a Mac without the app no flow of it runs, and the planning model says what was meant.
  await assert.rejects(plan("open Spotify"), /unexpected planner call/);
  // What follows opening the app is its flow too, and so is a request the rules read while the person may go on.
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel" };
  assert.equal((await plan("open excel and create a new sheet", { have: [excel] })).flow, "Excel · Insert a new sheet");
  assert.equal((await plan("pause the music", { have: [spotify], rules: true })).flow, "Pause what is playing");
});

test("the Mac's own flows keep their words when an app's name is among them", async () => {
  const zoom = { id: "us.zoom.xos", name: "zoom.us" }, sketch = { id: "org.test.Sketch", name: "Sketch Book", active: true };
  // "Zoom in" is no request for Zoom. It runs in an app whose menus have it, and is left alone in one without.
  const menu = ["View → Zoom In", "View → Zoom Out"];
  assert.deepEqual((await plan("zoom in", { have: [zoom], apps: [sketch], menu, rules: true })).steps, [{ kind: "menu", target: sketch.id, control: "View → Zoom In" }]);
  assert.equal((await plan("zoom in", { have: [zoom], apps: [sketch], rules: true })).steps, undefined);
  assert.equal((await plan("zoom in", { have: [zoom], apps: [sketch], menu: ["View → Enter Full Screen"], rules: true })).steps, undefined);
  // Playing and pausing press the Mac's own key, which says in its step which of the two was asked for.
  assert.deepEqual((await plan("pause")).steps, [{ kind: "media", target: "playback", value: "pause" }]);
  assert.deepEqual((await plan("resume the music")).steps, [{ kind: "media", target: "playback", value: "play" }]);
  assert.deepEqual((await plan("skip this song")).steps, [{ kind: "media", target: "playback", value: "next" }]);
});

test("Joint Bob's places are flows from any app, and its own rules keep the requests they read", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true };
  const place = (value: string) => [{ kind: "bob", target: "navigate", value }];
  // From any app.
  assert.deepEqual((await plan("show my assistants", { apps: [outlook] })).steps, place("Assistants"));
  assert.deepEqual((await plan("what did I work on today?", { apps: [outlook] })).steps, place("which projects were active today"));
  assert.deepEqual((await plan("start a new conversation", { apps: [outlook] })).steps, [{ kind: "bob", target: "new-conversation" }]);
  // A word that also names a place in the app in front is that app's.
  assert.equal((await plan("go to the inbox", { apps: [outlook] })).flow, "Outlook · Go to the mail");
  assert.equal((await plan("open settings", { apps: [outlook] })).flow, "Outlook · Open Outlook's settings");
  // With Joint Bob in front, as its own app or as a page in the browser, its words are its own.
  const bob = { id: "com.apple.Safari.WebApp.0", name: "Joint Bob", active: true }, safari = { id: "com.apple.Safari", name: "Safari", active: true };
  for (const front of [{ apps: [bob] }, { apps: [safari], bobPage: true }]) {
    assert.deepEqual((await plan("open settings", front)).steps, place("Settings"));
    assert.deepEqual((await plan("go to the inbox", front)).steps, place("Inbox"));
    assert.deepEqual((await plan("voice settings", front)).steps, place("voice settings"));
  }
  assert.equal((await plan("open settings", { apps: [safari] })).flow, "Safari · Open the settings");
  // A request that names Joint Bob is read by its own rules, which keep the person's words for the page to resolve.
  const named = await plan("Find my most recent conversation about invoices in Joint Bob", { apps: [outlook] });
  assert.deepEqual(named.steps, place("most recent conversation about invoices"));
  assert.deepEqual(named.route.slice(-1), ["A place in Joint Bob"]);
  // No flow starts something new for words that only point at something.
  assert.match((await plan("Open the conversation")).reply!, /^Which conversation\?/);
});

test("searches that filter chats leave matches for inspection before opening anything", () => {
  const chat = { id: "net.whatsapp.WhatsApp", name: "WhatsApp", active: true };
  for (const [request, query, menu, work] of [
    ["Search WhatsApp for winter break", "winter break", "File → Search", false],
    ["In WhatsApp open the chat with Field Team", "Field Team", "File → Search", true],
    ["In WhatsApp search this chat for dinner plans", "dinner plans", "Chat → Search Chat", false],
    ["Find train tickets in this chat in WhatsApp", "train tickets", "Chat → Search Chat", false],
  ] as const) {
    const result = matchFlow(request, at([chat]));
    assert.deepEqual(result?.steps, [
      { kind: "type", target: chat.id, value: query, control: menu, ...(menu.startsWith("Chat") ? { searchField: "Search" } : {}) },
      ...(work ? [{ kind: "operate", target: chat.id, goal: request }] : []),
    ], request);
  }
});

test("a flow can name a search field when the previous field keeps the keyboard", () => {
  const art = topic("art", { app: "Art", ids: ["org.test.Art"], flows: [
    { id: "layers", say: "Filter layers by name", phrases: ["filter layers for {input}"],
      steps: [{ type: "{{input}}", via: ["Layer → Filter"], searchField: "Layer names" }] }
  ] });
  const result = matchFlow("In Art filter layers for green", at([{ name: "Art", id: "org.test.Art", active: true }]), [art]);
  assert.deepEqual(masterStepsSchema.parse(result?.steps), [
    { kind: "type", target: "org.test.Art", control: "Layer → Filter", searchField: "Layer names", value: "green" }
  ]);
});
