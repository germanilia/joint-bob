---
name: youtube-newest-numbers
description: #search #spreadsheet YouTube newest Numbers
---

[
  {
    "kind": "browser",
    "target": "https://www.youtube.com/results?search_query=%7B%7Binput%7D%7D"
  },
  {
    "kind": "exportLinks",
    "target": "com.apple.iWork.Numbers",
    "goal": "Search YouTube for {{input}} and export matching links to Numbers",
    "rankByDate": true
  }
]
