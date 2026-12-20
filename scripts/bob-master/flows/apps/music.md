---
name: music
description: Apple Music — play, pause, skip, shuffle, repeat, its own volume, current song, mini player, up next, lyrics, search, playlists, equalizer
---

{
  "app": "Music",
  "ids": ["com.apple.Music"],
  "names": ["apple music", "itunes"],
  "everyday": true,
  "flows": [
    {"id": "resume", "say": "Start or resume playback", "phrases": ["(play|unpause) [song|track|playback|it]", "(resume|continue|start) (song|track|playback|playing)", "keep playing", "carry on playing"], "steps": [{"menu": ["Controls → Play"], "stay": true, "else": "Music is already playing."}]},
    {"id": "pause", "say": "Pause playback", "phrases": ["pause [song|track|playback|it]", "(stop|hold) (song|track|playback|playing)"], "steps": [{"menu": ["Controls → Pause"], "stay": true, "else": "Nothing is playing in Music."}]},
    {"id": "next", "say": "Skip to the next song", "phrases": ["(next|skip) [song|track|one]", "(skip|go|jump) to next [song|track|one]", "(play|put on) next [song|track|one]", "skip (it|this|that) [song|track|one]", "i (do not|don't) like (it|this|that) [song|track|one]"], "steps": [{"menu": ["Controls → Next Track", "Controls → Next"], "stay": true}]},
    {"id": "previous", "say": "Go back to the previous song", "phrases": ["(previous|last) [song|track|one]", "(go|skip) back [one] (song|track)", "skip back", "(play|put on) (previous|last) [song|track|one] [again]", "(go|skip|jump) [back] to (previous|last) [song|track|one]", "play (it|that) again", "(restart|replay) [it|song|track]"], "steps": [{"menu": ["Controls → Previous Track", "Controls → Previous"], "stay": true}]},
    {"id": "shuffle-off", "say": "Turn shuffle off", "phrases": ["(turn off|switch off|disable|stop) shuffle [mode]", "shuffle off", "(no|stop) shuffling", "(songs|tracks) in order"], "steps": [{"menu": ["Controls → Shuffle → Off"], "stay": true}]},
    {"id": "shuffle-albums", "say": "Shuffle by album", "phrases": ["shuffle (by albums|by album|albums)"], "steps": [{"menu": ["Controls → Shuffle → Albums"], "stay": true}]},
    {"id": "shuffle", "say": "Turn shuffle on", "phrases": ["[turn on|switch on|enable|toggle] shuffle [mode]", "shuffle [it|playlist|songs|album|on]", "(play|mix) [it|songs|them] (in random order|randomly|shuffled)"], "steps": [{"menu": ["Controls → Shuffle → On"], "stay": true}]},
    {"id": "repeat-off", "say": "Turn repeat off", "phrases": ["(turn off|switch off|disable|stop) (repeat|repeating|loop|looping) [mode]", "(repeat|loop) off", "(no|stop) repeating"], "steps": [{"menu": ["Controls → Repeat → Off"], "stay": true}]},
    {"id": "repeat-one", "say": "Repeat the current song", "phrases": ["repeat (this|that|current|one) [song|track]", "repeat (song|track|one)", "(play|put) (this|that|song|track) on (repeat|loop)", "loop (this|that|song|track) [song|track]"], "steps": [{"menu": ["Controls → Repeat → One"], "stay": true}]},
    {"id": "repeat", "say": "Repeat the whole playlist or album", "phrases": ["[turn on|switch on|enable|toggle] repeat [mode]", "repeat [all|it|playlist|album|everything|on]", "loop [it|playlist|album|all|everything]"], "steps": [{"menu": ["Controls → Repeat → All"], "stay": true}]},
    {"id": "louder", "say": "Turn Music's own volume up", "phrases": ["volume up", "louder", "(turn|crank) [it|volume|sound] up", "(turn|crank) up [it|volume|sound]", "(raise|increase) [volume|sound]", "make it louder"], "front": false, "steps": [{"menu": ["Controls → Increase Volume"], "stay": true}]},
    {"id": "quieter", "say": "Turn Music's own volume down", "phrases": ["volume down", "(quieter|softer)", "turn [it|volume|sound] down", "turn down [it|volume|sound]", "(lower|decrease|reduce) [volume|sound]", "make it (quieter|softer)"], "front": false, "steps": [{"menu": ["Controls → Decrease Volume"], "stay": true}]},
    {"id": "current-song", "say": "Go to the song that is playing", "phrases": ["(go to|show|jump to) (current|playing) (song|track)", "(show|go to) (what's|what is) playing", "(show|go to) now playing"], "steps": [{"menu": ["Controls → Go to Current Song"], "keys": "cmd+l"}]},
    {"id": "favorite", "say": "Mark the song as a favorite", "phrases": ["(favorite|love|heart) [it|this|that|song|track]", "(add|mark) [it|this|that|song|track] (as favorite|to favorites)", "i (love|like) (it|this|that) [song|track]"], "steps": [{"menu": ["Song → Favorite", "Song → Love"]}]},
    {"id": "mini-player", "say": "Switch to the mini player", "phrases": ["[switch to|open|show|go to] (mini player|miniplayer|small player)"], "steps": [{"menu": ["Window → MiniPlayer", "Window → Switch to MiniPlayer"], "keys": "cmd+opt+m"}]},
    {"id": "full-player", "say": "Open the full screen player", "phrases": ["[open|show|switch to|go to] (full screen|fullscreen|big) player", "full screen"], "steps": [{"menu": ["Window → Full Screen Player"], "keys": "cmd+shift+f"}]},
    {"id": "up-next", "say": "Show or hide what is playing next", "phrases": ["(show|hide|open|close|what's|what is) (up next|playing next|queue)", "(up next|queue)", "what's next", "what (plays|is playing|comes) next"], "steps": [{"menu": ["View → Show Playing Next", "View → Hide Playing Next", "View → Show Up Next", "View → Hide Up Next"], "keys": "cmd+opt+u"}]},
    {"id": "lyrics", "say": "Show or hide the lyrics", "phrases": ["(show|hide|open|close|display) [song] lyrics", "lyrics", "(what are|what're) [song] lyrics"], "steps": [{"menu": ["View → Show Lyrics", "View → Hide Lyrics"], "keys": "cmd+ctrl+u"}]},
    {"id": "new-smart-playlist", "say": "Start a new smart playlist", "phrases": ["(new|create|make|start|add) [new] smart playlist"], "steps": [{"menu": ["File → New → Smart Playlist…"], "keys": "cmd+opt+n"}]},
    {"id": "new-playlist-folder", "say": "Start a new playlist folder", "phrases": ["(new|create|make|add) [new] playlist folder"], "steps": [{"menu": ["File → New → Playlist Folder"]}]},
    {"id": "new-playlist", "say": "Start a new playlist", "phrases": ["(new|create|make|start|add) [new|blank] playlist"], "steps": [{"menu": ["File → New → Playlist"], "keys": "cmd+n"}]},
    {"id": "import", "say": "Open the import dialog to add files to the library", "phrases": ["import [songs|files|tracks|audio]", "(add|bring in) (songs|files|tracks) [to library|from computer|from mac]"], "steps": [{"menu": ["File → Import…"], "keys": "cmd+o"}]},
    {"id": "equalizer", "say": "Open the equalizer", "phrases": ["[open|show] (equalizer|eq|equaliser)"], "steps": [{"menu": ["Window → Equalizer"], "keys": "cmd+opt+e"}]},
    {"id": "visualizer", "say": "Turn the visualizer on or off", "phrases": ["[show|hide|open|close|turn on|turn off|toggle] (visualizer|visualiser|visuals)"], "steps": [{"menu": ["Window → Visualizer"], "keys": "cmd+t"}]},
    {"id": "settings", "say": "Open the settings of Music", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Music → Settings…", "Music → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|page|field]"], "steps": [{"keys": "cmd+f"}]},
    {"id": "play-something", "say": "Find a song, an artist, an album or a playlist and play it", "front": true, "ask": {"input": "Which words from `request` name the music to play: the song, artist, album, playlist or kind of music, complete and with no extra words?"}, "phrases": ["(play|put on|listen to|hear) [some|me|me some|us|us some] {input}", "i (want|would like|wanna) to (hear|listen to) [some] {input}"], "steps": [{"type": "{{input}}", "via": "cmd+f", "submit": true}, {"work": true}]},
    {"id": "search", "say": "Search for music, an artist or a playlist", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"type": "{{input}}", "via": "cmd+f", "submit": true}]}
  ]
}
