---
name: shortcuts-app
description: Shortcuts — new shortcut or folder, sidebar, search the shortcuts, settings; never runs a shortcut
---

{
  "app": "Shortcuts",
  "ids": ["com.apple.shortcuts"],
  "names": ["shortcuts app", "apple shortcuts"],
  "everyday": true,
  "flows": [
    {"id": "new-folder", "say": "Start a new folder for shortcuts", "phrases": ["(new|create|make|add) [new] folder"], "steps": [{"menu": ["File → New Folder"]}]},
    {"id": "new-shortcut", "say": "Start a new shortcut", "phrases": ["(new|create|make|add|build|start) [new|blank] (shortcut|automation workflow|workflow)"], "steps": [{"menu": ["File → New Shortcut"], "keys": "cmd+n"}]},
    {"id": "show-sidebar", "say": "Show the sidebar", "phrases": ["(show|open) sidebar"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Shortcuts."}]},
    {"id": "hide-sidebar", "say": "Hide the sidebar", "phrases": ["(hide|close) sidebar"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Shortcuts."}]},
    {"id": "settings", "say": "Open the settings of Shortcuts", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Shortcuts → Settings…", "Shortcuts → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find → Find…", "Edit → Find…", "Edit → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the shortcuts by name", "ask": {"input": "Which words from `request` are the shortcut name or words to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [shortcut] [called|named] {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Find…", "Edit → Find…", "Edit → Find"], "submit": true}]}
  ]
}
