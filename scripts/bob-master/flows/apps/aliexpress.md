---
name: aliexpress
description: AliExpress website — search products, search and then sort or filter, cart, orders, wish list
---

{
  "app": "AliExpress",
  "names": ["ali express"],
  "sites": ["aliexpress.com"],
  "flows": [
    {"id": "search-refine", "say": "Search AliExpress for something, then sort, filter or pick in the results page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no sorting or filter words?"}, "phrases": ["(search|look) [for] {input} and (sort|filter|pick|choose|show) {more}", "find [me] {input} and (sort|filter|pick|choose|show) {more}"], "steps": [{"page": "https://www.aliexpress.com/wholesale?SearchText={{input}}"}, {"work": true}]},
    {"id": "cart", "say": "Show the shopping cart", "phrases": ["[show|open|go to|view] (cart|basket|shopping cart)"], "steps": [{"page": "https://www.aliexpress.com/p/shoppingcart/index.html"}]},
    {"id": "orders", "say": "Show the list of my orders", "phrases": ["[show|open|go to|view] orders", "[show|open|go to|view] (order history|past orders|purchases)"], "steps": [{"page": "https://www.aliexpress.com/p/order/index.html"}]},
    {"id": "wishlist", "say": "Show the wish list", "phrases": ["[show|open|go to|view] (wishlist|wish list|saved items)"], "steps": [{"page": "https://www.aliexpress.com/p/wish-manager/index.html"}]},
    {"id": "home", "say": "Open the AliExpress home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.aliexpress.com/"}]},
    {"id": "search", "say": "Search AliExpress for products", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.aliexpress.com/wholesale?SearchText={{input}}"}]}
  ]
}
