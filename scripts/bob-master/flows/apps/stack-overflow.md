---
name: stack-overflow
description: Stack Overflow website — search questions, questions with a tag, tags list, unanswered questions
---

{
  "app": "Stack Overflow",
  "sites": ["stackoverflow.com"],
  "flows": [
    {"id": "tagged", "say": "Show the questions that have a tag", "ask": {"tag": "Which word from `request` is the tag, written as one word with no extra words?"}, "phrases": ["[show|open|go to|view|find] questions (tagged|with tag|about|on) {tag}", "[show|open|go to|view] tag {tag}"], "steps": [{"page": "https://stackoverflow.com/questions/tagged/{{tag}}"}]},
    {"id": "tags", "say": "Show the list of tags", "phrases": ["[show|open|go to|view] tags"], "steps": [{"page": "https://stackoverflow.com/tags"}]},
    {"id": "unanswered", "say": "Show the unanswered questions", "phrases": ["[show|open|go to|view] unanswered [questions]"], "steps": [{"page": "https://stackoverflow.com/unanswered"}]},
    {"id": "newest", "say": "Show the questions list", "phrases": ["[show|open|go to|view] (questions|newest questions|latest questions)"], "steps": [{"page": "https://stackoverflow.com/questions"}]},
    {"id": "search", "say": "Search Stack Overflow for questions", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://stackoverflow.com/search?q={{input}}"}]}
  ]
}
