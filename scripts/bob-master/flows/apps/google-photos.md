---
name: google-photos
description: Google Photos — search photos, albums, favorites, sharing, archive, bin views
---

{
  "app": "Google Photos",
  "sites": ["photos.google.com"],
  "flows": [
    {"id": "albums", "say": "Show the albums", "phrases": ["[show|open|go to] albums", "[show|open|go to] photo albums"], "steps": [{"page": "https://photos.google.com/albums"}]},
    {"id": "favorites", "say": "Show the favorite photos", "phrases": ["[show|open|go to] (favorites|favourites|favorite photos|favourite photos)"], "steps": [{"page": "https://photos.google.com/favorites"}]},
    {"id": "sharing", "say": "Show the sharing view", "phrases": ["[show|open|go to] (sharing|shared albums|shared photos)"], "steps": [{"page": "https://photos.google.com/sharing"}]},
    {"id": "archive", "say": "Show the archive", "phrases": ["[show|open|go to] archive [photos]", "[show|open|go to] archived photos"], "steps": [{"page": "https://photos.google.com/archive"}]},
    {"id": "bin", "say": "Show the bin view", "phrases": ["[show|open|go to] (trash|bin|recycle bin) [photos]", "[show|open|go to] deleted photos"], "steps": [{"page": "https://photos.google.com/trash"}]},
    {"id": "search", "say": "Search the photos", "ask": {"input": "Which words from `request` describe the photos to find, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "(find|show) [me] (photos|pictures|pics) (of|from|with) {input}", "(photos|pictures|pics) (of|from|with) {input}", "find [me] {input}"], "steps": [{"page": "https://photos.google.com/search/{{input}}"}]}
  ]
}
