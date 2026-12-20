---
name: google-news
description: Google News — top stories, search the news
---

{
  "app": "Gnews",
  "names": ["g news", "google news site", "news.google.com"],
  "sites": ["news.google.com"],
  "flows": [
    {"id": "search", "say": "Search Google News for stories", "ask": {"input": "Which words from `request` are the news topic, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://news.google.com/search?q={{input}}"}]},
    {"id": "top", "say": "Show the top stories", "phrases": ["[show|open|go to|view] (news|headlines|top stories|top news)"], "steps": [{"page": "https://news.google.com/"}]}
  ]
}
