---
name: reminders
description: Reminders — new reminder or list, smart lists (today, scheduled, all, flagged, completed), sidebar, completed items, search, print
---

{
  "app": "Reminders",
  "ids": ["com.apple.reminders"],
  "names": ["apple reminders", "reminders app"],
  "everyday": true,
  "flows": [
    {"id": "add-reminder", "say": "Start a new reminder and fill in what it is for", "ask": {"text": "Which words from `request` say what to be reminded of and when?"}, "phrases": ["(new|add|create|make|set) [new] reminder (to|for|about|that|saying) {text}", "remind me (to|about|that) {text}"], "steps": [{"menu": ["File → New Reminder"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-reminder", "say": "Start a new reminder", "phrases": ["(new|add|create|make|set) [new] (reminder|to do|todo|task)"], "steps": [{"menu": ["File → New Reminder"], "keys": "cmd+n"}]},
    {"id": "new-list", "say": "Start a new list", "phrases": ["(new|add|create|make) [new] list"], "steps": [{"menu": ["File → New List"], "keys": "cmd+shift+n"}]},
    {"id": "new-section", "say": "Start a new section in the list", "phrases": ["(new|add|create|make) [new] section"], "steps": [{"menu": ["File → New Section"], "keys": "cmd+opt+n"}]},
    {"id": "today", "say": "Show the Today list", "phrases": ["[show|open|go to] today [list]", "(what's|what is) (due|on) today", "(show|what's|what is) due today"], "steps": [{"menu": ["View → Show Smart List → Today"]}]},
    {"id": "scheduled", "say": "Show the Scheduled list", "phrases": ["[show|open|go to] scheduled [list|items|tasks]"], "steps": [{"menu": ["View → Show Smart List → Scheduled"]}]},
    {"id": "all", "say": "Show the All list", "phrases": ["(show|open|go to) all [list|items|tasks]", "all list"], "steps": [{"menu": ["View → Show Smart List → All"]}]},
    {"id": "flagged", "say": "Show the Flagged list", "phrases": ["[show|open|go to] flagged [list|items|tasks]"], "steps": [{"menu": ["View → Show Smart List → Flagged"]}]},
    {"id": "completed-list", "say": "Show the Completed list", "phrases": ["[show|open|go to] completed (list|items|tasks)", "(show|open|go to) completed", "what (did i|have i) (complete|completed|finish|finished|done)"], "steps": [{"menu": ["View → Show Smart List → Completed"]}]},
    {"id": "toggle-completed", "say": "Show or hide completed items in this list", "phrases": ["(show|hide|toggle) (done|completed|finished) (items|tasks|ones) in (this|that) list", "(show|hide) (done|finished) (items|tasks|ones)"], "steps": [{"menu": ["View → Show Completed", "View → Hide Completed"], "keys": "cmd+shift+h"}]},
    {"id": "show-sidebar", "say": "Show the sidebar", "phrases": ["(show|open) (sidebar|lists)"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Reminders."}]},
    {"id": "hide-sidebar", "say": "Hide the sidebar", "phrases": ["(hide|close) (sidebar|lists)"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Reminders."}]},
    {"id": "columns", "say": "Show the list as columns", "phrases": ["(show|view|switch to) [it|list] (as columns|in columns|column view|as board|board view)", "column view"], "steps": [{"menu": ["View → as Columns"]}]},
    {"id": "list-view", "say": "Show the list as a plain list", "phrases": ["(show|view|switch to) [it] (as list|list view|in list)", "list view"], "steps": [{"menu": ["View → as List"]}]},
    {"id": "print", "say": "Open the print dialog for the list", "phrases": ["print [it|this|that|list]"], "steps": [{"menu": ["File → Print…"], "keys": "cmd+p"}]},
    {"id": "settings", "say": "Open the settings of Reminders", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Reminders → Settings…", "Reminders → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the reminders for words", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [reminder|task] [about|for|called] {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find"], "submit": true}]}
  ]
}
