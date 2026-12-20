---
name: npm
description: npm website — search packages, open a package page by its name
---

{
  "app": "npm",
  "sites": ["npmjs.com"],
  "flows": [
    {"id": "package", "say": "Open the page of a package by its exact name", "ask": {"name": "Which word from `request` is the exact package name, with no extra words?"}, "phrases": ["(open|show|go to|view|find) package {name}", "(open|show|go to|view) {name} package [page]"], "steps": [{"page": "https://www.npmjs.com/package/{{name}}"}]},
    {"id": "search", "say": "Search npm for packages", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.npmjs.com/search?q={{input}}"}]}
  ]
}
