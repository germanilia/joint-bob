---
name: find-field
description: #app #set Find field
---

[
  {
    "kind": "operate",
    "target": "app.placeholder",
    "goal": "Find for {{input}}",
    "value": "{{input}}",
    "route": [
      {
        "kind": "set",
        "role": "AXTextField",
        "label": "Find"
      }
    ]
  }
]
