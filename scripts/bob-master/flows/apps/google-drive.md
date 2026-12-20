---
name: google-drive
description: Google Drive — my drive, recent, starred, shared with me, computers, storage, trash view, search
---

{
  "app": "Google Drive",
  "names": ["gdrive"],
  "sites": ["drive.google.com"],
  "flows": [
    {"id": "recent", "say": "Show the recent files", "phrases": ["[show|open|go to] recent [files|documents|items]", "[show|open|go to] recently (opened|used|viewed) [files|documents]"], "steps": [{"page": "https://drive.google.com/drive/u/0/recent"}]},
    {"id": "starred", "say": "Show the starred files", "phrases": ["[show|open|go to] starred [files|documents|items]"], "steps": [{"page": "https://drive.google.com/drive/u/0/starred"}]},
    {"id": "shared", "say": "Show the files shared with me", "phrases": ["[show|open|go to] shared [with me] [files|documents|items]", "[show|open|go to] (files|documents|items) shared with me"], "steps": [{"page": "https://drive.google.com/drive/u/0/shared-with-me"}]},
    {"id": "computers", "say": "Show the computers synced to Drive", "phrases": ["[show|open|go to] computers", "[show|open|go to] (synced|backed up) computers"], "steps": [{"page": "https://drive.google.com/drive/u/0/computers"}]},
    {"id": "storage", "say": "Show the storage used", "phrases": ["[show|open|go to] storage [usage|space]", "how much (storage|space) (do i have|is left|am i using)"], "steps": [{"page": "https://drive.google.com/drive/u/0/quota"}]},
    {"id": "trash", "say": "Show the trash view", "phrases": ["[show|open|go to] (trash|bin|recycle bin) [files|view]", "[show|open|go to] deleted files"], "steps": [{"page": "https://drive.google.com/drive/u/0/trash"}]},
    {"id": "spam", "say": "Show the spam files view", "phrases": ["[show|open|go to] spam [files]"], "steps": [{"page": "https://drive.google.com/drive/u/0/spam"}]},
    {"id": "my-drive", "say": "Show My Drive", "phrases": ["[show|open|go to] drive files", "[show|open|go to] all files", "[show|open|go to] drive folders"], "steps": [{"page": "https://drive.google.com/drive/u/0/my-drive"}]},
    {"id": "shared-drives", "say": "Show the shared drives", "phrases": ["[show|open|go to] shared drives", "[show|open|go to] team drives"], "steps": [{"page": "https://drive.google.com/drive/u/0/shared-drives"}]},
    {"id": "search", "say": "Search Drive for files", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://drive.google.com/drive/search?q={{input}}"}]}
  ]
}
