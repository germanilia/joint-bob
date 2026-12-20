---
name: tv
description: Apple TV app — play, pause, next and previous, its own volume, mark watched or unwatched, search, settings
---

{
  "app": "Apple TV",
  "ids": ["com.apple.TV"],
  "names": ["tv app", "apple tv app"],
  "flows": [
    {"id": "resume", "say": "Start or resume playback", "phrases": ["(play|unpause) [it|show|movie|episode|video|playback]", "(resume|continue) (watching|playback|show|movie|episode|video)", "keep (playing|watching)"], "steps": [{"menu": ["Controls → Play"], "stay": true, "else": "The TV app is already playing."}]},
    {"id": "pause", "say": "Pause playback", "phrases": ["pause [it|show|movie|episode|video|playback]", "(stop|hold) (playback|show|movie|episode|video)"], "steps": [{"menu": ["Controls → Pause"], "stay": true, "else": "Nothing is playing in the TV app."}]},
    {"id": "next", "say": "Go to the next episode or chapter", "phrases": ["next [episode|chapter|one]", "(skip|go|jump) to next [episode|chapter|one]"], "steps": [{"menu": ["Controls → Next"], "stay": true}]},
    {"id": "previous", "say": "Go to the previous episode or chapter", "phrases": ["(previous|last) [episode|chapter|one]", "(go|skip|jump) [back] to (previous|last) [episode|chapter|one]"], "steps": [{"menu": ["Controls → Previous"], "stay": true}]},
    {"id": "louder", "say": "Turn the TV app's own volume up", "phrases": ["volume up", "louder", "(turn|crank) [it|volume|sound] up", "(turn|crank) up [it|volume|sound]", "(raise|increase) [volume|sound]", "make it louder"], "front": false, "steps": [{"menu": ["Controls → Increase Volume"], "stay": true}]},
    {"id": "quieter", "say": "Turn the TV app's own volume down", "phrases": ["volume down", "(quieter|softer)", "turn [it|volume|sound] down", "turn down [it|volume|sound]", "(lower|decrease|reduce) [volume|sound]", "make it (quieter|softer)"], "front": false, "steps": [{"menu": ["Controls → Decrease Volume"], "stay": true}]},
    {"id": "watched", "say": "Mark the selected item as watched", "phrases": ["mark [it|this|that|episode|movie|show] [as] (watched|seen|played)"], "steps": [{"menu": ["Actions → Mark as Watched"]}]},
    {"id": "unwatched", "say": "Mark the selected item as unwatched", "phrases": ["mark [it|this|that|episode|movie|show] [as] (unwatched|not watched|unseen|unplayed)"], "steps": [{"menu": ["Actions → Mark as Unwatched"]}]},
    {"id": "settings", "say": "Open the settings of the TV app", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["TV → Settings…", "TV → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search", "say": "Search for a show or a movie", "ask": {"input": "Which words from `request` name the show, movie or person to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] [show|movie|series] {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": "cmd+f", "submit": true}]}
  ]
}
