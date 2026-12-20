---
name: printables
description: Printables — search 3D models
---

{
  "app": "Printables",
  "sites": ["printables.com"],
  "flows": [
    {"id": "search", "say": "Search Printables for 3D models", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.printables.com/search/models?q={{input}}"}]}
  ]
}
