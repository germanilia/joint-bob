---
name: google-meet
description: Google Meet — start a new meeting, open the Meet home page
---

{
  "app": "Google Meet",
  "sites": ["meet.google.com"],
  "flows": [
    {"id": "new", "say": "Start a new meeting and open its waiting room", "phrases": ["(start|new|create|begin|open) [new|instant] (meeting|call|video call)"], "steps": [{"page": "https://meet.google.com/new"}]},
    {"id": "home", "say": "Open the Meet start page with the upcoming meetings", "phrases": ["[show|open|go to] (meetings|upcoming meetings|start page|home)"], "steps": [{"page": "https://meet.google.com/landing"}]}
  ]
}
