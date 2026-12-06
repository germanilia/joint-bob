// Speaking into the message box, with the same microphone as a team's chat (team-voice.js): hold or tap to record. The
// recording is transcribed by the engine chosen in Settings → Voice and its words are added to the box, to read over and send.
import { api } from "./api.js";
import { setInputValue } from "./composer.js";
import { elements } from "./elements.js";
import { toast } from "./shell.js";
import { state } from "./state.js";
import { blobBase64, canRecord, createVoiceRecorder } from "./team-voice.js";

if (canRecord()) {
  const row = elements.messageInput.closest(".composer-row");
  const recorder = createVoiceRecorder(row, { onRecorded: blob => void transcribe(blob), fail: error => toast.error(error.message) });
  recorder.mic.id = "composerMic";
  recorder.mic.dataset.testid = "chat-voice-record";
  // Its own test IDs, apart from a team chat's recorder on the same page.
  recorder.line.dataset.testid = "chat-voice-recording";
  for (const part of ["time", "cancel"]) recorder.line.querySelector(`[data-testid="team-voice-${part}"]`).dataset.testid = `chat-voice-${part}`;
  row.insertBefore(recorder.line, elements.sendButton);
  row.insertBefore(recorder.mic, elements.sendButton);
  // The microphone is usable exactly when the box is.
  const follow = () => { recorder.mic.disabled = elements.messageInput.disabled; };
  new MutationObserver(follow).observe(elements.messageInput, { attributes: true, attributeFilter: ["disabled"] });
  follow();

  async function transcribe(blob) {
    const placeholder = elements.messageInput.placeholder;
    recorder.mic.setAttribute("aria-busy", "true");
    elements.messageInput.placeholder = "Transcribing…";
    try {
      const { text } = await api("/api/voice/transcribe", {
        method: "POST", quietStatuses: [409, 422],
        body: JSON.stringify({ audio: await blobBase64(blob), mimeType: blob.type, projectId: state.activeProjectId || null }),
      });
      const before = elements.messageInput.value.trimEnd();
      setInputValue(before ? `${before} ${text}` : text);
      elements.messageInput.focus();
    } catch (error) {
      // No engine ready, or no words heard, is for the person to settle: a warning, not a reported error.
      // Any other failed request was already shown by api(); a failure before it (reading the recording) is shown here.
      if ([409, 422].includes(error.status)) toast(error.cause?.message ?? error.message, 8000, "warning");
      else if (!error.path) toast.error(error.message);
    } finally {
      recorder.mic.removeAttribute("aria-busy");
      elements.messageInput.placeholder = placeholder;
    }
  }
}
