---
name: messages
description: Apple Messages — new message, search conversations, find in a conversation, emoji, text size, full screen, settings
---

{
  "app": "Messages",
  "ids": ["com.apple.MobileSMS"],
  "names": ["imessage", "apple messages"],
  "everyday": true,
  "flows": [
    {"id": "new-message-to", "say": "Start a new message to a person, without sending", "ask": {"input": "Which words from `request` are the person to write to, with no extra words?"}, "phrases": ["(new|start|write|compose) [new] message to {input}", "write to {input}"], "steps": [{"menu": ["File → New Message"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-message", "say": "Start a new message, without sending", "phrases": ["(new|start|write|compose|create) new message", "new message", "(new|start|compose|create) [new] (text|conversation|chat)"], "steps": [{"menu": ["File → New Message"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"menu": ["Edit → Find → Find…", "Edit → Find → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the conversations for words", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Find…", "Edit → Find → Find"], "submit": true}]},
    {"id": "emoji", "say": "Open the emoji and symbols picker", "phrases": ["(open|show) emoji [picker|keyboard]", "emoji [picker|keyboard]", "(open|show) (emojis|symbols)"], "steps": [{"menu": ["Edit → Emoji & Symbols"], "keys": "ctrl+cmd+space"}]},
    {"id": "text-bigger", "say": "Make the text bigger", "phrases": ["zoom in", "(make|text) bigger", "(increase|raise) (zoom|text size)"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "text-smaller", "say": "Make the text smaller", "phrases": ["zoom out", "(make|text) smaller", "(decrease|lower|reduce) (zoom|text size)"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "text-normal", "say": "Reset the text to normal size", "phrases": ["(reset|normal|default|actual) (zoom|size|text size)"], "steps": [{"menu": ["View → Actual Size"]}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"]}]},
    {"id": "settings", "say": "Open Messages settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Messages → Settings…", "Messages → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "undo", "say": "Undo the last edit", "phrases": ["undo [that|it]"], "steps": [{"menu": ["Edit → Undo"], "keys": "cmd+z"}]}
  ]
}
