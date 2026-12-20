---
name: dropbox
description: Dropbox website — files, recents, starred, search in the page
---

{
  "app": "Dropbox",
  "sites": ["dropbox.com"],
  "flows": [
    {"id": "recents", "say": "Show the recent files", "phrases": ["[show|open|go to|view] (recents|recent files|recent)"], "steps": [{"page": "https://www.dropbox.com/recents"}]},
    {"id": "starred", "say": "Show the starred files", "phrases": ["[show|open|go to|view] starred [files]"], "steps": [{"page": "https://www.dropbox.com/starred"}]},
    {"id": "files", "say": "Show all my files", "phrases": ["[show|open|go to|view] (files|all files|home)"], "steps": [{"page": "https://www.dropbox.com/home"}]},
    {"id": "search", "say": "Open Dropbox and search the files in the page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.dropbox.com/home"}, {"work": true}]}
  ]
}
