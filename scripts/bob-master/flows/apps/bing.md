---
name: bing
description: Bing — web, image, news and video searches
---

{
  "app": "Bing",
  "sites": ["bing.com"],
  "flows": [
    {"id": "images", "say": "Search Bing for images", "ask": {"input": "Which words from `request` are the thing to find images of, complete and with no extra words?"}, "phrases": ["(image|images|picture|pictures|photo|pic) search [for] {input}", "(images|pictures|pics) (of|for) {input}", "(search|look) [for] (images|pictures|pics) (of|for) {input}", "(find|show) [me] (images|pictures|pics) (of|for) {input}"], "steps": [{"page": "https://www.bing.com/images/search?q={{input}}"}]},
    {"id": "news", "say": "Search Bing for news", "ask": {"input": "Which words from `request` are the news topic, complete and with no extra words?"}, "phrases": ["news search [for] {input}", "[latest|recent] news (about|on|of|for) {input}", "(search|look) [for] [latest|recent] news (about|on|of|for) {input}", "(find|show) [me] [latest|recent] news (about|on|of|for) {input}"], "steps": [{"page": "https://www.bing.com/news/search?q={{input}}"}]},
    {"id": "videos", "say": "Search Bing for videos", "ask": {"input": "Which words from `request` are the thing to find videos of, complete and with no extra words?"}, "phrases": ["video search [for] {input}", "(search|look) [for] videos (of|for) {input}"], "steps": [{"page": "https://www.bing.com/videos/search?q={{input}}"}]},
    {"id": "search", "say": "Search the web with Bing", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.bing.com/search?q={{input}}"}]}
  ]
}
