---
name: goodreads
description: Goodreads website — search books
---

{
  "app": "Goodreads",
  "sites": ["goodreads.com"],
  "flows": [
    {"id": "search", "say": "Search Goodreads for books and authors", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.goodreads.com/search?q={{input}}"}]},
    {"id": "home", "say": "Open the Goodreads home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.goodreads.com/"}]}
  ]
}
