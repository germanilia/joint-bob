---
name: medium
description: Medium website — home, search stories, reading list, a page to write a new story
---

{
  "app": "Medium",
  "everyday": true,
  "sites": ["medium.com"],
  "flows": [
    {"id": "library", "say": "Show my reading list", "phrases": ["[show|open|go to|view] (reading list|library|saved stories|saved)"], "steps": [{"page": "https://medium.com/me/lists"}]},
    {"id": "new-story", "say": "Open the editor for a new story (nothing is published)", "phrases": ["(new|write|start) [new] (story|article|blog post)"], "steps": [{"page": "https://medium.com/new-story"}]},
    {"id": "home", "say": "Show the home page", "phrases": ["[show|open|go to|view] (home|feed|home feed)"], "steps": [{"page": "https://medium.com/"}]},
    {"id": "search", "say": "Search Medium for stories", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://medium.com/search?q={{input}}"}]}
  ]
}
