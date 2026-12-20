---
name: app-store
description: App Store — search the store, account page, reload, go back, settings; never buys, gets, installs or updates
---

{
  "app": "App Store",
  "ids": ["com.apple.AppStore"],
  "names": ["mac app store", "app store app"],
  "flows": [
    {"id": "account", "say": "Show the account page", "phrases": ["(show|open|go to|view) account [page]", "(show|view) purchases"], "steps": [{"menu": ["Store → Account", "Store → View My Account"]}]},
    {"id": "reload", "say": "Reload the page", "phrases": ["(reload|refresh) [page|store|it]"], "steps": [{"menu": ["Store → Reload Page"], "keys": "cmd+r"}]},
    {"id": "back", "say": "Go back to the page before", "phrases": ["[go] back", "(previous|last) page"], "steps": [{"menu": ["Store → Back"]}]},
    {"id": "settings", "say": "Open the settings of the App Store", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["App Store → Settings…", "App Store → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "fullscreen", "say": "Enter full screen", "phrases": ["(enter|go|switch to|go to) full screen", "full screen [mode]"], "steps": [{"menu": ["Window → Enter Full Screen", "View → Enter Full Screen"], "keys": "cmd+ctrl+f", "else": "The App Store is already in full screen."}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|page|field]"], "steps": [{"menu": ["Store → Search"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the store for an app", "ask": {"input": "Which words from `request` name the app or kind of app to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] [app|apps|game|games] [for|called] {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["Store → Search"], "submit": true}]}
  ]
}
