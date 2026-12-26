---
name: google-flights
description: Google Flights — look up flights to a place or between two places, the explore page; never books
---

{
  "app": "Google Flights",
  "sites": ["google.com"],
  "search": {
    "terms": ["flight", "flights", "airfare", "airfares"],
    "action": "Find available passenger flights for a trip on a flight search site, applying the requested route, dates, travelers and preferences.",
    "alternatives": ["skyscanner", "kayak", "expedia"],
    "sentence": {
      "page": "https://www.google.com/travel/flights?q={{input}}",
      "example": "nonstop business class flights from Oslo to Rome on March 15 2027 returning March 29 2027 for 2 adults and 1 child"
    }
  },
  "flows": [
    {"id": "home", "say": "Open the flight search page", "phrases": ["[show|open|go to] (home|home page|start page)"], "steps": [{"page": "https://www.google.com/travel/flights"}], "front": false},
    {"id": "round-trip", "say": "Search for round-trip flights with departure and return dates", "ask": {"origin": "Which words name the departure city or airport?", "destination": "Which words name the destination city or airport?", "outbound": "Which words give the full departure date, including the year if spoken?", "inbound": "Which words give the full return date, including the year if spoken?"}, "phrases": ["[find|search|show|look for|look up] [me] [round trip|round-trip] (flights|flight) from {origin} to {destination} (on|leaving|departing) {outbound} [and] (return|returning|back) [on] {inbound}"], "steps": [{"page": "https://www.google.com/travel/flights?q=flights%20from%20{{origin}}%20to%20{{destination}}%20on%20{{outbound}}%20returning%20{{inbound}}"}]},
    {"id": "preferred-round-trip", "say": "Search round-trip flights with the requested fare or stop preferences and both dates", "ask": {"preference": "Which words before flights specify the fare or stops? Include all the requested preferences exactly as spoken, such as cheap nonstop or direct.", "origin": "Which words name the departure city or airport?", "destination": "Which words name the destination city or airport?", "outbound": "Which words give the full departure date, including the year if spoken?", "inbound": "Which words give the full return date, including the year if spoken?"}, "phrases": ["[find|search|show|look for|look up] [me] {preference} [round trip|round-trip] (flights|flight) from {origin} to {destination} (on|leaving|departing) {outbound} [and] (return|returning|back) [on] {inbound}"], "steps": [{"page": "https://www.google.com/travel/flights?q={{preference}}%20flights%20from%20{{origin}}%20to%20{{destination}}%20on%20{{outbound}}%20returning%20{{inbound}}"}]},
    {"id": "from-to", "say": "Look up flights from one place to another", "ask": {"from": "Which words from `request` name the departure place?", "to": "Which words from `request` name the destination?"}, "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) from {from} to {to}"], "steps": [{"page": "https://www.google.com/travel/flights?q=Flights%20from%20{{from}}%20to%20{{to}}"}, {"work": true}]},
    {"id": "to", "say": "Look up flights to a place", "ask": {"input": "Which words from `request` name the destination, complete and with no extra words?"}, "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) to {input}"], "steps": [{"page": "https://www.google.com/travel/flights?q=Flights%20to%20{{input}}"}, {"work": true}]},
    {"id": "explore", "say": "Open the explore page for finding where to fly", "phrases": ["[show|open|go to] [flight] explore", "explore flights", "[show|find] [cheap] flight (deals|ideas)"], "steps": [{"page": "https://www.google.com/travel/explore"}]}
  ]
}
