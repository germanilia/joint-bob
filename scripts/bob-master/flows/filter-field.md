---
name: filter-field
description: #app #set Filter field
---

[
  {
    "kind": "operate",
    "target": "app.placeholder",
    "goal": "Filter for {{input}}",
    "value": "{{input}}",
    "route": [
      {
        "kind": "set",
        "role": "AXTextField",
        "label": "Filter"
      }
    ]
  }
]
