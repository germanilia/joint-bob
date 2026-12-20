---
name: teams
description: Microsoft Teams — search, chat with someone, new chat, settings, mute, video, raise hand, share, zoom, shortcuts list
---

{
  "app": "Teams",
  "ids": ["com.microsoft.teams2", "com.microsoft.teams"],
  "names": ["microsoft teams", "ms teams"],
  "flows": [
    {"id": "chat-with", "say": "Find a person in the search box so a chat with them can be opened and written", "ask": {"input": "Which words from `request` are the person's name, with no extra words?"}, "phrases": ["(chat|talk) (with|to) {input}", "(open|start) chat with {input}", "(new|start) chat (with|to) {input}"], "steps": [{"type": "{{input}}", "via": "cmd+e", "submit": true}, {"work": true}]},
    {"id": "search", "say": "Search Teams for people, messages or files", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": "cmd+e", "submit": true}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"keys": "cmd+e"}]},
    {"id": "new-chat", "say": "Start a new chat", "phrases": ["(new|create|start|make) [new] chat", "new message"], "steps": [{"keys": "cmd+n"}, {"work": true}]},
    {"id": "settings", "say": "Open Teams settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Microsoft Teams → Settings…"], "keys": "cmd+comma"}]},
    {"id": "mute", "say": "Mute or unmute my microphone in the call", "phrases": ["(mute|unmute) [myself|me|mic|microphone|audio]", "(turn|switch) (on|off) [mic|microphone]", "toggle [mic|microphone|mute]"], "steps": [{"keys": "cmd+shift+m"}]},
    {"id": "video", "say": "Turn my camera on or off in the call", "phrases": ["(start|stop) (video|camera|webcam)", "(turn|switch) (on|off) (video|camera|webcam)", "(hide|show) (video|camera|webcam)", "toggle (video|camera|webcam)"], "steps": [{"keys": "cmd+shift+o"}]},
    {"id": "hand", "say": "Raise or lower my hand in the meeting", "phrases": ["(raise|lower|put up|put down) hand"], "steps": [{"keys": "cmd+shift+k"}]},
    {"id": "share", "say": "Open the share content tray in the meeting", "phrases": ["(share|present) [screen|content|desktop]", "start (sharing|screen sharing|presenting)", "stop (sharing|screen sharing|presenting)"], "steps": [{"keys": "cmd+shift+e"}]},
    {"id": "shortcuts", "say": "Show the list of keyboard shortcuts", "phrases": ["(show|open|list) [keyboard] shortcuts", "keyboard shortcuts", "(what are|show me) shortcuts"], "steps": [{"keys": "cmd+period"}]},
    {"id": "zoom-in", "say": "Make everything bigger", "phrases": ["zoom in", "(make|text) bigger", "(increase|raise) (zoom|text size)"], "steps": [{"menu": ["View → Zoom In"], "keys": "cmd+equal"}]},
    {"id": "zoom-out", "say": "Make everything smaller", "phrases": ["zoom out", "(make|text) smaller", "(decrease|lower|reduce) (zoom|text size)"], "steps": [{"menu": ["View → Zoom Out"], "keys": "cmd+minus"}]},
    {"id": "zoom-reset", "say": "Reset the zoom to normal size", "phrases": ["(reset|normal|default|actual) (zoom|size)", "zoom (reset|normal|default)"], "steps": [{"menu": ["View → Actual Size"], "keys": "cmd+0"}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"]}]},
    {"id": "main-window", "say": "Show the main Teams window", "phrases": ["(show|bring up|open) main window"], "steps": [{"menu": ["Microsoft Teams → Show Main Window"]}]},
    {"id": "undo", "say": "Undo the last edit", "phrases": ["undo [that|it]"], "steps": [{"menu": ["Edit → Undo"], "keys": "cmd+z"}]}
  ]
}
