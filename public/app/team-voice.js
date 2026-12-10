// Speaking to a team from its chat (control-team-work.js): a microphone button that records while held, or from one tap
// until it is tapped again, with the time so far and a way to cancel; and the player for an answer read back.
import { apiBlob } from './api.js';
import { makeButton, makeNode } from './relay-ui.js';
import { toast } from './shell.js';

/** A recording stops by itself here, far under the server's 10 MB. */
const MAX_SECONDS = 300;
/** A press held this long records only while held; a shorter one records until the button is tapped again. */
const HOLD_MS = 450;
/** getUserMedia refusals that come from the person or their device, not from Joint Bob. */
const PERSON_SETTLED = new Set(['NotAllowedError', 'NotFoundError']);

export const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

/** A recording as base64, for the JSON request that carries it. */
export const blobBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const clockOf = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * The microphone button and the line shown in place of the message box while it records. `row` is the composer's row
 * (it is marked while recording); `onRecorded(blob)` gets every recording that was not cancelled.
 */
export function createVoiceRecorder(row, { onRecorded, fail }) {
  const mic = makeNode('button', 'team-mic');
  mic.type = 'button';
  mic.dataset.testid = 'team-voice-record';
  const time = makeNode('span', 'team-recording-time', '0:00');
  time.dataset.testid = 'team-voice-time';
  const line = makeNode('div', 'team-recording');
  line.dataset.testid = 'team-voice-recording';
  line.setAttribute('role', 'status');
  line.append(makeNode('span', 'team-recording-dot'), makeNode('span', 'team-recording-label', 'Recording'), time,
    makeButton('Cancel', 'team-voice-cancel', () => stop(false), 'ghost compact team-recording-cancel'));
  let recorder = null, starting = null, keep = false, pressedAt = 0, startedAt = 0, ticker = 0;

  function show(recording) {
    row.classList.toggle('is-recording', recording);
    mic.setAttribute('aria-label', recording ? 'Send the voice message' : 'Record a voice message (hold, or tap to start and stop)');
  }
  show(false);

  async function start(attempt) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Stopped, cancelled or replaced while the browser was still asking: the microphone is let go at once.
    if (starting !== attempt) { for (const track of stream.getTracks()) track.stop(); return; }
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.addEventListener('dataavailable', event => chunks.push(event.data));
    recorder.addEventListener('stop', () => {
      for (const track of stream.getTracks()) track.stop();
      const blob = new Blob(chunks, { type: recorder.mimeType });
      recorder = null;
      if (keep && blob.size) onRecorded(blob);
    }, { once: true });
    recorder.start();
    startedAt = Date.now();
    time.textContent = '0:00';
    ticker = setInterval(tick, 250);
    show(true);
  }

  function tick() {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    time.textContent = clockOf(seconds);
    if (seconds >= MAX_SECONDS) stop(true);
  }

  function stop(send) {
    starting = null;
    clearInterval(ticker);
    show(false);
    keep = send;
    recorder?.stop();
  }

  // One recording at a time: a second press while the browser asks for the microphone does not open a second one.
  const begin = () => {
    if (starting || recorder) return;
    const attempt = {};
    starting = attempt;
    attempt.done = start(attempt).catch(error => {
      if (starting === attempt) starting = null;
      const message = `The microphone could not be used: ${error.message}`;
      // Refusing or dismissing the browser's microphone prompt, or having no microphone, is for the person to settle:
      // a warning, not a reported error.
      if (PERSON_SETTLED.has(error.name)) toast(message, 8000, 'warning');
      else fail(new Error(message));
    });
  };
  // Leaving the page never keeps the microphone on.
  window.addEventListener('pagehide', () => { if (starting || recorder) stop(false); });
  mic.addEventListener('pointerdown', () => {
    if (recorder) { stop(true); return; }
    // Pressed again before the microphone opened: that is a cancel.
    if (starting) { stop(false); return; }
    pressedAt = Date.now();
    begin();
  });
  mic.addEventListener('pointerup', () => {
    const begun = starting;
    if (begun && Date.now() - pressedAt >= HOLD_MS) begun.done.then(() => { if (starting === begun) stop(true); });
  });
  // A keyboard press is a tap.
  mic.addEventListener('click', event => {
    if (event.detail !== 0) return;
    if (recorder) stop(true);
    else begin();
  });
  return { mic, line };
}

/** The answer to a spoken request read aloud: fetched once, played by itself once when `autoplay`, and played again at will. */
export function voiceReply(url, autoplay) {
  const box = makeNode('div', 'team-voice-reply');
  box.dataset.testid = 'team-voice-reply';
  const wait = makeNode('p', 'team-muted team-thinking');
  wait.append(makeNode('span', 'team-spinner'), 'Reading the answer aloud…');
  box.append(wait);
  apiBlob(url, { quietStatuses: [404, 409, 502] }).then(blob => {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.dataset.testid = 'team-voice-audio';
    audio.src = URL.createObjectURL(blob);
    box.replaceChildren(audio);
    // A browser may refuse to start sound the person did not start; the player then waits for them.
    if (autoplay) audio.play().catch(() => undefined);
  }, error => box.replaceChildren(makeNode('p', 'team-muted', `Not read aloud: ${error.cause?.message ?? error.message}`)));
  return box;
}
