---
name: twitch
description: Twitch website — browse, following, search channels and categories
---

{
  "app": "Twitch",
  "sites": ["twitch.tv"],
  "flows": [
    {"id": "following", "say": "Show the channels I follow", "phrases": ["[show|open|go to|view] (following|followed channels)"], "steps": [{"page": "https://www.twitch.tv/directory/following"}]},
    {"id": "browse", "say": "Browse categories and live channels", "phrases": ["[show|open|go to|view] (browse|directory|categories)"], "steps": [{"page": "https://www.twitch.tv/directory"}]},
    {"id": "home", "say": "Show the Twitch home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.twitch.tv/"}]},
    {"id": "search", "say": "Search Twitch for channels and categories", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.twitch.tv/search?term={{input}}"}]}
  ]
}
