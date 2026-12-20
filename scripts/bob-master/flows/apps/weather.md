---
name: weather
description: Weather — show or hide the locations sidebar, open the settings
---

{
  "app": "Weather",
  "ids": ["com.apple.weather"],
  "names": ["weather app", "apple weather"],
  "everyday": true,
  "flows": [
    {"id": "show-sidebar", "say": "Show the locations sidebar", "phrases": ["(show|open) (sidebar|locations|cities|places)"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Weather."}]},
    {"id": "hide-sidebar", "say": "Hide the locations sidebar", "phrases": ["(hide|close) (sidebar|locations|cities|places)"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Weather."}]},
    {"id": "settings", "say": "Open the settings of Weather", "phrases": ["[open|show|go to] (settings|preferences)", "(change|set) (units|temperature units)"], "steps": [{"menu": ["Weather → Settings…", "Weather → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
