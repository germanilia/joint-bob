---
name: calendar
description: Calendar — day, week, month and year views, today, next and previous, go to date, new event or calendar, calendar list, refresh, search
---

{
  "app": "Calendar",
  "ids": ["com.apple.iCal"],
  "names": ["apple calendar", "ical", "calendar app"],
  "everyday": true,
  "calendar": {"today": ["View → Go to Today"], "next": ["View → Next"], "previous": ["View → Previous"], "day": ["View → By Day", "View → Day"], "week": ["View → By Week", "View → Week"], "month": ["View → By Month", "View → Month"]},
  "flows": [
    {"id": "day", "say": "Show one day at a time", "phrases": ["[show|switch to|go to|change to] (day view|daily view|by day|single day|one day)", "(show|view) [it|everything] by day"], "steps": [{"menu": ["View → By Day", "View → Day"], "keys": "cmd+1"}]},
    {"id": "week", "say": "Show the whole week", "phrases": ["[show|switch to|go to|change to] (week view|weekly view|work week [view]|by week|whole week|full week)", "(show|view) [it|everything] by week"], "steps": [{"menu": ["View → By Week", "View → Week"], "keys": "cmd+2"}]},
    {"id": "month", "say": "Show the whole month", "phrases": ["[show|switch to|go to|change to] (month view|monthly view|by month|whole month|full month)", "(show|view) [it|everything] by month"], "steps": [{"menu": ["View → By Month", "View → Month"], "keys": "cmd+3"}]},
    {"id": "year", "say": "Show the whole year", "phrases": ["[show|switch to|go to|change to] (year view|yearly view|by year|whole year|full year)", "(show|view) [it|everything] by year"], "steps": [{"menu": ["View → By Year", "View → Year"], "keys": "cmd+4"}]},
    {"id": "today", "say": "Go to today", "phrases": ["[go to|show|jump to|back to] today", "(what's|what is) on today"], "steps": [{"menu": ["View → Go to Today"], "keys": "cmd+t"}]},
    {"id": "next", "say": "Go to the next day, week, month or year", "phrases": ["next (day|week|month|year|page)", "(go|move|skip|jump) (forward|ahead|to next) [day|week|month|year]", "(show|go to) next (day|week|month|year)"], "steps": [{"menu": ["View → Next"], "keys": "cmd+right"}]},
    {"id": "previous", "say": "Go to the previous day, week, month or year", "phrases": ["(previous|last) (day|week|month|year|page)", "(go|move|skip|jump) back [day|week|month|year]", "(show|go to) (previous|last) (day|week|month|year)"], "steps": [{"menu": ["View → Previous"], "keys": "cmd+left"}]},
    {"id": "go-to-date", "say": "Open the Go to Date box to jump to a date", "phrases": ["go to (date|specific date|day)", "(jump|go) to [specific] date", "pick date"], "steps": [{"menu": ["View → Go to Date…"], "keys": "cmd+shift+t"}]},
    {"id": "add-event", "say": "Start a new event and fill in the details asked for", "ask": {"details": "Which words from `request` describe the event: what, when and where?"}, "phrases": ["(new|add|create|make|schedule|put in|set up) [new] (event|meeting|appointment) (for|on|at|about|called|with|tomorrow|today) {details}"], "steps": [{"menu": ["File → New Event"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-event", "say": "Start a new event", "phrases": ["(new|add|create|make|schedule) [new] (event|meeting|appointment)"], "steps": [{"menu": ["File → New Event"], "keys": "cmd+n"}]},
    {"id": "show-list", "say": "Show the calendar list", "phrases": ["(show|open) (list|sidebar)"], "steps": [{"menu": ["View → Show Calendar List"], "else": "The calendar list is already showing."}]},
    {"id": "hide-list", "say": "Hide the calendar list", "phrases": ["(hide|close) (list|sidebar)"], "steps": [{"menu": ["View → Hide Calendar List"], "else": "The calendar list is already hidden."}]},
    {"id": "refresh", "say": "Refresh all calendars", "phrases": ["(refresh|reload|sync|update) [all] [events|accounts]"], "steps": [{"menu": ["View → Refresh Calendars", "View → Refresh All"], "keys": "cmd+r"}]},
    {"id": "zoom-in", "say": "Zoom in on the hours", "phrases": ["zoom in"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Zoom out from the hours", "phrases": ["zoom out"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "import", "say": "Open the import dialog for calendar files", "phrases": ["import [events|ics file|ics|event file]"], "steps": [{"menu": ["File → Import…"]}]},
    {"id": "print", "say": "Open the print dialog for the calendar", "phrases": ["print [it|this week|this month|schedule]"], "steps": [{"menu": ["File → Print…"], "keys": "cmd+p"}]},
    {"id": "settings", "say": "Open the settings of Calendar", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Calendar → Settings…", "Calendar → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the calendars for events", "ask": {"input": "Which words from `request` are the thing to search the events for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [event|events|meeting|meetings] [about|with|for|called] {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find"], "submit": true}]}
  ]
}
