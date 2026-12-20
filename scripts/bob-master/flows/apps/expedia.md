---
name: expedia
description: Expedia website — flights, hotels, cars; the search form is filled in the page
---

{
  "app": "Expedia",
  "sites": ["expedia.com"],
  "flows": [
    {"id": "flights-search", "say": "Open Expedia flights and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (flights|flight) {more}"], "steps": [{"page": "https://www.expedia.com/Flights"}, {"work": true}]},
    {"id": "hotels-search", "say": "Open Expedia hotels and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (hotels|hotel|stays) {more}"], "steps": [{"page": "https://www.expedia.com/Hotels"}, {"work": true}]},
    {"id": "cars-search", "say": "Open Expedia car rental and fill in the search in the page", "phrases": ["[find|search|show|look for|look up] [me] [cheap] (cars|car rentals|rental cars|car rental) {more}"], "steps": [{"page": "https://www.expedia.com/Cars"}, {"work": true}]},
    {"id": "flights", "say": "Open the flights page", "phrases": ["[show|open|go to|view] (flights|flight)"], "steps": [{"page": "https://www.expedia.com/Flights"}]},
    {"id": "hotels", "say": "Open the hotels page", "phrases": ["[show|open|go to|view] (hotels|stays)"], "steps": [{"page": "https://www.expedia.com/Hotels"}]},
    {"id": "cars", "say": "Open the car rental page", "phrases": ["[show|open|go to|view] (cars|car rental|car rentals|rental cars)"], "steps": [{"page": "https://www.expedia.com/Cars"}]}
  ]
}
