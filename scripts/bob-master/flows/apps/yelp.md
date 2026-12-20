---
name: yelp
description: Yelp website — search businesses and places
---

{
  "app": "Yelp",
  "sites": ["yelp.com"],
  "flows": [
    {"id": "search", "say": "Search Yelp for businesses", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.yelp.com/search?find_desc={{input}}"}]},
    {"id": "home", "say": "Open the Yelp home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.yelp.com/"}]}
  ]
}
