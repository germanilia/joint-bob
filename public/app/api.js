import { showSignedOut } from "./auth.js";
import { elements } from "./elements.js";
import { renderProjects } from "./project-list.js";
import { renderRecentSessionsDialog } from "./recents.js";
import { renderSessions } from "./session-list.js";
import { recordFailure } from "./error-report.js";
import { requestStarted } from "./action-feedback.js";
import { state } from "./state.js";

export const NO_RESPONSE = "No response was received. Check your connection.";
const SIGN_IN_PATHS = ["/api/auth/status", "/api/auth/login", "/api/auth/login/mfa"];
export const UNCERTAIN_WRITE = "Check whether the change took effect before trying again.";

function headers() {
  return state.csrfToken ? { "X-CSRF-Token": state.csrfToken, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
}

// A 401 on any other request means the session ended: the sign-in screen is the whole message.
function isSignedOutAnswer(status, path) {
  return status === 401 && !SIGN_IN_PATHS.includes(path);
}

function requestFailure(error, path, options, status) {
  const cause = error instanceof Error ? error : new Error(String(error));
  const method = (options.method || "GET").toUpperCase();
  // Query strings contain search text, local paths and sometimes credentials.
  const requestPath = path.split(/[?#]/)[0];
  const cancelled = cause.name === "AbortError" && Boolean(options.signal?.aborted) && options.signal.reason?.name === "AbortError" && status < 400;
  const timedOut = cause.name === "TimeoutError" || (cause.name === "AbortError" && options.signal?.reason?.name === "TimeoutError") || status === 408 || status === 504;
  const interrupted = cause.name === "AbortError" || cause.message === "This operation was aborted";
  // The node answered, but the caller's time limit ran out while the answer downloaded: the
  // connection was too slow (a phone opening the app), not the node. Or it ran out while a read that
  // got no answer waited to be asked again (a node restarting for an update): also not the node.
  const slowDownload = timedOut && ((status >= 200 && status < 300) || Boolean(cause.answerLost));
  // No answer arrived, or the connection dropped or crawled while it downloaded (see readBody).
  const noAnswer = status === 0 || Boolean(cause.answerLost) || slowDownload;
  let reason = cause.message;
  if (cancelled) reason = "The request was cancelled.";
  else if (slowDownload) reason = NO_RESPONSE;
  else if (timedOut) reason = "The request timed out.";
  else if (interrupted) reason = "The request was interrupted before completion. No reason was provided.";
  else if (noAnswer && cause.name === "TypeError") reason = NO_RESPONSE;
  else if (cause.name === "SyntaxError") reason = "The server returned an unreadable response.";
  const uncertainWrite = !["GET", "HEAD"].includes(method) && (interrupted || timedOut || status < 400);
  const message = `Could not complete ${method} ${requestPath}: ${reason}${uncertainWrite ? ` ${UNCERTAIN_WRITE}` : ""}`;
  // Refusing to delete a conversation mid-turn, or one two machines both claim, is expected, not an error:
  // nothing is reported, and the code that asked for the delete shows a warning.
  const deleteRefused = method === "DELETE" && status === 409 && /^\/api\/projects\/[^/]+\/sessions$/.test(requestPath);
  const turnRunning = deleteRefused && cause.message === "Wait for the current turn to finish before deleting";
  const ownershipConflict = deleteRefused && cause.message === "Two machines claim this conversation: open it and choose Take ownership, then delete it";
  const failure = Object.assign(new Error(message, { cause }), {
    name: cause.name, method, path: requestPath, status, details: cause.details, cancelled, turnRunning, ownershipConflict,
  });
  // Most callers catch and toast only the message, so record diagnostics here.
  // Never log request headers, bodies or query values.
  // `quietStatuses` are outcomes the caller handles itself: no toast and no error report.
  // `background` marks best-effort housekeeping (read watermarks, recents, telemetry): a dropped
  // connection still logs locally, but does not pin the disconnect / unsaved-change banner.
  if (!cancelled && !isSignedOutAnswer(status, path) && !options.quietStatuses?.includes(status)) {
    recordFailure({ method, path: requestPath, status, name: cause.name, message: cause.message, reason, details: cause.details, cancelled, uncertainWrite });
    console.warn("API request failed", { method, path: requestPath, status, name: cause.name, message: reason });
    if (!(options.background && noAnswer) && !turnRunning && !ownershipConflict) {
      window.dispatchEvent(new CustomEvent("joint-bob-client-error", { detail: { kind: "toast", message } }));
    }
  }
  return failure;
}

// A read that got no answer at all (a laptop waking, a changed network) is asked again before anyone
// hears of it. Writes are never repeated: they may have reached the server. A background write the
// app did not answer counts as a dropped connection.
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000];

// The relay or a reverse proxy answers 502/503 in plain text or HTML when it cannot reach the app,
// as during an update restart. The app's own errors are JSON.
function proxyCouldNotReachApp(response) {
  return [502, 503].includes(response.status) && !(response.headers.get("Content-Type") || "").includes("application/json");
}

// A starting or updating app answers 503 with Retry-After. The app never answers 408: Node itself
// does, when the request came on a connection opened more than a minute earlier (headersTimeout),
// as when a Mac slept between opening it and sending; the app never saw the request.
function appNotAnsweringYet(response) {
  if (response.status === 408) return true;
  if (response.status === 503 && response.headers.has("Retry-After")) return true;
  return proxyCouldNotReachApp(response);
}

async function fetchWithRetry(path, init) {
  const read = ["GET", "HEAD"].includes((init.method || "GET").toUpperCase());
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(path, init);
      // A proxy that could not reach the app is no answer for any request; the relay may still have
      // delivered a write, so the caller hears that its outcome is uncertain, not a report.
      const noAnswer = read || init.background ? appNotAnsweringYet(response) : proxyCouldNotReachApp(response);
      if (!noAnswer) return response;
      await response.body?.cancel();
      throw new TypeError(`The app did not answer yet (HTTP ${response.status})`);
    } catch (error) {
      // The caller's time limit ran out after the app had not answered: that is no answer, not a slow app.
      if (attempt > 0 && init.signal?.aborted) throw Object.assign(error, { answerLost: true });
      if (!read || error.name !== "TypeError" || init.signal?.aborted || attempt === RETRY_DELAYS_MS.length) throw error;
      // A cancellation during the wait ends it; the next fetch then rejects with the caller's reason.
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, RETRY_DELAYS_MS[attempt]);
        init.signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  }
}

