import { api } from "./api.js";
import { state } from "./state.js";

const dialog = document.querySelector("#automaticUpdateDialog");
const countdown = document.querySelector("#automaticUpdateCountdown");
const delay = document.querySelector("#automaticUpdateDelay");
let promptId;
let finishedPromptId;
let deadline;
let countdownTimer;
let checking = false;
let answering = false;

function closePrompt() {
  clearInterval(countdownTimer);
  promptId = undefined;
  if (dialog.open) dialog.close();
}

function showCountdown() {
  const seconds = Math.ceil((deadline - performance.now()) / 1000);
  if (seconds <= 0) {
    finishedPromptId = promptId;
    closePrompt();
    return;
  }
  countdown.textContent = `Joint Bob will restart to install the update in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

function canShowPrompt() {
  return state.authenticated && state.role === "admin" && !state.isRemoteLogin
    && !state.mustChangePassword && !state.needsEmail && !document.hidden && window.top === window;
}

async function checkPrompt() {
  if (checking || answering || !canShowPrompt()) return;
  checking = true;
  try {
    const { prompt } = await api("/api/update/prompt", { background: true, quietStatuses: [404] });
    if (answering || !canShowPrompt()) return;
    if (!prompt || prompt.id === finishedPromptId) {
      closePrompt();
      return;
    }
    if (prompt.id === promptId && dialog.open) return;
    closePrompt();
    promptId = prompt.id;
    deadline = performance.now() + prompt.remainingMs;
    delay.value = "1";
    dialog.showModal();
    countdownTimer = setInterval(showCountdown, 1000);
    showCountdown();
  } catch (error) {
    if (error.status !== 404) console.warn("Automatic update notice check failed", error.message);
  } finally {
    checking = false;
  }
}

async function answerPrompt(postponeHours) {
  if (answering || !promptId) return;
  const id = promptId;
  answering = true;
  try {
    await api("/api/update/prompt", { method: "POST", body: JSON.stringify({ id, postponeHours }), quietStatuses: [409] });
    finishedPromptId = id;
    closePrompt();
  } catch (error) {
    if (error.status === 409) {
      finishedPromptId = id;
      closePrompt();
    }
  } finally {
    answering = false;
  }
}

dialog.addEventListener("submit", (event) => {
  event.preventDefault();
  void answerPrompt(Number(delay.value));
});
dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  void answerPrompt(1);
});
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) void answerPrompt(1);
});
document.querySelector("#automaticUpdateNow").addEventListener("click", () => void answerPrompt(0));

setInterval(checkPrompt, 10_000);
document.addEventListener("visibilitychange", checkPrompt);
