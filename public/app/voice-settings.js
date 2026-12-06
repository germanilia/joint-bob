// Settings → Voice: this computer's engines for listening to recordings and reading replies aloud. Every change saves.
// Choosing this computer's own engine installs it right away; the status below follows the install until it is done.
import { api } from "./api.js";

const byId = id => document.getElementById(id);
const fields = { listen: "voiceListen", openaiListenModel: "voiceOpenaiListenModel", language: "voiceLanguage", reply: "voiceReply", openaiVoice: "voiceOpenaiVoice" };
let wired = false, polling = null;

export async function loadVoiceSettings() {
  render(await api("/api/voice-settings"));
  if (wired) return;
  wired = true;
  for (const id of Object.values(fields)) byId(id).addEventListener("change", () => void save());
  byId("voiceLocalInstall").addEventListener("click", () => void install());
}

function render(view) {
  const voices = byId("voiceOpenaiVoice");
  if (!voices.options.length) for (const voice of view.choices.openaiVoices) voices.append(new Option(voice[0].toUpperCase() + voice.slice(1), voice));
  for (const [key, id] of Object.entries(fields)) byId(id).value = view.settings[key];
  // The OpenAI choices matter only where OpenAI may be used.
  byId("voiceOpenaiListenModel").closest("label").hidden = !["auto", "openai"].includes(view.settings.listen);
  byId("voiceOpenaiVoice").closest("label").hidden = !["auto", "openai"].includes(view.settings.reply);
  renderLocal(view.local);
}

function renderLocal(local) {
  const status = byId("voiceLocalStatus"), install = byId("voiceLocalInstall");
  install.hidden = !local.allowed || local.installed || local.installing;
  status.textContent = !local.allowed ? `Whisper and Kokoro cannot run here: ${local.reason}`
    : local.installing ? "Installing Whisper and Kokoro on this computer (about 800 MB, once)…"
      : local.installed ? "Whisper and Kokoro are installed on this computer."
        : local.installError ? `Installing failed: ${local.installError}` : "Whisper and Kokoro are not installed on this computer.";
  clearTimeout(polling);
  if (local.installing) polling = setTimeout(() => void api("/api/voice-settings").then(view => renderLocal(view.local)), 5000);
}

async function save() {
  const settings = Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, byId(id).value]));
  const status = byId("voiceStatus");
  status.textContent = "Saving…";
  try {
    render(await api("/api/voice-settings", { method: "PUT", body: JSON.stringify(settings) }));
    status.textContent = "Saved.";
  } catch (error) {
    status.textContent = error.message;
  }
}

async function install() {
  await api("/api/story-settings/local-voice/install", { method: "POST" });
  render(await api("/api/voice-settings"));
}