// A connection lost while the answer downloads (a phone changing network) rejects the body read with a
// TypeError ("Failed to fetch" in Chrome) after the status arrived. It is still no answer, so it is marked here,
// where it can only be the network, and not in a caller's own code.
function readBody(reading) {
  return reading.catch((error) => { throw error.name === "TypeError" ? Object.assign(error, { answerLost: true }) : error; });
}

async function send(path, options, consume) {
  let status = 0;
  let answered = false;
  const finished = requestStarted({ write: !["GET", "HEAD"].includes((options.method || "GET").toUpperCase()), background: Boolean(options.background) });
  try {
    const response = await fetchWithRetry(path, { ...options, cache: "no-store", headers: { ...headers(), ...(options.headers || {}) } });
    status = response.status;
    window.dispatchEvent(new Event("joint-bob-server-answered"));
    // 304 answers only a read that sent the ETag of the answer it kept (api below).
    if (!response.ok && !(status === 304 && options.headers?.["If-None-Match"])) {
      if (isSignedOutAnswer(status, path)) showSignedOut();
      const body = await response.json().catch((error) => {
        if (error.name !== "SyntaxError") throw error;
        return { error: response.statusText || `HTTP ${status}` };
      });
      throw Object.assign(new Error(body.error || response.statusText || `HTTP ${status}`), { details: body.details });
    }
    // Reading a JSON, file or streamed body can fail after fetch has succeeded.
    const value = await consume(response);
    answered = true;
    return value;
  } catch (error) {
    throw requestFailure(error, path, options, status);
  } finally {
    finished(answered);
  }
}

/**
 * The last answer to each read, with its ETag, so the next read of the same path can ask "has it changed?" and get an
 * empty 304 when it has not. Pages poll the same lists every few seconds, and through a slow link the full answers were
 * the wait: on 2026-12-12 a Mac reached the Contigos relay at 30–120 KB/s, and its team chat downloaded the same requests
 * every 4 s. The node still builds each answer (Express compares its ETag); only the bytes are saved. Kept per signed-in
 * session, the most recently read paths up to 8 M characters in all, each up to 1 M; every caller gets its own parsed
 * copy.
 *
 * `var` and a store made on first use, not module-level `const`: api() is called by modules in an import cycle with this
 * one, and Safari evaluates that cycle so that a call can come before this module's body has run. A `const` does not
 * exist until then, and on 2026-12-13 reading one threw "Cannot access 'keptAnswers' before initialization" and kept
 * the app from starting in Safari. A `var` exists from the start.
 */
var keptStore;

function kept() {
  return keptStore ??= { answers: new Map(), chars: 0, maxAnswer: 1_000_000, maxTotal: 8_000_000 };
}

function forgetAnswer(key) {
  const store = kept();
  const answer = store.answers.get(key);
  if (!answer) return;
  store.answers.delete(key);
  store.chars -= answer.text.length;
}

function keepAnswer(key, etag, text) {
  const store = kept();
  forgetAnswer(key);
  if (!etag || text.length > store.maxAnswer) return;
  store.answers.set(key, { etag, text });
  store.chars += text.length;
  while (store.chars > store.maxTotal) forgetAnswer(store.answers.keys().next().value);
}

