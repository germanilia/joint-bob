---
name: onshape
description: Onshape — show the list of documents
---

{
  "app": "Onshape",
  "sites": ["onshape.com"],
  "flows": [
    {"id": "documents", "say": "Show the list of documents", "phrases": ["[show|open|go to|view] (documents|designs|projects|models)"], "steps": [{"page": "https://cad.onshape.com/documents"}]}
  ]
}
