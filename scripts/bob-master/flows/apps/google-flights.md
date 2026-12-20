---
name: google-flights
description: Google Flights — look up flights to a place or between two places, the explore page; never books
---

{
  "app": "Google Flights",
  "sites": ["google.com"],
  "flows": [
    {"id": "from-to", "say": "Look up flights from one place to another", "ask": {"from": "Which words from `request` name the departure place?", "to": "Which words from `request` name the destination?"}, "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) from {from} to {to}"], "steps": [{"page": "https://www.google.com/travel/flights?q=Flights%20from%20{{from}}%20to%20{{to}}"}, {"work": true}]},
    {"id": "to", "say": "Look up flights to a place", "ask": {"input": "Which words from `request` name the destination, complete and with no extra words?"}, "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) to {input}"], "steps": [{"page": "https://www.google.com/travel/flights?q=Flights%20to%20{{input}}"}, {"work": true}]},
    {"id": "explore", "say": "Open the explore page for finding where to fly", "phrases": ["[show|open|go to] [flight] explore", "explore flights", "[show|find] [cheap] flight (deals|ideas)"], "steps": [{"page": "https://www.google.com/travel/explore"}]}
  ]
}
