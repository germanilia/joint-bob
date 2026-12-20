---
name: claude-site
description: Claude on the web — new chat, recent chats, projects, ask a question (typed in, not submitted)
---

{
  "app": "Claude web",
  "names": ["claude.ai", "claude online"],
  "sites": ["claude.ai"],
  "flows": [
    {"id": "new-chat", "say": "Start a new chat", "phrases": ["(new|start|create|open) [new] (chat|conversation)"], "steps": [{"page": "https://claude.ai/new"}]},
    {"id": "recents", "say": "Show the recent chats", "phrases": ["[show|open|go to|view] (recents|recent chats|recent conversations|chat history|past chats|history)"], "steps": [{"page": "https://claude.ai/recents"}]},
    {"id": "projects", "say": "Show the projects", "phrases": ["[show|open|go to|view] projects"], "steps": [{"page": "https://claude.ai/projects"}]},
    {"id": "ask", "say": "Open a new chat and have the question typed in", "ask": {"input": "Which words from `request` are the question to ask, complete?"}, "phrases": ["ask {input}"], "steps": [{"page": "https://claude.ai/new"}, {"work": true}]}
  ]
}
