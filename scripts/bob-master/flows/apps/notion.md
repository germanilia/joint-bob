---
name: notion
description: Notion website — open the workspace, search or write a page in the page
---

{
  "app": "Notion",
  "sites": ["notion.so", "notion.com"],
  "flows": [
    {"id": "new-page", "say": "Open Notion and start a new page in the page", "phrases": ["(new|create|start) [new] (page|note|doc)"], "steps": [{"page": "https://www.notion.so/"}, {"work": true}]},
    {"id": "search", "say": "Open Notion and search the workspace in the page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.notion.so/"}, {"work": true}]},
    {"id": "home", "say": "Open the Notion workspace", "phrases": ["[show|open|go to|view] (workspace|home|pages)"], "steps": [{"page": "https://www.notion.so/"}]}
  ]
}
