---
name: youtube-music
description: YouTube Music — search, music library, explore, charts
---

{
  "app": "YouTube Music",
  "sites": ["music.youtube.com"],
  "flows": [
    {"id": "library", "say": "Show the music library", "phrases": ["[show|open|go to] [music] library", "[show|open|go to] saved music"], "steps": [{"page": "https://music.youtube.com/library"}]},
    {"id": "explore", "say": "Open the explore page", "phrases": ["[show|open|go to] explore", "(explore|browse) music"], "steps": [{"page": "https://music.youtube.com/explore"}]},
    {"id": "charts", "say": "Show the music charts", "phrases": ["[show|open|go to] [music] charts", "what's (popular|charting)"], "steps": [{"page": "https://music.youtube.com/charts"}]},
    {"id": "search", "say": "Search for songs, artists and albums", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://music.youtube.com/search?q={{input}}"}]}
  ]
}
