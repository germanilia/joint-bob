# Voice

Settings → Voice (admins) chooses how this computer listens to recordings and speaks replies. It applies to the
microphone in the message box, a team's chat and Telegram.

- **Speech to text:** Automatic (Whisper on this computer when installed, then OpenAI, then ElevenLabs), or one engine
  only. OpenAI offers gpt-4o-transcribe, gpt-4o-mini-transcribe and whisper-1. The language may be English, Hebrew or
  left for the engine to tell.
- **Reading replies aloud:** Automatic (Kokoro on this computer, then OpenAI, then ElevenLabs), or one engine first.
  Kokoro speaks only English, so a Hebrew reply goes to the next engine that has a key. OpenAI speaks with
  gpt-4o-mini-tts in the chosen voice. A team may choose its own engine and OpenAI voice in its settings.
- **Keys:** OpenAI and ElevenLabs use the secret account of that type (Settings → Secrets) attached to the project, or
  to its workspace. Whisper and Kokoro need no key.
- **Local install:** choosing Whisper or Kokoro installs both on this computer (about 800 MB, once) when it has at least
  8 GB of memory and 4 cores. The status in Settings → Voice follows the install.

The message box microphone records while held, or from one tap until the next, and adds the transcribed words to the
box to read over before sending.

Talking with Bob ([control-center.md](control-center.md)) uses the same engines, with the key of the first project that has
one. Whisper stays loaded for two minutes after a recording, so a spoken conversation does not load it for every sentence.
