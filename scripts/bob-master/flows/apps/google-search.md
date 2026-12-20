---
name: google-search
description: Google — image, news, video and shopping searches
---

{
  "app": "Google",
  "sites": ["google.com"],
  "flows": [
    {"id": "images", "say": "Search Google for images", "ask": {"input": "Which words from `request` are the thing to find images of, complete and with no extra words?"}, "phrases": ["(image|images|picture|pictures|photo|pic) search [for] {input}", "(images|pictures|pics) (of|for) {input}", "(search|look) [for] (images|pictures|pics) (of|for) {input}", "(find|show) [me] (images|pictures|pics) (of|for) {input}"], "steps": [{"page": "https://www.google.com/search?tbm=isch&q={{input}}"}]},
    {"id": "news", "say": "Search Google for news", "ask": {"input": "Which words from `request` are the news topic, complete and with no extra words?"}, "phrases": ["news search [for] {input}", "[latest|recent] news (about|on|of|for) {input}", "(search|look) [for] [latest|recent] news (about|on|of|for) {input}", "(find|show) [me] [latest|recent] news (about|on|of|for) {input}"], "steps": [{"page": "https://www.google.com/search?tbm=nws&q={{input}}"}]},
    {"id": "videos", "say": "Search Google for videos", "ask": {"input": "Which words from `request` are the thing to find videos of, complete and with no extra words?"}, "phrases": ["video search [for] {input}", "(search|look) [for] videos (of|for) {input}"], "steps": [{"page": "https://www.google.com/search?tbm=vid&q={{input}}"}]},
    {"id": "shopping", "say": "Search Google Shopping for a product", "ask": {"input": "Which words from `request` name the product, complete and with no extra words?"}, "phrases": ["shopping search [for] {input}", "(shop|shopping) for {input}", "(compare|find|check) prices (of|for) {input}", "(search|look) [for] {input} (in|on) shopping"], "steps": [{"page": "https://www.google.com/search?tbm=shop&q={{input}}"}]}
  ]
}
