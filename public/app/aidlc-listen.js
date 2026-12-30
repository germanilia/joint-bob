// Listening to an assessment meeting: optional, started by the person. Speech is sent piece by piece at each pause,
// becomes text, and every so often a model offers questions worth asking. Stopping saves the transcript in the project
// and hands it to the conversation.
import { tagged } from "./aidlc-import.js";
import { api } from "./api.js";
import { sendSocket } from "./chat-controls.js";
import { elements } from "./elements.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const TICK_MS = 100, PAUSE_MS = 1_200, LONGEST_MS = 30_000, IDLE_MS = 10_000;
/** A voice is this much louder than the room, and at least this loud. */
const LOUDER = 2.5, LEAST = 0.015;
/** New questions are worth looking for after this much new talk, and no more often than this. */
const NEW_CHARACTERS = 200, ASK_EVERY_MS = 30_000;
const MEETING_BYTES = 40 * 1024 * 1024;

const bar = document.querySelector("#assessmentListen");
const statusText = document.querySelector("#assessmentListenStatus");
const startButton = document.querySelector("#assessmentListenStart");
const stopButton = document.querySelector("#assessmentListenStop");
const discardButton = document.querySelector("#assessmentListenDiscard");
const voicesLabel = document.querySelector("#assessmentSeparateLabel");
const voicesCheck = document.querySelector("#assessmentSeparate");
const live = document.querySelector("#assessmentLive");
const whoBox = document.querySelector("#assessmentWho");
const heard = document.querySelector("#assessmentHeard");
const questionList = document.querySelector("#assessmentQuestions");
const voicesBox = document.querySelector("#assessmentVoices");

/** The recording that is going on, or null. */
let meeting = null;

const base = (projectId) => `/api/projects/${encodeURIComponent(projectId)}/assessment`;
// The conversation id holds while the harness gives the session a new one.
const here = () => `${state.activeConversationProjectId || state.activeProjectId}:${state.activeConversationId}`;
const transcriptOf = (parts) => parts.map((part) => part.speaker ? `${part.speaker}: ${part.text}` : part.text).join("\n");

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

const send = async (url, blob) => api(url, { method: "POST", body: JSON.stringify({ audio: await base64(blob), mimeType: blob.type }) });

function paint() {
  const on = Boolean(meeting?.stream);
  startButton.hidden = Boolean(meeting);
  stopButton.hidden = discardButton.hidden = !on;
  live.hidden = !on;
  voicesLabel.hidden = Boolean(meeting) || !bar.dataset.separates;
  statusText.textContent = !meeting ? "Recording is off" : on ? "Listening" : "Finishing the recording…";
}

/** A conversation is ready. A recording belongs to the one it started in. */
export function watchAssessmentListen(assessment) {
  if (meeting && meeting.conversation !== here()) void stop();
  bar.hidden = assessment !== true;
  delete bar.dataset.separates;
  voicesBox.hidden = voicesBox.dataset.conversation !== here();
  paint();
  if (assessment !== true) return;
  const projectId = state.activeConversationProjectId || state.activeProjectId;
  api(`${base(projectId)}/listen`).then((ready) => {
    if (ready.separatesSpeakers) bar.dataset.separates = "1";
    paint();
  }).catch((error) => toast.error(error.message));
}

function record(current) {
  const chunks = [];
  const recorder = new MediaRecorder(current.stream);
  const piece = { recorder, keep: false, speaker: current.speaker, length: 0, quiet: 0 };
  recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
  recorder.addEventListener("stop", () => {
    if (piece.keep && !current.discarded) {
      const blob = new Blob(chunks, { type: recorder.mimeType });
      current.queue = current.queue.then(() => hear(current, blob, piece.speaker)).catch((error) => toast.error(error.message));
    }
    piece.done();
  }, { once: true });
  piece.stopped = new Promise((resolve) => { piece.done = resolve; });
  recorder.start();
  current.piece = piece;
}

