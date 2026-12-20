---
name: vlc
description: VLC — play, pause, stop, next, previous, full screen, volume, mute, playback speed, open file, disc or network stream, playlist
---

{
  "app": "VLC",
  "ids": ["org.videolan.vlc"],
  "names": ["vlc player", "vlc media player"],
  "flows": [
    {"id": "resume", "say": "Start or resume playback", "phrases": ["(play|unpause) [video|movie|song|track|playback|it]", "(resume|continue|start) (video|movie|song|track|playback|playing)", "keep playing"], "steps": [{"menu": ["Playback → Play"], "stay": true, "else": "VLC is already playing."}]},
    {"id": "pause", "say": "Pause playback", "phrases": ["pause [video|movie|song|track|playback|it]", "hold (video|movie|playback)"], "steps": [{"menu": ["Playback → Pause"], "stay": true, "else": "Nothing is playing in VLC."}]},
    {"id": "stop", "say": "Stop playback", "phrases": ["stop [video|movie|song|track|playback|playing|it]"], "steps": [{"menu": ["Playback → Stop"], "stay": true, "keys": "cmd+period"}]},
    {"id": "next", "say": "Skip to the next item in the playlist", "phrases": ["(next|skip) [video|song|track|item|file|episode|one]", "(skip|go|jump) to next [video|song|track|item|file|episode|one]"], "steps": [{"menu": ["Playback → Next"], "stay": true, "keys": "cmd+right"}]},
    {"id": "previous", "say": "Go back to the previous item in the playlist", "phrases": ["(previous|last) [video|song|track|item|file|episode|one]", "(go|skip|jump) [back] to (previous|last) [video|song|track|item|file|episode|one]"], "steps": [{"menu": ["Playback → Previous"], "stay": true, "keys": "cmd+left"}]},
    {"id": "faster", "say": "Play faster", "phrases": ["(play|go) faster", "(speed up|increase speed|faster) [playback|video]", "(increase|raise) playback speed"], "steps": [{"menu": ["Playback → Faster"], "stay": true}]},
    {"id": "slower", "say": "Play slower", "phrases": ["(play|go) slower", "(slow down|decrease speed|slower) [playback|video]", "(decrease|lower|reduce) playback speed"], "steps": [{"menu": ["Playback → Slower"], "stay": true}]},
    {"id": "normal-speed", "say": "Play at normal speed again", "phrases": ["(normal|regular|default) speed", "play at (normal|regular) speed", "(speed|playback speed) back to normal"], "steps": [{"menu": ["Playback → Normal Speed"], "stay": true}]},
    {"id": "mute", "say": "Mute or unmute the sound", "phrases": ["(mute|unmute) [sound|audio|it|video]", "(sound|audio) (off|on)", "turn (sound|audio) (off|on)"], "steps": [{"menu": ["Audio → Mute"], "stay": true}]},
    {"id": "louder", "say": "Turn VLC's own volume up", "phrases": ["volume up", "louder", "(turn|crank) [it|volume|sound] up", "(turn|crank) up [it|volume|sound]", "(raise|increase) [volume|sound]", "make it louder"], "front": false, "steps": [{"menu": ["Audio → Increase Volume"], "stay": true, "keys": "cmd+up"}]},
    {"id": "quieter", "say": "Turn VLC's own volume down", "phrases": ["volume down", "(quieter|softer)", "turn [it|volume|sound] down", "turn down [it|volume|sound]", "(lower|decrease|reduce) [volume|sound]", "make it (quieter|softer)"], "front": false, "steps": [{"menu": ["Audio → Decrease Volume"], "stay": true, "keys": "cmd+down"}]},
    {"id": "fullscreen", "say": "Turn full screen on or off", "phrases": ["(enter|exit|leave|toggle|go|switch to|make it) full screen", "full screen [mode|video]", "(make|watch) [video|it] (full screen|bigger)"], "steps": [{"menu": ["Video → Fullscreen"], "keys": "cmd+f"}]},
    {"id": "open-network", "say": "Open the dialog to play a network stream or URL", "phrases": ["open (network|stream|url|link) [stream]", "(play|stream) [from] (url|link|network)", "open network stream"], "steps": [{"menu": ["File → Open Network..."], "keys": "cmd+n"}]},
    {"id": "open-disc", "say": "Open the dialog to play a disc", "phrases": ["open (disc|disk|dvd|cd|blu ray|bluray)", "play (disc|disk|dvd|cd|blu ray|bluray)"], "steps": [{"menu": ["File → Open Disc..."], "keys": "cmd+d"}]},
    {"id": "open-file", "say": "Open the dialog to choose a media file to play", "phrases": ["open [media|video|movie|audio] file", "open (video|movie|media)", "(choose|pick) [media|video] file [to play]"], "steps": [{"menu": ["File → Open File..."], "keys": "cmd+o"}]},
    {"id": "playlist", "say": "Show or hide the playlist", "phrases": ["[show|hide|toggle|open|close] playlist [window]", "(show|see) (queue|play queue)"], "steps": [{"menu": ["Window → Playlist...", "Window → Playlist", "View → Playlist"]}]},
    {"id": "settings", "say": "Open VLC's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["VLC → Settings…", "VLC → Preferences…", "VLC media player → Settings…", "VLC media player → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
