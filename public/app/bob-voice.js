// Talking with Bob, hands free: he listens, does or answers, says it aloud, and listens again until the person ends it. A pause
// ends what the person says; talking over Bob stops him. The engines are the ones of Settings → Voice; when none can speak, the
// computer's own voice does. The conversation goes on while the person moves around the app.
import { api, apiBlob } from "./api.js";
import { elements } from "./elements.js";
import { toast } from "./shell.js";
import { blobBase64, canRecord } from "./team-voice.js";

const TICK_MS = 50;
/** Louder than the room by this much, for this long, is the person talking; over Bob's own voice it takes more. */
const LOUDER = 3, LEAST = 0.012, LEAST_OVER_BOB = 0.05, STARTS_MS = 150, STARTS_OVER_BOB_MS = 350;
/** Silence that ends what was said, and the longest thing said at once. */
const PAUSE_MS = 1100, LONGEST_MS = 60_000;
/** A recording with nothing said in it yet is begun anew, so what is sent starts close to the words. */
const FRESH_MS = 4000;
const SPOKEN_CHARACTERS = 700;
const GOODBYE = /^(?:(?:ok|okay|thanks|thank you)[\s,.!]*)?(?:goodbye|bye(?: bob| bye)?|stop listening|that'?s all|that is all|end (?:the )?(?:conversation|call)|ביי|להתראות)[\s.!]*$/i;
const WORDS = { listening: "Listening", hearing: "Listening", thinking: "Thinking", speaking: "Speaking", muted: "Microphone off" };

const node = (tag, className, text) => {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
};
const pressable = (className, testid, text, onClick) => {
  const made = node("button", className, text);
  made.type = "button";
  made.dataset.testid = testid;
  made.addEventListener("click", onClick);
  return made;
};

/** `answer(words)` gives Bob what was said and resolves with what he answers. `bye` runs when the conversation ends. */
export function initBobVoice({ answer }) {
  const form = elements.controlChatForm;
  const panel = node("div", "bob-voice");
  panel.dataset.testid = "bob-voice";
  panel.hidden = true;
  const orb = node("span", "bob-voice-orb");
  orb.setAttribute("aria-hidden", "true");
  const status = node("b", "bob-voice-state");
  status.dataset.testid = "bob-voice-state";
  status.setAttribute("role", "status");
  const heard = node("p", "bob-voice-heard", "Say something. A short pause sends it.");
  heard.dataset.testid = "bob-voice-heard";
  const mute = pressable("ghost compact", "bob-voice-mute", "Mute", () => setMuted(!muted));
  const end = pressable("primary compact", "bob-voice-end", "End", () => stop());
  const words = node("div", "bob-voice-words");
  words.append(status, heard);
  panel.append(orb, words, mute, end);
  form.before(panel);

  let live = null;
  let muted = false;

  const talk = pressable("ghost compact bob-talk", "bob-voice-start", "", () => void start());
  talk.title = "Talk with Bob";
  talk.setAttribute("aria-label", talk.title);
  talk.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>';
  talk.hidden = !canRecord();
  elements.controlChatSend.before(talk);

  function show(state) {
    if (!live) return;
    live.state = state;
    panel.dataset.state = state;
    status.textContent = WORDS[muted && state !== "speaking" && state !== "thinking" ? "muted" : state];
  }

  function setMuted(next) {
    muted = next;
    for (const track of live.stream.getAudioTracks()) track.enabled = !muted;
    mute.textContent = muted ? "Unmute" : "Mute";
    mute.setAttribute("aria-pressed", String(muted));
    show(live.state);
  }

  async function start() {
    if (live) return;
    // Made inside the press, so the browser lets Bob speak later without another one.
    const audio = new AudioContext();
    let stream;
    try {
      await audio.resume();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      void audio.close();
      toast(`The microphone could not be used: ${error.message}`, 8000, "warning");
      return;
    }
    const meter = audio.createAnalyser();
    meter.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(meter);
    live = { audio, stream, meter, samples: new Float32Array(meter.fftSize), room: 0.004, loudFor: 0, quietFor: 0, recorder: null, state: "listening", turn: 0, playing: null };
    muted = false;
    panel.hidden = false;
    form.classList.add("bob-voice-on");
    document.body.classList.add("bob-talking");
    mute.textContent = "Mute";
    heard.textContent = "Say something. A short pause sends it.";
    live.ticker = setInterval(tick, TICK_MS);
    listen();
  }

  function stop() {
    if (!live) return;
    const was = live;
    live = null;
    clearInterval(was.ticker);
    if (was.recorder?.state === "recording") was.recorder.stop();
    was.playing?.();
    for (const track of was.stream.getTracks()) track.stop();
    void was.audio.close();
    panel.hidden = true;
    form.classList.remove("bob-voice-on");
    document.body.classList.remove("bob-talking");
    elements.controlChatInput.focus();
  }

  /** A new recording, dropped unless `keep` is set before it stops. */
  function record() {
    const mine = live, chunks = [];
    const recorder = new MediaRecorder(mine.stream);
    recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
    recorder.addEventListener("stop", () => {
      if (live === mine && recorder.keep) void take(new Blob(chunks, { type: recorder.mimeType }));
    }, { once: true });
    recorder.start();
    mine.recorder = recorder;
    mine.recordedFor = 0;
  }
  function dropRecording() {
    if (live.recorder?.state === "recording") live.recorder.stop();
    live.recorder = null;
  }

  function listen() {
    live.loudFor = live.quietFor = 0;
    if (!live.recorder) record();
    show("listening");
  }

  function level() {
    live.meter.getFloatTimeDomainData(live.samples);
    let sum = 0;
    for (const sample of live.samples) sum += sample * sample;
    return Math.sqrt(sum / live.samples.length);
  }

  function tick() {
    const now = level(), overBob = live.state === "speaking";
    orb.style.setProperty("--level", String(Math.min(1, now * 8)));
    if (live.state === "thinking") return;
    live.recordedFor += TICK_MS;
    const loud = now > Math.max(overBob ? LEAST_OVER_BOB : LEAST, live.room * LOUDER);
    if (live.state === "hearing") {
      live.quietFor = loud ? 0 : live.quietFor + TICK_MS;
      if (live.quietFor < PAUSE_MS && live.recordedFor < LONGEST_MS) return;
      live.recorder.keep = true;
      show("thinking");
      dropRecording();
      return;
    }
    // The room's own sound, learned while nobody talks.
    if (!loud) live.room = live.room * 0.95 + now * 0.05;
    live.loudFor = loud ? live.loudFor + TICK_MS : 0;
    if (live.loudFor >= (overBob ? STARTS_OVER_BOB_MS : STARTS_MS)) {
      live.playing?.();
      live.quietFor = 0;
      show("hearing");
    } else if (!live.loudFor && live.recordedFor > FRESH_MS) { dropRecording(); record(); }
  }

  /** What was said goes to Bob; his answer is said aloud, and he listens again. */
  async function take(blob) {
    const mine = live;
    try {
      const { text } = await api("/api/control-center/bob/listen", { method: "POST", quietStatuses: [409], body: JSON.stringify({ audio: await blobBase64(blob), mimeType: blob.type }) });
      if (live !== mine) return;
      if (!text) { listen(); return; }
      heard.textContent = `“${text}”`;
      if (GOODBYE.test(text)) { stop(); return; }
      const said = await answer(text);
      if (live !== mine) return;
      if (said) await say(said);
      if (live === mine && mine.state !== "hearing") listen();
    } catch (error) {
      if (live !== mine) return;
      // Without anything that can listen there is no conversation; any other failure is said, and he listens again.
      if (error.status === 409) { stop(); toast(error.cause?.message ?? error.message, 10_000, "warning"); return; }
      heard.textContent = error.cause?.message ?? error.message;
      listen();
    }
  }

  /** The answer as sentences: the first alone, so he starts talking while the rest is made. */
  function partsOf(text) {
    const short = text.length <= SPOKEN_CHARACTERS ? text : `${text.slice(0, SPOKEN_CHARACTERS).replace(/[^.!?\n]*$/, "") || text.slice(0, SPOKEN_CHARACTERS)} The rest is in the chat.`;
    const first = short.match(/^[\s\S]{20,}?[.!?](?=\s)/)?.[0];
    return first ? [first, short.slice(first.length).trim()] : [short];
  }

  async function say(text) {
    const mine = live;
    let cut = false;
    const parts = partsOf(text).map((part) => ({ part, sound: apiBlob("/api/control-center/bob/speak", { method: "POST", quietStatuses: [409, 502], body: JSON.stringify({ text: part }) }).then((blob) => blob.size ? blob.arrayBuffer() : null) }));
    // Both are asked for at once; a failure is met below, when its turn comes.
    for (const { sound } of parts) sound.catch(() => undefined);
    for (const { part, sound } of parts) {
      let bytes, own = false;
      try { bytes = await sound; } catch { own = true; }
      if (live !== mine || cut) return;
      if (!own && !bytes) continue;
      if (mine.state !== "speaking") { mine.loudFor = 0; if (!mine.recorder) record(); show("speaking"); }
      const quiet = () => { cut = true; };
      if (own) await speakHere(part, quiet); else await play(await mine.audio.decodeAudioData(bytes), quiet);
      if (live !== mine || cut) return;
    }
  }

  const play = (sound, onCut) => new Promise((resolve) => {
    const source = live.audio.createBufferSource();
    source.buffer = sound;
    source.connect(live.audio.destination);
    source.onended = () => { if (live) live.playing = null; resolve(); };
    live.playing = () => { onCut(); source.stop(); };
    source.start();
  });

  const speakHere = (text, onCut) => new Promise((resolve) => {
    const words = new SpeechSynthesisUtterance(text.replace(/[*_`#|]/g, ""));
    if (/[\u0590-\u05FF]/.test(text)) words.lang = "he-IL";
    words.onend = words.onerror = () => { if (live) live.playing = null; resolve(); };
    live.playing = () => { onCut(); speechSynthesis.cancel(); };
    speechSynthesis.speak(words);
  });

  window.addEventListener("pagehide", stop);
}