async function hear(current, blob, speaker) {
  const { text } = await send(`${base(current.projectId)}/listen`, blob);
  if (!text || current.discarded) return;
  current.parts.push({ speaker, text });
  current.fresh += text.length;
  if (meeting === current) heard.textContent = transcriptOf(current.parts.slice(-2));
  void offerQuestions(current);
}

async function offerQuestions(current) {
  if (current.asking || current.fresh < NEW_CHARACTERS || Date.now() - current.askedAt < ASK_EVERY_MS) return;
  current.asking = true;
  current.askedAt = Date.now();
  current.fresh = 0;
  try {
    const { questions } = await api(`${base(current.projectId)}/questions`, { method: "POST", body: JSON.stringify({ transcript: transcriptOf(current.parts), asked: current.offered }) });
    if (meeting === current) for (const item of questions) showQuestion(current, item);
  } catch (error) {
    toast.error(error.message);
  }
  current.asking = false;
}

function showQuestion(current, { to, question, why }) {
  current.offered.push(question);
  const item = tagged(makeNode("li", "assessment-question"), "assessment-question");
  const words = makeNode("div", "");
  words.append(makeNode("strong", "", to ? `${to}: ` : ""), question);
  if (why) words.append(makeNode("small", "muted", ` (${why})`));
  item.append(words, makeButton("Asked", "assessment-question-asked", () => item.remove()), makeButton("Dismiss", "assessment-question-dismiss", () => item.remove()));
  questionList.prepend(item);
}

function level(current) {
  current.meter.getFloatTimeDomainData(current.samples);
  return Math.sqrt(current.samples.reduce((sum, sample) => sum + sample * sample, 0) / current.samples.length);
}

/** A piece ends at a pause after speech, or when it gets long; silence is thrown away. */
function tick(current) {
  // Locked or read-only takes the message box away, and Stop with it: never record unseen.
  if (elements.composer.hidden) { void stop(); return; }
  const now = level(current), { piece } = current;
  const loud = now > Math.max(LEAST, current.room * LOUDER);
  piece.length += TICK_MS;
  if (loud) { piece.keep = true; piece.quiet = 0; } else { piece.quiet += TICK_MS; current.room = current.room * 0.95 + now * 0.05; }
  const ended = piece.keep ? piece.quiet >= PAUSE_MS || piece.length >= LONGEST_MS : piece.length >= IDLE_MS;
  if (!ended) return;
  piece.recorder.stop();
  record(current);
}

function renderSpeakers(current) {
  const names = ["", ...current.personas.map((persona) => persona.title)];
  whoBox.replaceChildren(makeNode("span", "muted", "Who is talking?"), ...names.map((name) => {
    const chip = makeButton(name || "Not marked", "assessment-speaker", () => {
      current.speaker = name;
      if (current.piece) current.piece.speaker = name;
      renderSpeakers(current);
    });
    chip.setAttribute("aria-pressed", String(current.speaker === name));
    return chip;
  }));
}

async function start() {
  if (meeting) return;
  const projectId = state.activeConversationProjectId || state.activeProjectId;
  const current = meeting = { projectId, conversation: here(), speaker: "", parts: [], offered: [], fresh: 0, askedAt: 0, room: 0.004, queue: Promise.resolve() };
  paint();
  try {
    const [ready, status] = await Promise.all([api(`${base(projectId)}/listen`), api(base(projectId))]);
    if (ready.unavailable) throw new Error(ready.unavailable);
    current.personas = status.config.personas;
    current.separate = ready.separatesSpeakers && voicesCheck.checked;
    current.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    meeting = null;
    paint();
    toast.error(error.message);
    return;
  }
  current.audio = new AudioContext();
  await current.audio.resume();
  current.meter = current.audio.createAnalyser();
  current.meter.fftSize = 1024;
  current.audio.createMediaStreamSource(current.stream).connect(current.meter);
  current.samples = new Float32Array(current.meter.fftSize);
  if (current.separate) {
    const chunks = [];
    current.whole = new MediaRecorder(current.stream, { audioBitsPerSecond: 32_000 });
    current.whole.addEventListener("dataavailable", (event) => chunks.push(event.data));
    current.wholeRecording = new Promise((resolve) => current.whole.addEventListener("stop", () => resolve(new Blob(chunks, { type: current.whole.mimeType })), { once: true }));
    current.whole.start();
  }
  questionList.replaceChildren();
  heard.textContent = "Talk normally. The words appear after each pause.";
  renderSpeakers(current);
  record(current);
  current.ticker = setInterval(() => tick(current), TICK_MS);
  paint();
}

