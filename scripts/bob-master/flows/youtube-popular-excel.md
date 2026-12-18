---
name: youtube-popular-excel
description: #search #spreadsheet YouTube popular Excel
---

[
  {
    "kind": "browser",
    "target": "https://www.youtube.com/results?search_query=%7B%7Binput%7D%7D&sp=CAM%253D"
  },
  {
    "kind": "exportLinks",
    "target": "com.microsoft.Excel",
    "goal": "Search YouTube for {{input}} and export matching links to Excel",
    "includeViews": true,
    "rankByViews": true
  }
]
