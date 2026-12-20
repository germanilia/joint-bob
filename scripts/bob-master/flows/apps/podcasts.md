---
name: podcasts
description: Apple Podcasts — play, pause, next and previous episode, skip forward or back, its own volume, up next, search, settings
---

{
  "app": "Podcasts",
  "ids": ["com.apple.podcasts"],
  "names": ["apple podcasts", "podcasts app"],
  "flows": [
    {"id": "resume", "say": "Start or resume the episode", "phrases": ["(play|unpause) [episode|podcast|playback|it]", "(resume|continue|start) (episode|podcast|playback|playing|listening)", "keep playing"], "steps": [{"menu": ["Controls → Play"], "stay": true, "else": "Podcasts is already playing."}]},
    {"id": "pause", "say": "Pause the episode", "phrases": ["pause [episode|podcast|playback|it]", "(stop|hold) (episode|podcast|playback|playing)"], "steps": [{"menu": ["Controls → Pause"], "stay": true, "else": "Nothing is playing in Podcasts."}]},
    {"id": "forward", "say": "Skip forward in the episode", "phrases": ["(skip|jump|seek|fast) forward [bit|little|few seconds]", "go forward (bit|little|few seconds)"], "steps": [{"menu": ["Controls → Skip Forward"], "stay": true}]},
    {"id": "backward", "say": "Skip back in the episode", "phrases": ["(skip|jump|seek) (back|backward|backwards) [bit|little|few seconds]", "rewind [bit|little]", "go back (bit|little|few seconds)"], "steps": [{"menu": ["Controls → Skip Back", "Controls → Skip Backward"], "stay": true}]},
    {"id": "next", "say": "Play the next episode", "phrases": ["next [episode|one]", "(skip|go|jump) to next [episode|one]", "skip (this|that) episode"], "steps": [{"menu": ["Controls → Next", "Controls → Next Episode"], "stay": true}]},
    {"id": "previous", "say": "Play the previous episode", "phrases": ["(previous|last) [episode|one]", "(go|skip|jump) to (previous|last) [episode|one]"], "steps": [{"menu": ["Controls → Previous", "Controls → Previous Episode"], "stay": true}]},
    {"id": "louder", "say": "Turn Podcasts' own volume up", "phrases": ["volume up", "louder", "(turn|crank) [it|volume|sound] up", "(turn|crank) up [it|volume|sound]", "(raise|increase) [volume|sound]", "make it louder"], "front": false, "steps": [{"menu": ["Controls → Increase Volume"], "stay": true}]},
    {"id": "quieter", "say": "Turn Podcasts' own volume down", "phrases": ["volume down", "(quieter|softer)", "turn [it|volume|sound] down", "turn down [it|volume|sound]", "(lower|decrease|reduce) [volume|sound]", "make it (quieter|softer)"], "front": false, "steps": [{"menu": ["Controls → Decrease Volume"], "stay": true}]},
    {"id": "up-next", "say": "Show or hide the episodes playing next", "phrases": ["(show|hide|open|close|what's|what is) (up next|playing next|queue)", "(up next|queue)", "what's next"], "steps": [{"menu": ["View → Show Playing Next", "View → Hide Playing Next", "View → Show Up Next", "View → Hide Up Next"]}]},
    {"id": "settings", "say": "Open the settings of Podcasts", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Podcasts → Settings…", "Podcasts → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|page|field]"], "steps": [{"menu": ["Edit → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search for a show or an episode", "ask": {"input": "Which words from `request` name the show, episode or topic to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] [show|episode|podcast] [about|called] {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find"], "submit": true}]}
  ]
}
