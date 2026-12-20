---
name: outlook-web
description: Outlook on the web — inbox, calendar, people, new email draft, new calendar event (nothing is sent or saved)
---

{
  "app": "Outlook web",
  "names": ["outlook online", "outlook.com"],
  "sites": ["outlook.office.com", "outlook.live.com"],
  "flows": [
    {"id": "inbox", "say": "Show the inbox", "phrases": ["[show|open|go to|view] (inbox|mail|email|emails)"], "steps": [{"page": "https://outlook.office.com/mail/"}]},
    {"id": "calendar", "say": "Show the calendar", "phrases": ["[show|open|go to|view] (calendar|schedule|agenda)"], "steps": [{"page": "https://outlook.office.com/calendar/"}]},
    {"id": "people", "say": "Show the people and contacts", "phrases": ["[show|open|go to|view] (people|contacts)"], "steps": [{"page": "https://outlook.office.com/people/"}]},
    {"id": "compose", "say": "Open a new email draft and fill it in as asked, without sending it", "phrases": ["(new|compose|write|draft|start) [new] (email|mail|message)", "(new|compose|write|draft|start) [new] (email|mail|message) (to|for|about) {rest}"], "steps": [{"page": "https://outlook.office.com/mail/deeplink/compose"}, {"work": true}]},
    {"id": "new-event", "say": "Open a new calendar event and fill it in as asked", "phrases": ["(new|create|add|make|start|schedule) [new] (event|meeting|appointment)", "(new|create|add|make|start|schedule) [new] (event|meeting|appointment) {rest}"], "steps": [{"page": "https://outlook.office.com/calendar/deeplink/compose"}, {"work": true}]}
  ]
}
