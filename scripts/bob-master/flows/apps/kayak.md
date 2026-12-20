---
name: kayak
description: Kayak website — flights, hotels, cars; the search form is filled in the page
---

{
  "app": "Kayak",
  "sites": ["kayak.com"],
  "flows": [
    {"id": "flights-search", "say": "Open Kayak flights and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) {more}"], "steps": [{"page": "https://www.kayak.com/flights"}, {"work": true}]},
    {"id": "hotels-search", "say": "Open Kayak hotels and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (hotels|hotel|stays) {more}"], "steps": [{"page": "https://www.kayak.com/hotels"}, {"work": true}]},
    {"id": "cars-search", "say": "Open Kayak car rental and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (cars|car rentals|rental cars|car rental) {more}"], "steps": [{"page": "https://www.kayak.com/cars"}, {"work": true}]},
    {"id": "flights", "say": "Open the flights page", "phrases": ["[show|open|go to|view] (flights|flight)"], "steps": [{"page": "https://www.kayak.com/flights"}]},
    {"id": "hotels", "say": "Open the hotels page", "phrases": ["[show|open|go to|view] (hotels|stays)"], "steps": [{"page": "https://www.kayak.com/hotels"}]},
    {"id": "cars", "say": "Open the car rental page", "phrases": ["[show|open|go to|view] (cars|car rental|car rentals|rental cars)"], "steps": [{"page": "https://www.kayak.com/cars"}]}
  ]
}
