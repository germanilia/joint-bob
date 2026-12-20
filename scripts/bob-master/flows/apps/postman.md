---
name: postman
description: Postman — new tab, new window, create new, import dialog, sidebar, console, search, settings
---

{
  "app": "Postman",
  "ids": ["com.postmanlabs.mac"],
  "flows": [
    {"id": "new-tab", "say": "Open a new request tab", "phrases": ["(new|open|another) [new] [request] tab", "(new|create|make) [new|blank] request"], "steps": [{"menu": ["File → New Tab"], "keys": "cmd+t"}]},
    {"id": "new-window", "say": "Open a new Postman window", "phrases": ["(new|open|another) [new] window", "open another window"], "steps": [{"menu": ["File → New Postman Window", "File → New Window"], "keys": "cmd+shift+n"}]},
    {"id": "new", "say": "Open the dialog to create something new, such as a collection or environment", "phrases": ["(create|make) new", "new (collection|environment|workspace|item)", "(create|make) [new] (collection|environment)"], "steps": [{"menu": ["File → New…", "File → New..."], "keys": "cmd+n"}]},
    {"id": "import", "say": "Open the import dialog", "phrases": ["import [collection|collections|file|files|curl|api|spec|data]", "open import [dialog|window]"], "steps": [{"menu": ["File → Import…", "File → Import..."], "keys": "cmd+o"}]},
    {"id": "sidebar", "say": "Show or hide the sidebar", "phrases": ["(show|hide|toggle|open|close|collapse|expand) (sidebar|side bar)", "(sidebar|side bar) (on|off)"], "steps": [{"menu": ["View → Toggle Sidebar"], "keys": "cmd+backslash"}]},
    {"id": "console", "say": "Show the Postman console", "phrases": ["[show|open|toggle] console", "[show|open] (request log|logs)"], "steps": [{"menu": ["View → Show Postman Console"], "keys": "cmd+opt+c"}]},
    {"id": "search-box", "say": "Open the search box", "phrases": ["search", "(open|show|go to) search [box|bar]"], "steps": [{"keys": "cmd+k"}]},
    {"id": "settings", "say": "Open Postman's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Postman → Settings…", "File → Settings", "Postman → Settings"], "keys": "cmd+comma"}]}
  ]
}
