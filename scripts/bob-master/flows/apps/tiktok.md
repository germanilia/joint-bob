---
name: tiktok
description: TikTok website — for you, explore, following, live, search
---

{
  "app": "TikTok",
  "names": ["tik tok"],
  "sites": ["tiktok.com"],
  "flows": [
    {"id": "explore", "say": "Show the Explore page", "phrases": ["[show|open|go to|view] explore"], "steps": [{"page": "https://www.tiktok.com/explore"}]},
    {"id": "following", "say": "Show the videos of the accounts I follow", "phrases": ["[show|open|go to|view] following [videos|feed]"], "steps": [{"page": "https://www.tiktok.com/following"}]},
    {"id": "live", "say": "Show the live streams", "phrases": ["[show|open|go to|view] (live|live streams)"], "steps": [{"page": "https://www.tiktok.com/live"}]},
    {"id": "home", "say": "Show the For You feed", "phrases": ["[show|open|go to|view] (for you|home|feed)"], "steps": [{"page": "https://www.tiktok.com/"}]},
    {"id": "search", "say": "Search TikTok for videos and accounts", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.tiktok.com/search?q={{input}}"}]}
  ]
}
