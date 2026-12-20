---
name: whatsapp
description: WhatsApp — new chat or group, search, chat views, next and previous chat, contact info, text size, call controls, settings
---

{
  "app": "WhatsApp",
  "ids": ["net.whatsapp.WhatsApp"],
  "flows": [
    {"id": "new-chat", "say": "Start a new chat, without sending anything", "phrases": ["(new|create|start|open) [new] chat", "new message"], "steps": [{"menu": ["File → New Chat"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-group", "say": "Start creating a new group", "phrases": ["(new|create|start|make) [new] group"], "steps": [{"menu": ["File → New group"], "keys": "cmd+shift+n"}]},
    {"id": "search-chat", "say": "Open the search of the open chat", "phrases": ["(search|find) (in|inside) this chat", "search this chat", "find in chat"], "steps": [{"menu": ["Chat → Search Chat"], "keys": "cmd+opt+f"}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"menu": ["File → Search"], "keys": "cmd+f"}]},
    {"id": "find-in-chat", "say": "Search for words only within the open chat", "ask": {"input": "Which words are the full search text, without the instruction or location?"}, "phrases": ["(search|find) [in|inside] (this|current|open) chat for {input}", "(search for|find|look for) {input} (in|inside) (this|current|open) chat"], "steps": [{"type": "{{input}}", "via": ["Chat → Search Chat"], "searchField": "Search"}]},
    {"id": "search", "say": "Search WhatsApp for a chat or message", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["File → Search"]}]},
    {"id": "contact-info", "say": "Show the contact or group info of the open chat", "phrases": ["(show|open) (contact|group|chat) (info|details)", "(contact|group|chat) (info|details)", "who is this"], "steps": [{"menu": ["Chat → Contact Info"], "keys": "cmd+shift+i"}]},
    {"id": "unread", "say": "Mark the open chat as unread", "phrases": ["mark [chat] as unread", "mark (this|it) unread"], "steps": [{"menu": ["Chat → Mark as unread"], "keys": "cmd+shift+u"}]},
    {"id": "new-window", "say": "Open the chat in its own window", "phrases": ["open chat in new window", "(pop out|detach) chat"], "steps": [{"menu": ["Chat → Open in New Window"], "keys": "cmd+opt+o"}]},
    {"id": "jump-end", "say": "Jump to the newest message in the chat", "phrases": ["(jump|scroll|go) to (end|bottom|latest|newest) [message|messages]", "(scroll|go) to (bottom|end)"], "steps": [{"menu": ["Chat → Jump to End"]}]},
    {"id": "chats", "say": "Show the list of chats", "phrases": ["(show|open|go to) chats", "(show|open|go to) all chats"], "steps": [{"menu": ["View → Chats"], "keys": "ctrl+1"}]},
    {"id": "updates", "say": "Show the Updates tab with statuses", "phrases": ["(show|open|go to) (updates|status|statuses)"], "steps": [{"menu": ["View → Updates"], "keys": "ctrl+2"}]},
    {"id": "communities", "say": "Show the Communities tab", "phrases": ["(show|open|go to) communities"], "steps": [{"menu": ["View → Communities"], "keys": "ctrl+3"}]},
    {"id": "calls", "say": "Show the Calls tab", "phrases": ["(show|open|go to) (calls|call history|call log)"], "steps": [{"menu": ["View → Calls"], "keys": "ctrl+4"}]},
    {"id": "media", "say": "Show the Media tab", "phrases": ["(show|open|go to) media"], "steps": [{"menu": ["View → Media"], "keys": "ctrl+5"}]},
    {"id": "profile", "say": "Show my profile", "phrases": ["(show|open|go to) profile"], "steps": [{"menu": ["View → Profile"], "keys": "ctrl+p"}]},
    {"id": "settings", "say": "Open WhatsApp settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["WhatsApp → Settings"], "keys": "cmd+comma"}]},
    {"id": "back", "say": "Go back to the previous view", "phrases": ["[go] back", "(previous|last) (page|screen|view)"], "steps": [{"menu": ["View → Back"], "keys": "cmd+leftbracket"}]},
    {"id": "next-chat", "say": "Go to the next chat in the list", "phrases": ["next chat", "(go|switch) to next chat"], "steps": [{"menu": ["View → Next Chat"], "keys": "cmd+shift+rightbracket"}]},
    {"id": "previous-chat", "say": "Go to the previous chat in the list", "phrases": ["(previous|last) chat", "(go|switch) to (previous|last) chat"], "steps": [{"menu": ["View → Previous Chat"], "keys": "cmd+shift+leftbracket"}]},
    {"id": "sidebar", "say": "Make the sidebar smaller or bigger", "phrases": ["(minimize|collapse|shrink|hide|show|expand) sidebar", "toggle sidebar"], "steps": [{"menu": ["View → Minimize Sidebar"], "keys": "cmd+opt+s"}]},
    {"id": "text-bigger", "say": "Make the text bigger", "phrases": ["zoom in", "(make|text) bigger", "(increase|raise) (zoom|text size)"], "steps": [{"menu": ["View → Text Size → Make Text Bigger"]}]},
    {"id": "text-smaller", "say": "Make the text smaller", "phrases": ["zoom out", "(make|text) smaller", "(decrease|lower|reduce) (zoom|text size)"], "steps": [{"menu": ["View → Text Size → Make Text Smaller"]}]},
    {"id": "text-normal", "say": "Reset the text to normal size", "phrases": ["(reset|normal|default|actual) (zoom|size|text size)", "(make|set) text normal [size]"], "steps": [{"menu": ["View → Text Size → Make Text Normal Size"]}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"]}]},
    {"id": "main-window", "say": "Show the main WhatsApp window", "phrases": ["(show|bring up|open) main window"], "steps": [{"menu": ["WhatsApp → Open main window"]}]},
    {"id": "call-mute", "say": "Mute or unmute my microphone in the call", "phrases": ["(mute|unmute) [myself|me|mic|microphone]", "toggle (mic|microphone|mute)"], "steps": [{"menu": ["Call → Mute Microphone"], "keys": "ctrl+cmd+m", "else": "There is no call running in WhatsApp."}]},
    {"id": "call-camera", "say": "Turn my camera on or off in the call", "phrases": ["(start|stop) (video|camera|webcam)", "(turn|switch) (on|off) (video|camera|webcam)", "toggle (video|camera|webcam)"], "steps": [{"menu": ["Call → Turn Off Camera", "Call → Turn On Camera"], "else": "There is no call running in WhatsApp."}]},
    {"id": "call-hand", "say": "Raise my hand in the call", "phrases": ["raise [hand]", "put up hand"], "steps": [{"menu": ["Call → Raise Hand"], "else": "There is no call running in WhatsApp."}]},
    {"id": "call-participants", "say": "Show the participants of the call", "phrases": ["(show|open) participants", "who is (in|on) call"], "steps": [{"menu": ["Call → Show Participants"], "else": "There is no call running in WhatsApp."}]},
    {"id": "message-to", "say": "Find a person or group by name, check the match and open the chat without sending", "ask": {"input": "Which words from `request` are the person or group to message, with no extra words?"}, "phrases": ["(chat|talk) (with|to) {input}", "(open|go to) chat (with|for) {input}", "(open|go to) {input} chat"], "steps": [{"type": "{{input}}", "via": ["File → Search"]}, {"work": true}]}
  ]
}
