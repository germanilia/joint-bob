---
name: google-calendar
description: Google Calendar — day, week, month, year and schedule views, today, new event draft, tasks, settings
---

{
  "app": "Google Calendar",
  "names": ["gcal"],
  "sites": ["calendar.google.com"],
  "calendar": {"page": "https://calendar.google.com/calendar/u/0/r/{{view}}/{{year}}/{{month}}/{{day}}"},
  "flows": [
    {"id": "today", "say": "Show today in the day view", "phrases": ["[show|open|go to] today", "[show|open|go to] today's (events|agenda|schedule|calendar)", "what's on today", "what do i have today"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/day"}]},
    {"id": "day", "say": "Show the day view", "phrases": ["[show|open|go to|switch to] day [view]", "[show|open|go to|switch to] daily view"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/day"}]},
    {"id": "week", "say": "Show the week view", "phrases": ["[show|open|go to|switch to] [work] week [view]", "[show|open|go to|switch to] weekly view", "[show|open|go to] this week"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/week"}]},
    {"id": "month", "say": "Show the month view", "phrases": ["[show|open|go to|switch to] month [view]", "[show|open|go to|switch to] monthly view", "[show|open|go to] this month"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/month"}]},
    {"id": "year", "say": "Show the year view", "phrases": ["[show|open|go to|switch to] year [view]", "[show|open|go to|switch to] yearly view"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/year"}]},
    {"id": "agenda", "say": "Show the schedule view, a list of upcoming events", "phrases": ["[show|open|go to|switch to] (schedule|agenda) [view]", "[show|open|go to] (upcoming events|events list|list of events)"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/agenda"}]},
    {"id": "new-event-with", "say": "Start a new event and let the model fill in its details", "ask": {"input": "Which words from `request` describe the event, complete and with no extra words?"}, "phrases": ["(new|create|add|make|set up) [new] (event|appointment) {input}"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/eventedit"}, {"work": true}]},
    {"id": "new-event", "say": "Start a new event", "phrases": ["(new|create|add|make|set up) [new] (event|appointment)"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/eventedit"}]},
    {"id": "tasks", "say": "Show the tasks", "phrases": ["[show|open|go to] tasks [list|view]", "[show|open|go to] (to do|todo) [list]"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/tasks"}]},
    {"id": "settings", "say": "Open the calendar settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"page": "https://calendar.google.com/calendar/u/0/r/settings"}]}
  ]
}
