---
name: ebay
description: eBay website — search listings, search then sort or filter, watchlist, purchase history, My eBay summary, deals, cart, Seller Hub
---

{
  "app": "eBay",
  "sites": ["ebay.com"],
  "flows": [
    {"id": "search-refine", "say": "Search eBay for something, then sort, filter or pick in the results page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no sorting or filter words?"}, "phrases": ["(search|look) [for] {input} and (sort|filter|pick|choose|show) {more}", "find [me] {input} and (sort|filter|pick|choose|show) {more}"], "steps": [{"page": "https://www.ebay.com/sch/i.html?_nkw={{input}}"}, {"work": true}]},
    {"id": "watchlist", "say": "Show the watchlist", "phrases": ["[show|open|go to|view] (watchlist|watch list|watched items)"], "steps": [{"page": "https://www.ebay.com/mye/myebay/watchlist"}]},
    {"id": "history", "say": "Show the list of items bought before", "phrases": ["[show|open|go to|view] (history|past orders|orders|order history|bought items)"], "steps": [{"page": "https://www.ebay.com/mye/myebay/purchase"}]},
    {"id": "summary", "say": "Show the My eBay summary page", "phrases": ["[show|open|go to|view] (summary|overview|account)"], "steps": [{"page": "https://www.ebay.com/mye/myebay/summary"}]},
    {"id": "deals", "say": "Show the daily deals", "phrases": ["[show|open|go to|view] (deals|daily deals|todays deals)"], "steps": [{"page": "https://www.ebay.com/deals"}]},
    {"id": "cart", "say": "Show the shopping cart", "phrases": ["[show|open|go to|view] (cart|basket|shopping cart)"], "steps": [{"page": "https://cart.payments.ebay.com/"}]},
    {"id": "selling", "say": "Open the Seller Hub overview", "phrases": ["[show|open|go to|view] (selling|seller hub|sales)"], "steps": [{"page": "https://www.ebay.com/sh/ovw"}]},
    {"id": "home", "say": "Open the eBay home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.ebay.com/"}]},
    {"id": "search", "say": "Search eBay for listings", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.ebay.com/sch/i.html?_nkw={{input}}"}]}
  ]
}
