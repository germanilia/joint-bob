---
name: thingiverse
description: Thingiverse — search 3D models
---

{
  "app": "Thingiverse",
  "sites": ["thingiverse.com"],
  "flows": [
    {"id": "search", "say": "Search Thingiverse for 3D models", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.thingiverse.com/search?q={{input}}&type=things"}]}
  ]
}
