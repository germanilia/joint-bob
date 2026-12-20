---
name: amazon
description: Amazon website — search products, search then sort or filter, orders, cart, wish lists, deals, account
---

{
  "app": "Amazon",
  "sites": ["amazon.com"],
  "flows": [
    {"id": "search-refine", "say": "Search Amazon for something, then sort, filter or pick in the results page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no sorting or filter words?"}, "phrases": ["(search|look) [for] {input} and (sort|filter|pick|choose|show) {more}", "find [me] {input} and (sort|filter|pick|choose|show) {more}"], "steps": [{"page": "https://www.amazon.com/s?k={{input}}"}, {"work": true}]},
    {"id": "orders", "say": "Show the list of my orders", "phrases": ["[show|open|go to|view] orders", "[show|open|go to|view] (order history|past orders|purchases)"], "steps": [{"page": "https://www.amazon.com/gp/css/order-history"}]},
    {"id": "cart", "say": "Show the shopping cart", "phrases": ["[show|open|go to|view] (cart|basket|shopping cart)"], "steps": [{"page": "https://www.amazon.com/gp/cart/view.html"}]},
    {"id": "wishlists", "say": "Show my wish lists", "phrases": ["[show|open|go to|view] (wish list|wish lists|wishlist|wishlists)"], "steps": [{"page": "https://www.amazon.com/hz/wishlist/ls"}]},
    {"id": "deals", "say": "Show today's deals", "phrases": ["[show|open|go to|view] [todays] (deals|offers|bargains)", "[show|open|go to|view] [today's|todays] deals"], "steps": [{"page": "https://www.amazon.com/gp/goldbox"}]},
    {"id": "account", "say": "Open the account page with its settings", "phrases": ["[show|open|go to|view] (account|account settings|account page)"], "steps": [{"page": "https://www.amazon.com/gp/css/homepage.html"}]},
    {"id": "search", "say": "Search Amazon for products", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.amazon.com/s?k={{input}}"}]}
  ]
}
