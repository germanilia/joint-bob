---
name: booking
description: Booking.com website — look for stays in a place (dates and guests chosen in the page), show trips
---

{
  "app": "Booking",
  "everyday": true,
  "names": ["booking.com"],
  "sites": ["booking.com"],
  "flows": [
    {"id": "trips", "say": "Show my trips and reservations", "phrases": ["[show|open|go to|view] (trips|reservations|bookings)"], "steps": [{"page": "https://secure.booking.com/mytrips.html"}]},
    {"id": "stays", "say": "Look for hotels and stays in a place, then choose dates and guests in the page", "ask": {"input": "Which words from `request` are the place to stay in, complete and with no dates or extra words?"}, "phrases": ["(search|look|find) [for] (hotels|hotel|stays|accommodation|places to stay|apartments) (in|near|at|around) {input}", "(hotels|stays|accommodation|apartments) (in|near|at|around) {input}"], "steps": [{"page": "https://www.booking.com/searchresults.html?ss={{input}}"}, {"work": true}]}
  ]
}
