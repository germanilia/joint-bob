---
name: discord
description: Discord — jump to a server, channel or person, mute, deafen, search, settings
---

{
  "app": "Discord",
  "ids": ["com.hnc.Discord"],
  "flows": [
    {"id": "mute", "say": "Mute or unmute my microphone", "phrases": ["(mute|unmute) [myself|me|mic|microphone]", "toggle (mic|microphone|mute)"], "steps": [{"keys": "cmd+shift+m"}]},
    {"id": "deafen", "say": "Deafen or undeafen myself", "phrases": ["(deafen|undeafen) [myself|me]", "toggle deafen"], "steps": [{"keys": "cmd+shift+d"}]},
    {"id": "settings", "say": "Open Discord's user settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Discord → Settings…", "Discord → Preferences…", "Discord → User Settings…"], "keys": "cmd+comma"}]},
    {"id": "switcher", "say": "Open the quick switcher to jump to a server, channel or person", "phrases": ["(open|show) [quick] switcher", "quick switcher", "(switch|jump) to (channel|server)"], "steps": [{"keys": "cmd+k"}]},
    {"id": "search-box", "say": "Go to the search box of the current server or conversation", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"keys": "cmd+f"}]},
    {"id": "search", "say": "Search the current server or conversation for words", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": "cmd+f", "submit": true}]},
    {"id": "switch", "say": "Jump to a server, channel or person by name", "ask": {"input": "Which words from `request` are the server, channel or person to go to, with no extra words?"}, "phrases": ["(go to|switch to|jump to|open) {input} (channel|server|dm|chat)", "(go to|switch to|jump to) (channel|server) {input}", "(message|chat|talk) (with|to) {input}"], "steps": [{"type": "{{input}}", "via": "cmd+k", "submit": true}]}
  ]
}
