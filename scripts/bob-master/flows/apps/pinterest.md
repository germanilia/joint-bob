---
name: pinterest
description: Pinterest website — home feed, today, ideas, search pins
---

{
  "app": "Pinterest",
  "sites": ["pinterest.com"],
  "flows": [
    {"id": "today", "say": "Show the Today page", "phrases": ["[show|open|go to|view] today"], "steps": [{"page": "https://www.pinterest.com/today/"}]},
    {"id": "ideas", "say": "Show the ideas page", "phrases": ["[show|open|go to|view] ideas"], "steps": [{"page": "https://www.pinterest.com/ideas/"}]},
    {"id": "home", "say": "Show the home feed", "phrases": ["[show|open|go to|view] (home|feed|home feed)"], "steps": [{"page": "https://www.pinterest.com/"}]},
    {"id": "search", "say": "Search Pinterest for pins", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.pinterest.com/search/pins/?q={{input}}"}]}
  ]
}
