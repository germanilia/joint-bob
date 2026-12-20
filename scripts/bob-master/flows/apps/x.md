---
name: x
description: X (Twitter) website — home timeline, explore, notifications, messages, bookmarks, search
---

{
  "app": "X",
  "everyday": true,
  "names": ["twitter"],
  "sites": ["x.com", "twitter.com"],
  "flows": [
    {"id": "home", "say": "Show the home timeline", "phrases": ["[show|open|go to|view] (timeline|home timeline|feed|home feed)"], "steps": [{"page": "https://x.com/home"}]},
    {"id": "explore", "say": "Show the Explore page with trends", "phrases": ["[show|open|go to|view] (explore|trends|trending)"], "steps": [{"page": "https://x.com/explore"}]},
    {"id": "notifications", "say": "Show the notifications", "phrases": ["[show|open|go to|view] notifications"], "steps": [{"page": "https://x.com/notifications"}]},
    {"id": "messages", "say": "Show the direct messages", "phrases": ["[show|open|go to|view] (messages|direct messages|dms|inbox)"], "steps": [{"page": "https://x.com/messages"}]},
    {"id": "bookmarks", "say": "Show the bookmarks", "phrases": ["[show|open|go to|view] bookmarks"], "steps": [{"page": "https://x.com/i/bookmarks"}]},
    {"id": "search", "say": "Search for posts, people or topics", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://x.com/search?q={{input}}"}]}
  ]
}
