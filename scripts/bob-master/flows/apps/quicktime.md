---
name: quicktime
description: QuickTime Player — recording windows (not started), open file, export, loop, full screen, clips, trim, rotate and flip, zoom
---

{
  "app": "QuickTime",
  "ids": ["com.apple.QuickTimePlayerX"],
  "names": ["quicktime player", "quick time", "quick time player"],
  "flows": [
    {"id": "new-screen-recording", "say": "Open the screen recording controls without starting a recording", "phrases": ["(new|open|set up|show) [new] (screen recording|screen capture|screen recorder)"], "steps": [{"menu": ["File → New Screen Recording"], "keys": "cmd+ctrl+n"}]},
    {"id": "new-audio-recording", "say": "Open the audio recording window without starting a recording", "phrases": ["(new|open|set up|show) [new] (audio recording|sound recording|voice recording|audio recorder)"], "steps": [{"menu": ["File → New Audio Recording"]}]},
    {"id": "new-movie-recording", "say": "Open the movie recording window without starting a recording", "phrases": ["(new|open|set up|show) [new] (movie recording|video recording|camera recording|webcam recording)"], "steps": [{"menu": ["File → New Movie Recording"], "keys": "cmd+opt+n"}]},
    {"id": "export-audio", "say": "Open the export dialog for the audio only", "phrases": ["export (audio|sound) [only]", "(save|export) [it|this] as audio [only]"], "steps": [{"menu": ["File → Export As → Audio Only…"]}]},
    {"id": "export", "say": "Open the export dialog for the movie", "phrases": ["export [it|this|movie|video|recording]", "(save|export) [it|this|movie|video] as (movie|video|1080p|720p|4k|480p)"], "steps": [{"menu": ["File → Export…", "File → Export As → 1080p…"]}]},
    {"id": "loop", "say": "Turn looping on or off", "phrases": ["[turn on|turn off|toggle|enable|disable] (loop|looping|repeat)", "(loop|repeat) [it|this|movie|video]", "play [it] on (loop|repeat)"], "steps": [{"menu": ["View → Loop"], "keys": "cmd+opt+l"}]},
    {"id": "fullscreen", "say": "Enter full screen", "phrases": ["(enter|go|switch to|go to) full screen", "full screen [mode]", "make it full screen"], "steps": [{"menu": ["View → Enter Full Screen"], "keys": "cmd+ctrl+f", "else": "QuickTime Player is already in full screen."}]},
    {"id": "exit-fullscreen", "say": "Leave full screen", "phrases": ["(exit|leave|quit|close) full screen [mode]"], "steps": [{"menu": ["View → Exit Full Screen"], "else": "QuickTime Player is not in full screen."}]},
    {"id": "clips", "say": "Show or hide the clips of the movie", "phrases": ["(show|hide|open|close) clips", "clips view"], "steps": [{"menu": ["View → Show Clips", "View → Hide Clips"], "keys": "cmd+e"}]},
    {"id": "trim", "say": "Open the trim bar", "phrases": ["trim [it|this|movie|video|clip|recording]", "(cut|shorten) [movie|video|clip|recording] length", "(open|show) trim [bar|tool]"], "steps": [{"menu": ["Edit → Trim…"], "keys": "cmd+t"}]},
    {"id": "rotate-left", "say": "Rotate the movie to the left", "phrases": ["rotate [it|movie|video|clip] (left|counterclockwise|anticlockwise|to left)", "rotate [it|movie|video|clip]"], "steps": [{"menu": ["Edit → Rotate Left"], "keys": "cmd+shift+l"}]},
    {"id": "rotate-right", "say": "Rotate the movie to the right", "phrases": ["rotate [it|movie|video|clip] (right|clockwise|to right)"], "steps": [{"menu": ["Edit → Rotate Right"], "keys": "cmd+shift+r"}]},
    {"id": "flip-horizontal", "say": "Flip the movie horizontally", "phrases": ["flip [it|movie|video|clip] [horizontally|horizontal|sideways]", "mirror [it|movie|video|clip]"], "steps": [{"menu": ["Edit → Flip Horizontal"], "keys": "cmd+shift+h"}]},
    {"id": "flip-vertical", "say": "Flip the movie vertically", "phrases": ["flip [it|movie|video|clip] (vertically|vertical|upside down)"], "steps": [{"menu": ["Edit → Flip Vertical"], "keys": "cmd+shift+v"}]}
  ]
}
