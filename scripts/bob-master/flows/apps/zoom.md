---
name: zoom
description: Zoom — join or start a meeting, schedule one, share the screen, mute, video, chat, participants, views, settings
---

{
  "app": "Zoom",
  "ids": ["us.zoom.xos"],
  "names": ["zoom.us", "zoom workplace"],
  "flows": [
    {"id": "join-id", "say": "Join the meeting with a given meeting number", "phrases": ["join [meeting] [id|number|code] {id:digits}", "join meeting [with] [id|number|code] {id:digits}"], "steps": [{"link": "zoommtg://zoom.us/join?confno={{id}}"}]},
    {"id": "join", "say": "Open the Join Meeting window", "phrases": ["join meeting", "(join|enter) (call|conference)"], "steps": [{"menu": ["Zoom Workplace → Join meeting...", "zoom.us → Join meeting..."], "keys": "cmd+j"}]},
    {"id": "start", "say": "Start an instant meeting of my own", "phrases": ["(start|begin|host|create|new) [new|instant] meeting", "new meeting"], "steps": [{"menu": ["Zoom Workplace → Start meeting", "zoom.us → Start meeting"]}]},
    {"id": "schedule", "say": "Open the window to schedule a meeting", "phrases": ["(schedule|plan|set up) [new] meeting", "new scheduled meeting"], "steps": [{"menu": ["Zoom Workplace → Schedule meeting...", "zoom.us → Schedule meeting..."], "keys": "cmd+d"}]},
    {"id": "share-menu", "say": "Open the screen share picker", "phrases": ["(share|present) screen", "start (sharing|screen sharing|screen share|presenting)", "screen share"], "steps": [{"menu": ["Zoom Workplace → Screen share...", "zoom.us → Screen share..."], "keys": "ctrl+cmd+s"}]},
    {"id": "settings", "say": "Open Zoom's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Zoom Workplace → Settings...", "zoom.us → Preferences...", "zoom.us → Settings..."], "keys": "cmd+comma"}]},
    {"id": "mute", "say": "Mute or unmute my microphone in the meeting", "phrases": ["(mute|unmute) [myself|me|mic|microphone|audio|sound]", "(turn|switch) (on|off) (mic|microphone|audio)", "toggle (mic|microphone|audio|mute)"], "steps": [{"menu": ["Meeting → Mute Audio", "Meeting → Unmute Audio"], "keys": "cmd+shift+a"}]},
    {"id": "video", "say": "Start or stop my video in the meeting", "phrases": ["(start|stop) (video|camera|webcam)", "(turn|switch) (on|off) (video|camera|webcam)", "(hide|show) (video|camera|webcam)", "toggle (video|camera|webcam)"], "steps": [{"menu": ["Meeting → Stop Video", "Meeting → Start Video"], "keys": "cmd+shift+v"}]},
    {"id": "hand", "say": "Raise or lower my hand in the meeting", "phrases": ["(raise|lower) hand", "put hand (up|down)", "toggle hand"], "steps": [{"menu": ["Meeting → Raise Hand", "Meeting → Lower Hand"]}]},
    {"id": "chat", "say": "Show or hide the meeting chat", "phrases": ["(show|hide|open|close|toggle) (meeting|in meeting|in-meeting) chat", "(show|hide|open|close|toggle) chat"], "steps": [{"menu": ["Meeting → Show Chat", "Meeting → Hide Chat", "Meeting → Close Chat"], "keys": "cmd+shift+h"}]},
    {"id": "participants", "say": "Show or hide the participants list", "phrases": ["(show|hide|open|close|toggle) (participants|participant list|attendees|people)", "who is in meeting"], "steps": [{"menu": ["Meeting → Show Participants", "Meeting → Hide Participants", "Meeting → Close Participants"], "keys": "cmd+u"}]},
    {"id": "view", "say": "Switch between speaker view and gallery view", "phrases": ["(switch|change|toggle) (view|layout)", "(speaker|gallery) view", "(switch|change|go) to (speaker|gallery) [view]"], "steps": [{"keys": "cmd+shift+w"}]},
    {"id": "fullscreen", "say": "Enter or leave full screen in the meeting", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["Meeting → Enter Full Screen", "Meeting → Exit Full Screen"], "keys": "cmd+shift+f"}]},
    {"id": "minimal", "say": "Switch the meeting window to the minimal size", "phrases": ["(minimal|mini|compact|small) (window|view|mode)", "(shrink|minimize) meeting [window]"], "steps": [{"keys": "cmd+shift+m"}]},
    {"id": "back", "say": "Go back to the previous page", "phrases": ["[go] back", "(previous|last) (page|screen|view)"], "steps": [{"menu": ["Edit → Back"]}]},
    {"id": "onward", "say": "Go forward again", "phrases": ["[go] forward", "next (page|screen|view)"], "steps": [{"menu": ["Edit → Forward"]}]},
    {"id": "screenshot", "say": "Take a screenshot with Zoom", "phrases": ["(take|capture) screenshot"], "steps": [{"menu": ["Edit → Screenshot"]}]},
    {"id": "search", "say": "Search Zoom for a contact, chat or meeting", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Search"], "submit": true}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|field]"], "steps": [{"menu": ["Edit → Search"]}]}
  ]
}
