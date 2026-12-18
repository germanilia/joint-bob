---
name: youtube-views-excel
description: #search #spreadsheet YouTube views Excel
---

[
  {
    "kind": "browser",
    "target": "https://www.youtube.com/results?search_query=%7B%7Binput%7D%7D"
  },
  {
    "kind": "exportLinks",
    "target": "com.microsoft.Excel",
    "goal": "Search YouTube for {{input}} and export matching links to Excel",
    "includeViews": true
  }
]
