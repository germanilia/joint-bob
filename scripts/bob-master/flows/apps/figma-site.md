---
name: figma-site
description: Figma on the web — my files, search the community
---

{
  "app": "Figma",
  "sites": ["figma.com"],
  "flows": [
    {"id": "recent", "say": "Show my files", "phrases": ["[show|open|go to|view] (recent|recents|recent files)"], "steps": [{"page": "https://www.figma.com/files"}]},
    {"id": "community", "say": "Search the Figma community for files and plugins", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look|find) [for] {input} in community", "(search|look|find) [in] community [for] {input}"], "steps": [{"page": "https://www.figma.com/community/search?resource_type=mixed&q={{input}}"}]}
  ]
}
