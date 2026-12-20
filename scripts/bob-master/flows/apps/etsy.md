---
name: etsy
description: Etsy website — search items
---

{
  "app": "Etsy",
  "sites": ["etsy.com"],
  "flows": [
    {"id": "search", "say": "Search Etsy for items", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.etsy.com/search?q={{input}}"}]}
  ]
}
