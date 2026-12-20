---
name: facetime
description: FaceTime — settings, full screen and minimize; never starts a call
---

{
  "app": "FaceTime",
  "ids": ["com.apple.FaceTime"],
  "flows": [
    {"id": "settings", "say": "Open FaceTime settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["FaceTime → Settings…", "FaceTime → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"]}]},
    {"id": "minimize", "say": "Minimize the FaceTime window", "phrases": ["minimi[sz]e [window]"], "steps": [{"menu": ["Window → Minimize"], "keys": "cmd+m"}]}
  ]
}
