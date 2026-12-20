---
name: instagram
description: Instagram website — feed, explore, reels, messages, search (typed in the page)
---

{
  "app": "Instagram",
  "names": ["insta"],
  "sites": ["instagram.com"],
  "flows": [
    {"id": "explore", "say": "Show the Explore page", "phrases": ["[show|open|go to|view] explore"], "steps": [{"page": "https://www.instagram.com/explore/"}]},
    {"id": "reels", "say": "Show the reels", "phrases": ["[show|open|go to|view] (reels|reel)"], "steps": [{"page": "https://www.instagram.com/reels/"}]},
    {"id": "messages", "say": "Show the direct messages", "phrases": ["[show|open|go to|view] (messages|direct messages|dms|inbox)"], "steps": [{"page": "https://www.instagram.com/direct/inbox/"}]},
    {"id": "home", "say": "Show the home feed", "phrases": ["[show|open|go to|view] (feed|home feed|home)"], "steps": [{"page": "https://www.instagram.com/"}]},
    {"id": "search", "say": "Search Instagram for people, tags or places in the page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.instagram.com/explore/"}, {"work": true}]}
  ]
}
