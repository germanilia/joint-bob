---
name: reddit
description: Reddit website — search, open a subreddit by name, popular, all
---

{
  "app": "Reddit",
  "sites": ["reddit.com"],
  "flows": [
    {"id": "popular", "say": "Show the popular posts", "phrases": ["[show|open|go to|view] popular"], "steps": [{"page": "https://www.reddit.com/r/popular/"}]},
    {"id": "all", "say": "Show the posts from all subreddits", "phrases": ["[show|open|go to|view] all"], "steps": [{"page": "https://www.reddit.com/r/all/"}]},
    {"id": "subreddit", "say": "Open a subreddit by its name", "ask": {"name": "Which words from `request` are the name of the subreddit, with no extra words?"}, "phrases": ["(open|show|go to|view) (subreddit|sub) {name}", "(open|show|go to|view) {name} (subreddit|sub)"], "steps": [{"page": "https://www.reddit.com/r/{{name}}/"}]},
    {"id": "search", "say": "Search Reddit for posts", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.reddit.com/search/?q={{input}}"}]}
  ]
}
