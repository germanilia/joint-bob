---
name: indeed
description: Indeed website — search jobs
---

{
  "app": "Indeed",
  "everyday": true,
  "sites": ["indeed.com"],
  "flows": [
    {"id": "search", "say": "Search Indeed for jobs", "ask": {"input": "Which words from `request` are the kind of job to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] [jobs] {input}", "find [me] [jobs] {input}", "look up {input}"], "steps": [{"page": "https://www.indeed.com/jobs?q={{input}}"}]},
    {"id": "home", "say": "Open the Indeed home page", "phrases": ["[show|open|go to|view] (home|front page)"], "steps": [{"page": "https://www.indeed.com/"}]}
  ]
}
