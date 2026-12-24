---
name: google-maps
description: Google Maps — find a place on the map, directions to a place or between two places
---

{
  "app": "Google Maps",
  "sites": ["google.com"],
  "flows": [
    {"id": "home", "say": "Open the start page of Google Maps", "phrases": ["[show|open|go to] (home|home page|start page)"], "steps": [{"page": "https://www.google.com/maps"}], "front": false},
    {"id": "directions-from-to", "say": "Show directions from one place to another", "ask": {"from": "Which words from `request` name the starting place?", "to": "Which words from `request` name the destination?"}, "phrases": ["(directions|route|navigate|navigation|driving directions|walking directions) from {from} to {to}", "how (do i|to|can i) get from {from} to {to}"], "steps": [{"page": "https://www.google.com/maps/dir/?api=1&origin={{from}}&destination={{to}}"}]},
    {"id": "directions", "say": "Show directions to a place", "ask": {"input": "Which words from `request` name the destination, complete and with no extra words?"}, "phrases": ["(directions|route|navigate|navigation|driving directions|walking directions) to {input}", "how (do i|to|can i) get to {input}", "take me to {input}"], "steps": [{"page": "https://www.google.com/maps/dir/?api=1&destination={{input}}"}]},
    {"id": "find-place", "say": "Find a place or an address on the map", "ask": {"input": "Which words from `request` name the place or address, complete and with no extra words?"}, "phrases": ["(show|find|locate) {input} on map", "(map of|where is|where's) {input}", "show [me] map of {input}"], "steps": [{"page": "https://www.google.com/maps/search/{{input}}"}]},
    {"id": "nearby", "say": "Find places of a kind near a place", "ask": {"input": "Which words from `request` are the kind of place and where, complete and with no extra words?"}, "phrases": ["(find|show|search for) [me] (nearest|closest|nearby) {input}", "(find|show) [me] {input} (near me|nearby|around here)"], "steps": [{"page": "https://www.google.com/maps/search/{{input}}"}]}
  ]
}