export async function api(path, options = {}) {
  if ((options.method || "GET").toUpperCase() !== "GET") return send(path, options, (response) => response.status === 204 ? null : readBody(response.json()));
  const key = `${state.csrfToken ?? ""} ${path}`;
  const answer = kept().answers.get(key);
  // Cache-Control here keeps the browser from adding "no-cache", which tells the node not to answer 304.
  const asked = answer ? { ...options, headers: { "If-None-Match": answer.etag, "Cache-Control": "max-age=0", ...(options.headers || {}) } } : options;
  return send(path, asked, async (response) => {
    if (response.status === 304 && answer) {
      keepAnswer(key, answer.etag, answer.text);
      return JSON.parse(answer.text);
    }
    if (response.status === 204) { forgetAnswer(key); return null; }
    const text = await readBody(response.text());
    keepAnswer(key, response.headers.get("etag"), text);
    return JSON.parse(text);
  });
}

/** For a route that replies with a file, such as audio. */
export async function apiBlob(path, options = {}) {
  return send(path, options, (response) => readBody(response.blob()));
}

const NDJSON = "application/x-ndjson";

/** Calls a route that streams JSON lines, handing each line to onLine. A plain JSON reply arrives as one "done" line. */
export async function apiLines(path, options, onLine) {
  return send(path, { ...options, headers: { Accept: `${NDJSON}, application/json`, ...(options.headers || {}) } }, async (response) => {
    if (!response.headers.get("content-type")?.startsWith(NDJSON)) { onLine({ type: "done", ...await readBody(response.json()) }); return; }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (let chunk = await readBody(reader.read()); !chunk.done; chunk = await readBody(reader.read())) {
      buffer += chunk.value;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) onLine(JSON.parse(line));
    }
    if (buffer.trim()) onLine(JSON.parse(buffer));
  });
}

export async function savePreferences(partial, options = {}) {
  return api("/api/preferences", { ...options, method: "PUT", body: JSON.stringify(partial) });
}

let pinsReadVersion = 0;
let confirmedPins;
let pinWrites = Promise.resolve();
const pendingPins = new Map();
let pinsAuthToken;

function pinScope() {
  if (pinsAuthToken !== state.csrfToken) {
    pinsAuthToken = state.csrfToken;
    confirmedPins = undefined;
    pendingPins.clear();
    ++pinsReadVersion;
  }
  return pinsAuthToken;
}

function renderPins() {
  state.replicatedPinnedProjectIds = [...confirmedPins.projectIds];
  state.pinnedConversations = [...confirmedPins.conversations];
  for (const change of pendingPins.values()) {
    if (change.kind === "project") {
      state.replicatedPinnedProjectIds = state.replicatedPinnedProjectIds.filter((id) => id !== change.projectId);
      if (change.pinned) state.replicatedPinnedProjectIds.push(change.projectId);
    } else {
      state.pinnedConversations = state.pinnedConversations.filter((pin) => !(pin.projectId === change.projectId && pin.engine === change.engine && pin.sessionId === change.sessionId));
      if (change.pinned) state.pinnedConversations.push({ projectId: change.projectId, engine: change.engine, sessionId: change.sessionId });
    }
  }
  renderProjects();
  renderSessions();
  if (elements.recentSessionsDialog.open) renderRecentSessionsDialog();
  window.dispatchEvent(new Event("conversation-pins-changed"));
}

export async function loadPins() {
  const token = pinScope();
  const version = ++pinsReadVersion;
  const pins = await api("/api/pins");
  if (version !== pinsReadVersion || token !== state.csrfToken) return;
  confirmedPins = pins;
  renderPins();
}

/** Preserve click order on the wire and overlay unacknowledged intent on snapshots. */
export function savePin(target, pinned) {
  const token = pinScope();
  confirmedPins ??= { projectIds: [...state.replicatedPinnedProjectIds], conversations: [...state.pinnedConversations] };
  const key = JSON.stringify([target.kind, target.projectId, target.engine, target.sessionId]);
  const change = { ...target, pinned };
  pendingPins.set(key, change);
  ++pinsReadVersion;
  renderPins();
  const write = pinWrites.then(() => {
    if (token !== state.csrfToken) throw new Error("Sign-in changed before pin could be saved");
    return api("/api/pins", { method: "PUT", body: JSON.stringify(change) });
  });
  pinWrites = write.catch(() => {});
  return write.then((pins) => { if (token === state.csrfToken) confirmedPins = pins; }).finally(() => {
    if (token !== state.csrfToken) return;
    ++pinsReadVersion;
    if (pendingPins.get(key) === change) pendingPins.delete(key);
    renderPins();
    // Also reconcile uncertain failures; never retry a mutation automatically.
    void loadPins().catch((error) => console.warn("Could not reconcile pins", error));
  });
}

export function savePreferencesInBackground(partial) {
  void savePreferences(partial, { background: true }).catch((error) => console.warn("Could not save preferences", error));
}
