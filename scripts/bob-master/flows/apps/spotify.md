---
name: spotify
description: Spotify — play, pause, skip, find music, liked songs, shuffle, repeat, playlists, its own volume
---

{
  "app": "Spotify",
  "ids": ["com.spotify.client"],
  "flows": [
    {"id": "play-liked", "say": "Play the Liked Songs", "anywhere": true, "phrases": ["(play|put on|listen to) [me] liked songs", "(play|put on|listen to) [me] (songs|music|tracks) i (like|liked|saved)", "(play|put on) favorite songs"], "steps": [{"link": "spotify:collection:tracks"}, {"work": true}]},
    {"id": "liked", "say": "Show the Liked Songs", "phrases": ["[show|open|go to] [me] liked songs", "[show|open|go to] [me] (songs|music|tracks) i (like|liked|saved)"], "anywhere": true, "steps": [{"link": "spotify:collection:tracks"}]},
    {"id": "favorites", "say": "Show my favorite songs", "phrases": ["[show|open|go to] favorites", "[show|open|go to] favorite songs"], "steps": [{"link": "spotify:collection:tracks"}]},
    {"id": "resume", "say": "Start or resume the music", "phrases": ["(play|unpause) [music|song|track|playback|it]", "(resume|continue|start) (music|song|track|playback|playing)", "keep playing", "carry on playing"], "steps": [{"menu": ["Playback → Play"], "stay": true, "else": "Spotify is already playing."}]},
    {"id": "pause", "say": "Pause the music", "phrases": ["pause [music|song|track|playback|it]", "(stop|hold) (music|song|track|playback|playing)"], "steps": [{"menu": ["Playback → Pause"], "stay": true, "else": "Nothing is playing in Spotify."}]},
    {"id": "next", "say": "Skip to the next song", "phrases": ["(next|skip) [song|track|one]", "(skip|go|jump) to next [song|track|one]", "(play|put on) next [song|track|one]", "skip (it|this|that) [song|track|one]", "i (do not|don't) like (it|this|that) [song|track|one]"], "steps": [{"menu": ["Playback → Next"], "stay": true}]},
    {"id": "previous", "say": "Go back to the previous song", "phrases": ["(previous|last) [song|track|one]", "(go|skip) back [one] (song|track)", "skip back", "(play|put on) (previous|last) [song|track|one] [again]", "(go|skip|jump) [back] to (previous|last) [song|track|one]", "play (it|that) again", "(restart|replay) [it|song|track]"], "steps": [{"menu": ["Playback → Previous"], "stay": true}]},
    {"id": "forward", "say": "Jump forward in the song", "phrases": ["(seek|skip|jump|fast) forward [bit|little]", "go forward (bit|little|few seconds)"], "steps": [{"menu": ["Playback → Seek Forward"], "stay": true}]},
    {"id": "backward", "say": "Jump back in the song", "phrases": ["(seek|jump) (back|backward|backwards) [bit|little]", "rewind [bit|little]", "go back (bit|little|few seconds)"], "steps": [{"menu": ["Playback → Seek Backward"], "stay": true}]},
    {"id": "shuffle", "say": "Turn shuffle on or off", "phrases": ["[turn on|turn off|toggle|switch on|switch off|enable|disable] shuffle [mode]", "shuffle [it|playlist|songs|music|album|on|off]", "(play|mix) [it|songs|them] (in random order|randomly|shuffled)"], "steps": [{"menu": ["Playback → Shuffle"], "stay": true}]},
    {"id": "repeat", "say": "Turn repeat on or off", "phrases": ["[turn on|turn off|toggle|switch on|switch off|enable|disable] repeat [mode]", "repeat [it|song|track|playlist|album|on|off]", "(play|put) [it|song|track] on (repeat|loop)", "loop [it|song|track|playlist]"], "steps": [{"menu": ["Playback → Repeat"], "stay": true}]},
    {"id": "louder", "say": "Turn Spotify's own volume up", "phrases": ["volume up", "louder", "(turn|crank) [it|volume|music|sound] up", "(turn|crank) up [it|volume|music|sound]", "(raise|increase) [volume|sound]", "make it louder"], "front": false, "steps": [{"menu": ["Playback → Volume Up"], "stay": true}]},
    {"id": "quieter", "say": "Turn Spotify's own volume down", "phrases": ["volume down", "(quieter|softer)", "turn [it|volume|music|sound] down", "turn down [it|volume|music|sound]", "(lower|decrease|reduce) [volume|sound]", "make it (quieter|softer)"], "front": false, "steps": [{"menu": ["Playback → Volume Down"], "stay": true}]},
    {"id": "new-playlist", "say": "Start a new playlist", "phrases": ["(new|create|make|start|add) [new|blank] playlist"], "steps": [{"menu": ["File → New Playlist"]}]},
    {"id": "new-folder", "say": "Start a new playlist folder", "phrases": ["(new|create|make|add) [new] playlist folder", "(new|create|make|add) [new] folder [for playlists]"], "steps": [{"menu": ["File → New Playlist Folder"]}]},
    {"id": "private", "say": "Turn a private session on or off", "phrases": ["(start|stop|turn on|turn off|toggle|enable|disable) private (session|mode|listening)"], "steps": [{"menu": ["Spotify → Private Session"]}]},
    {"id": "offline", "say": "Turn offline mode on or off", "phrases": ["(turn on|turn off|toggle|enable|disable) offline [mode]"], "steps": [{"menu": ["Spotify → Offline Mode"]}]},
    {"id": "settings", "say": "Open Spotify's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Spotify → Settings…", "Spotify → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "back", "say": "Go back to the page before", "phrases": ["[go] back", "(previous|last) (page|screen|view)"], "steps": [{"menu": ["View → Go Back"]}]},
    {"id": "onward", "say": "Go forward again", "phrases": ["[go] forward", "next (page|screen|view)"], "steps": [{"menu": ["View → Go Forward"]}]},
    {"id": "filter", "say": "Filter the list that is showing", "phrases": ["filter [list|songs|playlist|tracks]", "(search|find) in (playlist|list|album)"], "steps": [{"menu": ["Edit → Filter"]}]},
    {"id": "search-box", "say": "Go to the search box", "phrases": ["search", "(open|show|go to) search [box|page|field]"], "steps": [{"menu": ["Edit → Search"]}]},
    {"id": "play-something", "say": "Find a song, an artist, an album or a playlist and play it", "front": true, "ask": {"input": "Which words from `request` name the music to play: the song, artist, album, playlist or kind of music, complete and with no extra words?"}, "phrases": ["(play|put on|listen to|hear) [some|me|me some|us|us some] {input}", "i (want|would like|wanna) to (hear|listen to) [some] {input}"], "anywhere": true, "steps": [{"link": "spotify:search:{{input}}"}, {"work": true}]},
    {"id": "search", "say": "Search Spotify for music, an artist or a podcast", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"link": "spotify:search:{{input}}"}]}
  ]
}
