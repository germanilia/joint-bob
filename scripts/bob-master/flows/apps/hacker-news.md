---
name: hacker-news
description: Hacker News — front page, newest, best, ask, show, jobs, comments, search
---

{
  "app": "Hacker News",
  "names": ["hackernews", "hn"],
  "sites": ["news.ycombinator.com", "hn.algolia.com"],
  "flows": [
    {"id": "newest", "say": "Show the newest stories", "phrases": ["[show|open|go to|view] (newest|new stories|latest)"], "steps": [{"page": "https://news.ycombinator.com/newest"}]},
    {"id": "best", "say": "Show the best stories", "phrases": ["[show|open|go to|view] best [stories]"], "steps": [{"page": "https://news.ycombinator.com/best"}]},
    {"id": "ask", "say": "Show the Ask stories", "phrases": ["[show|open|go to|view] ask [stories|questions]"], "steps": [{"page": "https://news.ycombinator.com/ask"}]},
    {"id": "show", "say": "Show the Show stories", "phrases": ["[show|open|go to|view] show [stories|projects]"], "steps": [{"page": "https://news.ycombinator.com/show"}]},
    {"id": "jobs", "say": "Show the jobs", "phrases": ["[show|open|go to|view] jobs"], "steps": [{"page": "https://news.ycombinator.com/jobs"}]},
    {"id": "comments", "say": "Show the newest comments", "phrases": ["[show|open|go to|view] (comments|new comments|latest comments)"], "steps": [{"page": "https://news.ycombinator.com/newcomments"}]},
    {"id": "past", "say": "Show the front page stories of the past", "phrases": ["[show|open|go to|view] (past|past stories|past front pages)"], "steps": [{"page": "https://news.ycombinator.com/front"}]},
    {"id": "front", "say": "Show the front page", "phrases": ["[show|open|go to|view] (front page|top stories|home|stories)"], "steps": [{"page": "https://news.ycombinator.com/"}]},
    {"id": "search", "say": "Search Hacker News stories and comments", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://hn.algolia.com/?q={{input}}"}]}
  ]
}
