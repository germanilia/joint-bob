---
name: search-field
description: #app #set Search field
---

[
  {
    "kind": "operate",
    "target": "app.placeholder",
    "goal": "Search for {{input}}",
    "value": "{{input}}",
    "route": [
      {
        "kind": "set",
        "role": "AXTextField",
        "label": "Search"
      }
    ]
  }
]
