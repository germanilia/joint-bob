---
name: voice-memos
description: Voice Memos — play or pause a recording, open edit or trim, duplicate, new folder, sidebar, settings; never starts recording
---

{
  "app": "Voice Memos",
  "ids": ["com.apple.VoiceMemos"],
  "names": ["voice memo", "voice recorder app", "voice memos app"],
  "flows": [
    {"id": "play-pause", "say": "Play or pause the selected recording", "phrases": ["(play|pause|unpause|resume) [it|this|that|memo|recording]", "(play|listen to) [selected] (memo|recording)"], "steps": [{"menu": ["Controls → Play/Pause Recording", "Recording → Play/Pause Recording"]}]},
    {"id": "trim", "say": "Open the trim controls for the recording", "phrases": ["trim [it|this|that|memo|recording]", "(cut|shorten) (memo|recording)"], "steps": [{"menu": ["Recording → Trim Recording", "Edit → Trim Recording"]}]},
    {"id": "edit", "say": "Open the recording in edit mode", "phrases": ["edit [it|this|that|memo|recording]"], "steps": [{"menu": ["Recording → Edit Recording", "Edit → Edit Recording"]}]},
    {"id": "duplicate", "say": "Duplicate the recording", "phrases": ["duplicate [it|this|that|memo|recording]", "(make|create) copy of [it|this|that|memo|recording]"], "steps": [{"menu": ["Recording → Duplicate", "File → Duplicate"]}]},
    {"id": "new-folder", "say": "Start a new folder", "phrases": ["(new|create|make|add) [new] folder"], "steps": [{"menu": ["File → New Folder"]}]},
    {"id": "settings", "say": "Open the settings of Voice Memos", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Voice Memos → Settings…", "Voice Memos → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
