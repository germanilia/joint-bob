---
name: spotify-web
description: Spotify web player — search music, liked songs
---

{
  "app": "Spotify web",
  "names": ["spotify web player", "spotify online"],
  "sites": ["open.spotify.com"],
  "flows": [
    {"id": "liked", "say": "Show the liked songs", "phrases": ["[show|open|go to] liked songs", "[show|open|go to] favorite songs"], "steps": [{"page": "https://open.spotify.com/collection/tracks"}]},
    {"id": "search", "say": "Search Spotify for music, an artist or a podcast", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://open.spotify.com/search/{{input}}"}]}
  ]
}
