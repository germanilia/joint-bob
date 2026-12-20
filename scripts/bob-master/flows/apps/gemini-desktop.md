---
name: gemini-desktop
description: Gemini desktop app — new or temporary chat, ask a question, search and list chats, sidebar, mini chat, settings
---

{
  "app": "Gemini",
  "ids": ["com.google.GeminiMacOS"],
  "names": ["gemini app", "gemini desktop", "google gemini"],
  "flows": [
    {"id": "ask", "say": "Start a new chat and type a question for Gemini, without sending it", "ask": {"input": "Which words from `request` are the question or prompt to type, complete?"}, "phrases": ["ask [it] {input}", "(new chat|start chat|chat) (about|asking) {input}"], "steps": [{"menu": ["File → New Chat"], "keys": "cmd+shift+o"}, {"work": true}]},
    {"id": "temporary-chat", "say": "Start a new temporary chat", "phrases": ["(new|start|open) [new] (temporary|temp|private|incognito) chat", "(temporary|temp|incognito) (chat|mode)"], "steps": [{"menu": ["File → New Temporary Chat"], "keys": "cmd+shift+n"}]},
    {"id": "new-chat", "say": "Start a new chat", "phrases": ["(new|start|open|begin|create) [new] (chat|conversation)", "start over"], "steps": [{"menu": ["File → New Chat"], "keys": "cmd+shift+o"}]},
    {"id": "search", "say": "Open the search for past chats", "phrases": ["search [chats|conversations|history|past chats|old chats]", "(find|look for) [past|old] (chat|chats|conversation|conversations)"], "steps": [{"menu": ["Chats → Search"], "keys": "cmd+shift+f"}]},
    {"id": "all-chats", "say": "Show all chats", "phrases": ["(show|view|list|see|open) [all] (chats|conversations|chat history)", "chat history"], "steps": [{"menu": ["Chats → View All Chats"]}]},
    {"id": "sidebar", "say": "Show or hide the sidebar", "phrases": ["(show|hide|toggle|open|close) (sidebar|side bar)", "(sidebar|side bar) (on|off)"], "steps": [{"menu": ["View → Toggle Sidebar"], "keys": "ctrl+cmd+s"}]},
    {"id": "mini-chat", "say": "Show or hide the mini chat", "phrases": ["(show|hide|toggle|open|close) mini chat", "mini chat"], "steps": [{"menu": ["View → Toggle Mini Chat"], "keys": "cmd+backslash"}]},
    {"id": "settings", "say": "Open Gemini's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Gemini → Settings…"], "keys": "cmd+comma"}]}
  ]
}
