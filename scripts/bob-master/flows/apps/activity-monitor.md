---
name: activity-monitor
description: Activity Monitor — CPU, Memory, Energy, Disk and Network tabs, CPU usage and history windows, which processes are listed, update frequency, filter, inspect
---

{
  "app": "Activity Monitor",
  "ids": ["com.apple.ActivityMonitor"],
  "flows": [
    {"id": "tab-cpu", "say": "Show the CPU tab", "phrases": ["(show|open|go to|switch to|see|view) cpu [tab|usage|load]", "cpu [tab]"], "steps": [{"menu": ["View → CPU", "Window → CPU"]}]},
    {"id": "tab-memory", "say": "Show the Memory tab", "phrases": ["(show|open|go to|switch to|see|view) memory [tab|usage]", "(show|see|view) ram [usage]", "memory [tab]"], "steps": [{"menu": ["View → Memory", "Window → Memory"]}]},
    {"id": "tab-energy", "say": "Show the Energy tab", "phrases": ["(show|open|go to|switch to|see|view) energy [tab|usage|impact]", "energy [tab]"], "steps": [{"menu": ["View → Energy", "Window → Energy"]}]},
    {"id": "tab-disk", "say": "Show the Disk tab", "phrases": ["(show|open|go to|switch to|see|view) disk [tab|usage|activity]", "disk [tab]"], "steps": [{"menu": ["View → Disk", "Window → Disk"]}]},
    {"id": "tab-network", "say": "Show the Network tab", "phrases": ["(show|open|go to|switch to|see|view) network [tab|usage|activity]", "network [tab]"], "steps": [{"menu": ["View → Network", "Window → Network"]}]},
    {"id": "cpu-usage-window", "say": "Open the CPU usage window", "phrases": ["(show|open|see|view) cpu usage window", "cpu usage window"], "steps": [{"menu": ["Window → CPU Usage"]}]},
    {"id": "cpu-history-window", "say": "Open the CPU history window", "phrases": ["(show|open|see|view) cpu history [window|graph]", "cpu history [window|graph]"], "steps": [{"menu": ["Window → CPU History"]}]},
    {"id": "main-window", "say": "Bring up the main Activity Monitor window", "phrases": ["(show|open|go to|bring up) main window", "(show|open) process list"], "steps": [{"menu": ["Window → Activity Monitor"]}]},
    {"id": "all-processes", "say": "List all processes", "phrases": ["(show|list|see|view|display) all processes", "all processes"], "steps": [{"menu": ["View → All Processes"]}]},
    {"id": "all-processes-tree", "say": "List all processes as a hierarchy", "phrases": ["(show|list|see|view|display) [all] processes (hierarchically|as tree|in tree)", "processes hierarchically"], "steps": [{"menu": ["View → All Processes, Hierarchically"]}]},
    {"id": "my-processes", "say": "List only my processes", "phrases": ["(show|list|see|view|display) [only] own processes", "(show|list|see|view|display) [only] processes (i|that i) (own|run|started)", "processes"], "steps": [{"menu": ["View → My Processes"]}]},
    {"id": "system-processes", "say": "List the system processes", "phrases": ["(show|list|see|view|display) [only] system processes", "system processes"], "steps": [{"menu": ["View → System Processes"]}]},
    {"id": "active-processes", "say": "List only the active processes", "phrases": ["(show|list|see|view|display) [only] active processes", "active processes"], "steps": [{"menu": ["View → Active Processes"]}]},
    {"id": "inactive-processes", "say": "List only the inactive processes", "phrases": ["(show|list|see|view|display) [only] inactive processes", "inactive processes"], "steps": [{"menu": ["View → Inactive Processes"]}]},
    {"id": "windowed-processes", "say": "List only processes that have windows", "phrases": ["(show|list|see|view|display) [only] windowed processes", "(show|list|see|view|display) [only] processes with windows", "windowed processes"], "steps": [{"menu": ["View → Windowed Processes"]}]},
    {"id": "update-very-often", "say": "Update the numbers very often, every second", "phrases": ["update (very often|every second|once second)", "(refresh|update) [rate|frequency] (very often|fastest|every second)", "(set|change) (update|refresh) (rate|frequency) to (very often|every second)"], "steps": [{"menu": ["View → Update Frequency → Very often (1 sec)"]}]},
    {"id": "update-often", "say": "Update the numbers often, every two seconds", "phrases": ["update often", "update every (two|2) seconds", "(set|change) (update|refresh) (rate|frequency) to often"], "steps": [{"menu": ["View → Update Frequency → Often (2 sec)"]}]},
    {"id": "update-normally", "say": "Update the numbers normally, every five seconds", "phrases": ["update normally", "update every (five|5) seconds", "(set|change) (update|refresh) (rate|frequency) to (normal|normally)"], "steps": [{"menu": ["View → Update Frequency → Normally (5 sec)"]}]},
    {"id": "filter", "say": "Filter the process list", "phrases": ["filter [process] [list|processes]", "(find|search) [for] process"], "steps": [{"menu": ["View → Filter Processes", "Edit → Find → Find"], "keys": "opt+cmd+f"}]},
    {"id": "inspect-process", "say": "Inspect the selected process", "phrases": ["inspect [selected] process", "(show|get) (info|details) [on|for|about] [selected] process"], "steps": [{"menu": ["View → Inspect Process"], "keys": "cmd+i"}]},
    {"id": "dock-cpu-history", "say": "Show the CPU history in the Dock icon", "phrases": ["(show|put) cpu history in dock [icon]", "dock icon cpu history"], "steps": [{"menu": ["View → Dock Icon → Show CPU History"]}]},
    {"id": "dock-cpu-usage", "say": "Show the CPU usage in the Dock icon", "phrases": ["(show|put) cpu usage in dock [icon]", "dock icon cpu usage"], "steps": [{"menu": ["View → Dock Icon → Show CPU Usage"]}]}
  ]
}