/** Closes the microphone. What is still being turned into words is waited for. */
async function release(current) {
  clearInterval(current.ticker);
  current.piece.recorder.stop();
  current.whole?.stop();
  await current.piece.stopped;
  const whole = current.wholeRecording ? await current.wholeRecording : null;
  for (const track of current.stream.getTracks()) track.stop();
  void current.audio.close();
  current.stream = null;
  return whole;
}

async function deliver(current, text) {
  if (!text.trim()) { toast("Nothing was heard, so nothing was saved."); return; }
  const { path } = await api(`${base(current.projectId)}/transcript`, { method: "POST", body: JSON.stringify({ text }) });
  const message = `We recorded part of the meeting. The transcript is in \`${path}\`. Read it, record what was said in the session notes and flows, then continue with your next question.`;
  if (current.conversation === here() && sendSocket({ type: "prompt", message, images: [], files: [] })) return;
  toast(`Transcript saved in ${path}. Open the conversation and ask it to read the file.`);
}

/** Each voice is matched to a person once, then the transcript carries their names. */
function askWhoSpoke(current, turns) {
  const voices = [...new Set(turns.map((turn) => turn.speaker))];
  const selects = new Map();
  const rows = voices.map((voice, index) => {
    const row = makeNode("label", "assessment-voice", `Voice ${index + 1}: “${turns.find((turn) => turn.speaker === voice).text.slice(0, 80)}”`);
    const select = tagged(document.createElement("select"), "assessment-voice-who");
    select.append(new Option(`Voice ${index + 1}`, `Voice ${index + 1}`), ...current.personas.map((persona) => new Option(persona.title, persona.title)));
    selects.set(voice, select);
    row.append(select);
    return row;
  });
  voicesBox.replaceChildren(makeNode("strong", "", "Who is who?"), ...rows, makeButton("Send", "assessment-voices-send", async () => {
    voicesBox.hidden = true;
    delete voicesBox.dataset.conversation;
    const text = transcriptOf(turns.map((turn) => ({ speaker: selects.get(turn.speaker).value, text: turn.text })));
    await deliver(current, text).catch((error) => toast.error(error.message));
  }, "primary compact"));
  voicesBox.dataset.conversation = current.conversation;
  voicesBox.hidden = false;
}

async function stop() {
  const current = meeting;
  if (!current?.stream) return;
  const whole = await release(current);
  paint();
  try {
    await current.queue;
    if (whole && whole.size > MEETING_BYTES) toast("The recording is too long to separate voices. The transcript is sent without them.");
    else if (whole) {
      const turns = await send(`${base(current.projectId)}/speakers`, whole).then((result) => result.turns, () => null);
      if (turns?.length && current.conversation === here()) { askWhoSpoke(current, turns); return; }
    }
    await deliver(current, transcriptOf(current.parts));
  } catch (error) {
    toast.error(error.message);
  } finally {
    meeting = null;
    paint();
  }
}

async function discard() {
  const current = meeting;
  if (!current?.stream) return;
  current.discarded = true;
  await release(current);
  meeting = null;
  paint();
  toast("The recording was discarded.");
}

startButton.addEventListener("click", () => void start());
stopButton.addEventListener("click", () => void stop());
discardButton.addEventListener("click", () => void discard());
