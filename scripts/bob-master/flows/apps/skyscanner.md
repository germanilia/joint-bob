---
name: skyscanner
description: Skyscanner website — open the flights search page; the search itself is filled in the page
---

{
  "app": "Skyscanner",
  "names": ["sky scanner"],
  "sites": ["skyscanner.com", "skyscanner.net", "skyscanner.co.il"],
  "flows": [
    {"id": "flights-search", "say": "Open Skyscanner flights and fill in the search in the page", "phrases": ["(open|show|go to) (flights|flight) and {more}"], "steps": [{"page": "https://www.skyscanner.net/"}, {"work": true}]},
    {"id": "flights", "say": "Open the flights search page", "phrases": ["[show|open|go to|view] (flights|flight|home)"], "steps": [{"page": "https://www.skyscanner.net/"}]}
  ]
}
