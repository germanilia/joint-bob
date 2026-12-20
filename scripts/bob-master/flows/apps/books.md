---
name: books
description: Apple Books — new collection, add files to the library, sidebar, bigger or smaller text, bookmark the page, search, settings
---

{
  "app": "Books",
  "ids": ["com.apple.iBooksX"],
  "names": ["apple books", "ibooks", "books app"],
  "everyday": true,
  "flows": [
    {"id": "new-collection", "say": "Start a new collection", "phrases": ["(new|create|make|add|start) [new] collection"], "steps": [{"menu": ["File → New Collection"]}]},
    {"id": "add-to-library", "say": "Open the dialog to add book files to the library", "phrases": ["add (to library|file|files|epub|pdf) [to library]", "import [book|file|files|epub|pdf]"], "steps": [{"menu": ["File → Add to Library…"]}]},
    {"id": "bigger", "say": "Make the book's text bigger", "phrases": ["(bigger|larger) (text|font|letters)", "make (text|font|letters|it) (bigger|larger)", "(increase|raise) (text|font) size", "zoom in"], "steps": [{"menu": ["View → Bigger"]}]},
    {"id": "smaller", "say": "Make the book's text smaller", "phrases": ["smaller (text|font|letters)", "make (text|font|letters|it) smaller", "(decrease|reduce|lower) (text|font) size", "zoom out"], "steps": [{"menu": ["View → Smaller"]}]},
    {"id": "bookmark", "say": "Bookmark the page", "phrases": ["bookmark [it|this|that|page]", "add bookmark [here|to this page|to page]"], "steps": [{"menu": ["Bookmarks → Bookmark Page", "Bookmarks → Add Bookmark"]}]},
    {"id": "show-sidebar", "say": "Show the sidebar", "phrases": ["(show|open) sidebar"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Books."}]},
    {"id": "hide-sidebar", "say": "Hide the sidebar", "phrases": ["(hide|close) sidebar"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Books."}]},
    {"id": "settings", "say": "Open the settings of Books", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Books → Settings…", "Books → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find → Find…", "Edit → Find…", "Edit → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search in the book or the library", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Find…", "Edit → Find…", "Edit → Find"], "submit": true}]}
  ]
}
