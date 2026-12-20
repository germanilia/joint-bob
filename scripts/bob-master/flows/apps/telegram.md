---
name: telegram
description: Telegram — open a chat by name, quick search, global search, settings, full screen, undo
---

{
  "app": "Telegram",
  "ids": ["ru.keepcoder.Telegram"],
  "flows": [
    {"id": "settings", "say": "Open Telegram settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Telegram → Settings…", "Telegram → Settings"], "keys": "cmd+comma"}]},
    {"id": "quick-search", "say": "Open the quick search to jump to a chat", "phrases": ["(open|show) quick (search|switcher)", "quick (search|switcher)", "(switch|jump|go) to chat"], "steps": [{"menu": ["Telegram → Quick Search"], "keys": "cmd+k"}]},
    {"id": "global-search", "say": "Open the search over all messages", "phrases": ["(open|show) global search", "global search", "search all (chats|messages)", "search everywhere"], "steps": [{"menu": ["Edit → Global Search"], "keys": "cmd+shift+f"}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"]}]},
    {"id": "undo", "say": "Undo the last edit", "phrases": ["undo [that|it]"], "steps": [{"menu": ["Edit → Undo"], "keys": "cmd+z"}]},
    {"id": "redo", "say": "Redo the last undone edit", "phrases": ["redo [that|it]"], "steps": [{"menu": ["Edit → Redo"], "keys": "cmd+shift+z"}]},
    {"id": "updates", "say": "Check for Telegram updates", "phrases": ["check for updates", "(update|upgrade) app"], "steps": [{"menu": ["Telegram → Check for Updates"]}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"menu": ["Telegram → Quick Search"], "keys": "cmd+k"}]},
    {"id": "search", "say": "Search all Telegram messages for words", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Global Search"], "submit": true}]},
    {"id": "chat-with", "say": "Open the chat with a person or group so a message can be written, without sending", "ask": {"input": "Which words from `request` are the person or group to open, with no extra words?"}, "phrases": ["(chat|talk) (with|to) {input}", "(open|go to|switch to|jump to) chat (with|for) {input}", "(open|go to|switch to|jump to) {input} chat"], "steps": [{"type": "{{input}}", "via": ["Telegram → Quick Search"], "submit": true}, {"work": true}]}
  ]
}
