---
name: youtube-popular-numbers
description: #search #spreadsheet YouTube popular Numbers
---

[
  {
    "kind": "browser",
    "target": "https://www.youtube.com/results?search_query=%7B%7Binput%7D%7D&sp=CAM%253D"
  },
  {
    "kind": "exportLinks",
    "target": "com.apple.iWork.Numbers",
    "goal": "Search YouTube for {{input}} and export matching links to Numbers",
    "includeViews": true,
    "rankByViews": true
  }
]
