---
name: claude-desktop
description: Claude desktop app — new chat, ask a question, search chats, sidebar, settings
---

{
  "app": "Claude",
  "ids": ["com.anthropic.claudefordesktop"],
  "names": ["claude desktop", "claude app"],
  "flows": [
    {"id": "ask", "say": "Start a new chat and type a question for Claude, without sending it", "ask": {"input": "Which words from `request` are the question or prompt to type, complete?"}, "phrases": ["ask [it] {input}", "(new chat|start chat|chat) (about|asking) {input}"], "steps": [{"menu": ["File → New Conversation", "File → New Chat"]}, {"work": true}]},
    {"id": "new-chat", "say": "Start a new chat", "phrases": ["(new|start|open|begin|create) [new] (chat|conversation)", "start over"], "steps": [{"menu": ["File → New Conversation", "File → New Chat"]}]},
    {"id": "search", "say": "Open the search for past chats", "phrases": ["search [chats|conversations|history|past chats|old chats]", "(find|look for) [past|old] (chat|chats|conversation|conversations)"], "steps": [{"menu": ["File → Search", "Edit → Search", "View → Search"]}]},
    {"id": "sidebar", "say": "Show or hide the sidebar", "phrases": ["(show|hide|toggle|open|close) (sidebar|side bar)", "(sidebar|side bar) (on|off)"], "steps": [{"menu": ["View → Toggle Sidebar"]}]},
    {"id": "settings", "say": "Open Claude's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Claude → Settings…", "Claude → Settings...", "Claude → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
