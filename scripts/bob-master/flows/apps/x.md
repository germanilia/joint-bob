---
name: x
description: X (Twitter) website — home timeline, explore, notifications, messages, bookmarks, search, latest posts, people, post draft, settings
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
    {"id": "search-refine", "say": "Search X for something, then filter or pick in the results page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no sorting or filter words?"}, "phrases": ["(search|look) [for] {input} and (sort|filter|pick|choose|show|open) {more}", "find [me] {input} and (sort|filter|pick|choose|show|open) {more}"], "steps": [{"page": "https://x.com/search?q={{input}}"}, {"work": true}]},
    {"id": "search-latest", "say": "Search X for the latest posts", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (latest|recent|newest) posts (about|on|for) {input}", "find [me] (latest|recent|newest) posts (about|on|for) {input}"], "steps": [{"page": "https://x.com/search?q={{input}}&f=live"}]},
    {"id": "search-people", "say": "Search X for people", "ask": {"input": "Which words from `request` name the person to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (people|person|accounts|users) [named|called|for] {input}", "find [me] (people|person|accounts|users) [named|called|for] {input}"], "steps": [{"page": "https://x.com/search?q={{input}}&f=user"}]},
    {"id": "compose", "say": "Open the box to write a new post (nothing is posted)", "phrases": ["(new|compose|write|draft|start) [new] (post|tweet)", "compose"], "steps": [{"page": "https://x.com/compose/post"}]},
    {"id": "settings", "say": "Open the account settings", "phrases": ["[show|open|go to|view] (settings|account settings)"], "steps": [{"page": "https://x.com/settings/account"}]},
    {"id": "search", "say": "Search for posts, people or topics", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://x.com/search?q={{input}}"}]}
  ]
}
