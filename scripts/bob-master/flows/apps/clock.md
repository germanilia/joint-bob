---
name: clock
description: Clock — switch between World Clock, Alarms, Stopwatch and Timers
---

{
  "app": "Clock",
  "ids": ["com.apple.clock"],
  "names": ["clock app", "apple clock"],
  "everyday": true,
  "flows": [
    {"id": "world-clock", "say": "Show the World Clock", "phrases": ["[show|open|go to|switch to] (world|world time|world times|time zones)", "(show|what's|what is) time (around world|in other cities)"], "steps": [{"menu": ["View → World Clock"]}]},
    {"id": "alarms", "say": "Show the alarms", "anywhere": true, "phrases": ["[show|open|go to|switch to] (alarm|alarms)", "(show|see|list) (alarm|alarms)"], "steps": [{"menu": ["View → Alarms", "View → Alarm"]}]},
    {"id": "stopwatch", "say": "Show the stopwatch", "anywhere": true, "phrases": ["[show|open|go to|switch to] (stopwatch|stop watch)"], "steps": [{"menu": ["View → Stopwatch"]}]},
    {"id": "timers", "say": "Show the timers", "anywhere": true, "phrases": ["[show|open|go to|switch to] (timer|timers)", "(show|see|list) (timer|timers)"], "steps": [{"menu": ["View → Timers", "View → Timer"]}]}
  ]
}
