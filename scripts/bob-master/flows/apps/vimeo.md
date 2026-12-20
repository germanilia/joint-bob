---
name: vimeo
description: Vimeo website — search videos
---

{
  "app": "Vimeo",
  "sites": ["vimeo.com"],
  "flows": [
    {"id": "search", "say": "Search Vimeo for videos", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://vimeo.com/search?q={{input}}"}]},
    {"id": "home", "say": "Open the Vimeo home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://vimeo.com/"}]}
  ]
}
