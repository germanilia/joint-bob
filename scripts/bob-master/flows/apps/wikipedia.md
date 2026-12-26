---
name: wikipedia
description: Wikipedia — look up an article by words, open a random article
---

{
  "app": "Wikipedia",
  "sites": ["wikipedia.org"],
  "flows": [
    {"id": "random", "say": "Open a random article", "phrases": ["[show|open|go to|read|give me] random (article|page)", "surprise me"], "steps": [{"page": "https://en.wikipedia.org/wiki/Special:Random"}]},
    {"id": "article", "say": "Open the article about a person, a place or a thing", "ask": {"input": "Which words from `request` are the subject to look up, complete and with no extra words?"}, "phrases": ["(look (up|for)|search [for]|find|read) {input}", "[show|open|find|read|go to|pull up|give me|get me] (article|page|entry) (about|on|for|of) {input}", "(what is|who is|who was|what was) {input}"], "steps": [{"page": "https://en.wikipedia.org/w/index.php?search={{input}}"}]}
  ]
}
