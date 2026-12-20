---
name: walmart
description: Walmart website — search products
---

{
  "app": "Walmart",
  "sites": ["walmart.com"],
  "flows": [
    {"id": "search", "say": "Search Walmart for products", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.walmart.com/search?q={{input}}"}]}
  ]
}
