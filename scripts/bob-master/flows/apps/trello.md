---
name: trello
description: Trello website — boards, templates, search or create a card in the page
---

{
  "app": "Trello",
  "sites": ["trello.com"],
  "flows": [
    {"id": "templates", "say": "Show the board templates", "phrases": ["[show|open|go to|view] templates"], "steps": [{"page": "https://trello.com/templates"}]},
    {"id": "new-card", "say": "Open Trello and start a new card in the page", "phrases": ["(new|create|start|add) [new] card"], "steps": [{"page": "https://trello.com/"}, {"work": true}]},
    {"id": "search", "say": "Open Trello and search the boards and cards in the page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://trello.com/"}, {"work": true}]},
    {"id": "boards", "say": "Show my boards", "phrases": ["[show|open|go to|view] (boards|board list|home)"], "steps": [{"page": "https://trello.com/"}]}
  ]
}
