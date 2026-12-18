---
name: google-links-excel
description: #search #spreadsheet Google links Excel
---

[
  {
    "kind": "browser",
    "target": "https://www.google.com/search?q=%7B%7Binput%7D%7D"
  },
  {
    "kind": "exportLinks",
    "target": "com.microsoft.Excel",
    "goal": "Search Google for {{input}} and export matching links to Excel"
  }
]
