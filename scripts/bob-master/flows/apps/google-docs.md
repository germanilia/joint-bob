---
name: google-docs
description: Google Docs — the list of documents, a new blank document, a new document to write about something
---

{
  "app": "Google Docs",
  "names": ["gdocs"],
  "sites": ["docs.google.com"],
  "flows": [
    {"id": "new-with", "say": "Start a new document and let the model write what was asked", "ask": {"input": "Which words from `request` say what the document is about or what to write in it, complete and with no extra words?"}, "phrases": ["(write|draft|create|make|start) [new] (document|doc) (about|on|for|with|that) {input}", "(write|draft) {input} in [new] (document|doc)"], "steps": [{"page": "https://docs.google.com/document/create"}, {"work": true}]},
    {"id": "new", "say": "Start a new blank document", "phrases": ["(new|create|make|start) [new|blank] (document|doc)", "open (new|blank) (document|doc)", "start writing"], "steps": [{"page": "https://docs.google.com/document/create"}]},
    {"id": "list", "say": "Show the list of documents", "phrases": ["[show|open|go to] (documents|docs|document list|recent documents|recent docs)", "[show|open|go to] [all] (document|doc) files"], "steps": [{"page": "https://docs.google.com/document/u/0/"}]}
  ]
}
