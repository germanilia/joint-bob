---
name: makerworld
description: MakerWorld — search 3D models
---

{
  "app": "MakerWorld",
  "names": ["maker world"],
  "sites": ["makerworld.com"],
  "flows": [
    {"id": "search", "say": "Search MakerWorld for 3D models", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://makerworld.com/en/search/models?keyword={{input}}"}]}
  ]
}
