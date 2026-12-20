---
name: quora
description: Quora website — home, search questions and answers
---

{
  "app": "Quora",
  "sites": ["quora.com"],
  "flows": [
    {"id": "home", "say": "Show the home feed", "phrases": ["[show|open|go to|view] (home|feed|home feed)"], "steps": [{"page": "https://www.quora.com/"}]},
    {"id": "search", "say": "Search Quora for questions and answers", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.quora.com/search?q={{input}}"}]}
  ]
}
