---
name: figma-site
description: Figma on the web — my files, drafts, community, plugins, search the community, search my files
---

{
  "app": "Figma",
  "sites": ["figma.com"],
  "flows": [
    {"id": "recent", "say": "Show my files", "phrases": ["[show|open|go to|view] (recent|recents|recent files)"], "steps": [{"page": "https://www.figma.com/files"}]},
    {"id": "community", "say": "Search the Figma community for files and plugins", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look|find) [for] {input} in community", "(search|look|find) [in] community [for] {input}"], "steps": [{"page": "https://www.figma.com/community/search?resource_type=mixed&q={{input}}"}]},
    {"id": "drafts", "say": "Show my drafts", "phrases": ["[show|open|go to|view] drafts"], "steps": [{"page": "https://www.figma.com/files/drafts"}]},
    {"id": "community-home", "say": "Open the Figma community", "phrases": ["[show|open|go to|view] community"], "steps": [{"page": "https://www.figma.com/community"}]},
    {"id": "plugins", "say": "Show the community plugins", "phrases": ["[show|open|go to|view] plugins"], "steps": [{"page": "https://www.figma.com/community/plugins"}]},
    {"id": "search-files", "say": "Open my Figma files and search them in the page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look|find) [for] {input}"], "steps": [{"page": "https://www.figma.com/files"}, {"work": true}]}
  ]
}
