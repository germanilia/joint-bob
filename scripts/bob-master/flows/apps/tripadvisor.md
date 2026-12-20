---
name: tripadvisor
description: Tripadvisor website — search places, hotels, restaurants, things to do
---

{
  "app": "Tripadvisor",
  "names": ["trip advisor"],
  "sites": ["tripadvisor.com"],
  "flows": [
    {"id": "hotels", "say": "Show the hotels page", "phrases": ["[show|open|go to|view] hotels"], "steps": [{"page": "https://www.tripadvisor.com/Hotels"}]},
    {"id": "restaurants", "say": "Show the restaurants page", "phrases": ["[show|open|go to|view] restaurants"], "steps": [{"page": "https://www.tripadvisor.com/Restaurants"}]},
    {"id": "attractions", "say": "Show the things to do page", "phrases": ["[show|open|go to|view] (things to do|attractions|activities)"], "steps": [{"page": "https://www.tripadvisor.com/Attractions"}]},
    {"id": "search", "say": "Search Tripadvisor for places, hotels and restaurants", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.tripadvisor.com/Search?q={{input}}"}]}
  ]
}
