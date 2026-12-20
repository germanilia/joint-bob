---
name: airbnb
description: Airbnb website — look for stays in a place, trips, wishlists
---

{
  "app": "Airbnb",
  "sites": ["airbnb.com"],
  "flows": [
    {"id": "trips", "say": "Show my trips", "phrases": ["[show|open|go to|view] trips"], "steps": [{"page": "https://www.airbnb.com/trips/v1"}]},
    {"id": "wishlists", "say": "Show my wishlists", "phrases": ["[show|open|go to|view] (wishlists|wishlist|wish lists|wish list|saved places)"], "steps": [{"page": "https://www.airbnb.com/wishlists"}]},
    {"id": "stays", "say": "Look for homes and stays in a place", "ask": {"input": "Which words from `request` are the place to stay in, complete and with no dates or extra words?"}, "phrases": ["(search|look|find) [for] (stays|homes|places to stay|rentals|apartments|accommodation) (in|near|at|around) {input}", "(stays|homes|rentals|apartments) (in|near|at|around) {input}"], "steps": [{"page": "https://www.airbnb.com/s/{{input}}/homes"}]}
  ]
}
