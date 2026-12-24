---
name: slack
description: Slack — switch to a channel or person, search, unread, threads, DMs, activity, later, new message, channel browser, sidebar, history, zoom, preferences
---

{
  "app": "Slack",
  "ids": ["com.tinyspeck.slackmacgap"],
  "flows": [
    {"id": "switcher", "say": "Open the channel and person switcher", "phrases": ["(open|show) [quick] (switcher|channel switcher)", "switch (channel|channels)", "(quick|channel) switcher"], "steps": [{"menu": ["Go → Switch to channel"], "keys": "cmd+k"}]},
    {"id": "unread", "say": "Show all unread messages", "phrases": ["[show|open|go to] (all unread|unreads|unread [messages|channels])", "what is unread"], "steps": [{"menu": ["Go → All unread"], "keys": "cmd+shift+a"}]},
    {"id": "threads", "say": "Show my threads", "phrases": ["[show|open|go to] threads", "[show|open|go to] all threads"], "steps": [{"menu": ["Go → Threads"], "keys": "cmd+shift+t"}]},
    {"id": "dms", "say": "Show all direct messages", "phrases": ["[show|open|go to] (all dms|dms|direct messages|all direct messages)"], "steps": [{"menu": ["Go → All DMs"], "keys": "cmd+shift+k"}]},
    {"id": "activity", "say": "Show the Activity view", "phrases": ["[show|open|go to] (activity|mentions|notifications)", "(show|open|go to) mentions and reactions"], "steps": [{"menu": ["Go → Activity"], "keys": "cmd+shift+m"}]},
    {"id": "later", "say": "Show the saved Later items", "phrases": ["[show|open|go to] (later|saved items|saved for later|saved messages)"], "steps": [{"menu": ["Go → Later"]}]},
    {"id": "drafts", "say": "Show drafts and sent messages", "phrases": ["[show|open|go to] drafts"], "steps": [{"menu": ["Go → Drafts & sent", "Go → Drafts"]}]},
    {"id": "channel-browser", "say": "Browse all channels", "phrases": ["(browse|show|open|list) [all] channels", "channel (browser|directory|list)", "find channel"], "steps": [{"menu": ["Go → Channel browser"], "keys": "cmd+shift+l"}]},
    {"id": "files", "say": "Open the file browser", "phrases": ["(browse|show|open) files", "file browser", "[show|open] all files"], "steps": [{"menu": ["Go → File browser"]}]},
    {"id": "people", "say": "Open the list of people and user groups", "phrases": ["(show|open|browse|list) (people|members|user groups|people and user groups)", "people (directory|browser|list)"], "steps": [{"menu": ["Go → People & user groups", "Go → People and user groups"], "keys": "cmd+shift+e"}]},
    {"id": "downloads", "say": "Show the downloads", "phrases": ["[show|open] downloads"], "steps": [{"menu": ["Go → Downloads"], "keys": "cmd+shift+j"}]},
    {"id": "workflow-builder", "say": "Open Workflow Builder", "phrases": ["(open|show|go to) workflow builder", "workflow builder"], "steps": [{"menu": ["Go → Workflow Builder"]}]},
    {"id": "profile", "say": "Open my profile", "phrases": ["(show|open|go to) profile"], "steps": [{"menu": ["Go → Profile"]}]},
    {"id": "new-message", "say": "Start a new message in the composer, without sending", "phrases": ["(new|compose|write|start) [new] message", "(new|compose|write) (dm|direct message)"], "steps": [{"menu": ["File → New message"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "message-to", "say": "Start a new message to a person or channel, without sending", "ask": {"input": "Which words from `request` are the person or channel to write to, with no extra words?"}, "phrases": ["(message|write to|dm|new message to) {input}", "write [message] to {input}"], "steps": [{"menu": ["File → New message"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-channel", "say": "Open the dialog to create a new channel", "phrases": ["(new|create|make|add|start) [new] channel"], "steps": [{"menu": ["File → New channel"]}]},
    {"id": "new-canvas", "say": "Start a new canvas", "phrases": ["(new|create|make|start) [new] canvas"], "steps": [{"menu": ["File → New canvas"], "keys": "cmd+shift+n"}]},
    {"id": "invite", "say": "Open the dialog to invite people to the workspace", "phrases": ["invite (people|someone|colleagues|teammates)", "(open|show) invite [people] [dialog]"], "steps": [{"menu": ["File → Invite people"]}]},
    {"id": "main-window", "say": "Show the main Slack window", "phrases": ["(show|bring up|open) main window"], "steps": [{"menu": ["File → Show Main Window"]}]},
    {"id": "preferences", "say": "Open Slack's preferences", "phrases": ["[open|show|go to] (preferences|settings)"], "steps": [{"menu": ["Slack → Preferences…", "Slack → Settings…"], "keys": "cmd+comma"}]},
    {"id": "back", "say": "Go back in history", "phrases": ["[go] back", "(previous|last) (page|screen|view|channel)"], "steps": [{"menu": ["Go → History → Back"], "keys": "cmd+leftbracket"}]},
    {"id": "onward", "say": "Go forward in history", "phrases": ["[go] forward", "next (page|screen|view)"], "steps": [{"menu": ["Go → History → Forward"], "keys": "cmd+rightbracket"}]},
    {"id": "next-section", "say": "Move to the next section of the window", "phrases": ["next section"], "steps": [{"menu": ["Go → Keyboard Navigation → Next Section"]}]},
    {"id": "previous-section", "say": "Move to the previous section of the window", "phrases": ["(previous|last) section"], "steps": [{"menu": ["Go → Keyboard Navigation → Previous Section"]}]},
    {"id": "zoom-in", "say": "Make everything bigger", "phrases": ["zoom in", "(make|text) bigger", "(increase|raise) (zoom|text size)"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Make everything smaller", "phrases": ["zoom out", "(make|text) smaller", "(decrease|lower|reduce) (zoom|text size)"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "zoom-reset", "say": "Reset the zoom to normal size", "phrases": ["(reset|normal|default|actual) (zoom|size)", "zoom (reset|normal|default)"], "steps": [{"menu": ["View → Actual Size"]}]},
    {"id": "fullscreen", "say": "Enter or leave full screen", "phrases": ["(enter|exit|leave|toggle) full screen", "full screen", "go full screen"], "steps": [{"menu": ["View → Toggle Full Screen"]}]},
    {"id": "reload", "say": "Reload Slack", "phrases": ["reload", "refresh"], "steps": [{"menu": ["View → Reload"]}]},
    {"id": "find", "say": "Open the find bar of the current conversation", "phrases": ["(find|search) (in|on) (this|here) [page|channel|conversation]", "find in page"], "steps": [{"menu": ["Edit → Find…", "Edit → Find"]}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|bar|field]"], "steps": [{"menu": ["Edit → Search"]}]},
    {"id": "search", "say": "Search Slack for messages, files or people", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Search"], "submit": true}]},
    {"id": "switch", "say": "Jump to a channel or a person by name", "ask": {"input": "Which words from `request` are the channel or person to go to, with no extra words?"}, "phrases": ["(go to|switch to|jump to|open) {input} (channel|dm|conversation)", "(go to|switch to|jump to) channel {input}", "(go to|switch to|jump to) {input}", "open channel {input}", "(open|show) (dm|direct message|conversation) (with|from) {input}"], "steps": [{"type": "{{input}}", "via": ["Go → Switch to channel"], "submit": true}]}
  ]
}
