---
name: duckduckgo
description: DuckDuckGo — web, image, video and news searches
---

{
  "app": "DuckDuckGo",
  "names": ["duck duck go", "ddg"],
  "sites": ["duckduckgo.com"],
  "flows": [
    {"id": "images", "say": "Search DuckDuckGo for images", "ask": {"input": "Which words from `request` are the thing to find images of, complete and with no extra words?"}, "phrases": ["(image|images|picture|pictures|photo|pic) search [for] {input}", "(images|pictures|pics) (of|for) {input}", "(search|look) [for] (images|pictures|pics) (of|for) {input}", "(find|show) [me] (images|pictures|pics) (of|for) {input}"], "steps": [{"page": "https://duckduckgo.com/?q={{input}}&iax=images&ia=images"}]},
    {"id": "news", "say": "Search DuckDuckGo for news", "ask": {"input": "Which words from `request` are the news topic, complete and with no extra words?"}, "phrases": ["news search [for] {input}", "[latest|recent] news (about|on|of|for) {input}", "(search|look) [for] [latest|recent] news (about|on|of|for) {input}", "(find|show) [me] [latest|recent] news (about|on|of|for) {input}"], "steps": [{"page": "https://duckduckgo.com/?q={{input}}&iar=news&ia=news"}]},
    {"id": "videos", "say": "Search DuckDuckGo for videos", "ask": {"input": "Which words from `request` are the thing to find videos of, complete and with no extra words?"}, "phrases": ["video search [for] {input}", "(search|look) [for] videos (of|for) {input}"], "steps": [{"page": "https://duckduckgo.com/?q={{input}}&iax=videos&ia=videos"}]},
    {"id": "search", "say": "Search the web with DuckDuckGo", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://duckduckgo.com/?q={{input}}"}]}
  ]
}
