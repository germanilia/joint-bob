---
name: netflix
description: Netflix website — search titles, my list, account
---

{
  "app": "Netflix",
  "sites": ["netflix.com"],
  "flows": [
    {"id": "my-list", "say": "Show my list of saved titles", "phrases": ["[show|open|go to|view] (list|watch list|watchlist|saved titles)"], "steps": [{"page": "https://www.netflix.com/browse/my-list"}]},
    {"id": "account", "say": "Open the account page", "phrases": ["[show|open|go to|view] account [page|settings]"], "steps": [{"page": "https://www.netflix.com/YourAccount"}]},
    {"id": "search", "say": "Search Netflix for a title, actor or genre", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.netflix.com/search?q={{input}}"}]}
  ]
}
