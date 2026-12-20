---
name: best-buy
description: Best Buy website — search products, cart
---

{
  "app": "Best Buy",
  "names": ["bestbuy"],
  "sites": ["bestbuy.com"],
  "flows": [
    {"id": "cart", "say": "Show the shopping cart", "phrases": ["[show|open|go to|view] (cart|basket|shopping cart)"], "steps": [{"page": "https://www.bestbuy.com/cart"}]},
    {"id": "search", "say": "Search Best Buy for products", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.bestbuy.com/site/searchpage.jsp?st={{input}}"}]}
  ]
}
