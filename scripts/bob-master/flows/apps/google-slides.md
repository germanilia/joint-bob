---
name: google-slides
description: Google Slides — the list of presentations, a new blank presentation, a new presentation to build something
---

{
  "app": "Google Slides",
  "sites": ["docs.google.com"],
  "flows": [
    {"id": "home", "say": "Open the start page of Google Slides", "phrases": ["[show|open|go to] (home|home page|start page)"], "steps": [{"page": "https://docs.google.com/presentation/u/0/"}], "front": false},
    {"id": "new-with", "say": "Start a new presentation and let the model build what was asked", "ask": {"input": "Which words from `request` say what the presentation is about, complete and with no extra words?"}, "phrases": ["(create|make|build|start|write) [new] (presentation|slide deck|deck|slideshow) (about|on|for|with|that|to) {input}"], "steps": [{"page": "https://docs.google.com/presentation/create"}, {"work": true}]},
    {"id": "new", "say": "Start a new blank presentation", "phrases": ["(new|create|make|start|open) [new|blank] (presentation|slide deck|deck|slideshow)", "(new|blank) (presentation|slide deck|deck|slideshow)"], "steps": [{"page": "https://docs.google.com/presentation/create"}]},
    {"id": "list", "say": "Show the list of presentations", "phrases": ["[show|open|go to] (presentations|slide decks|decks|slideshows|recent presentations)"], "steps": [{"page": "https://docs.google.com/presentation/u/0/"}]}
  ]
}
