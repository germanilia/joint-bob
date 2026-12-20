---
name: maps
description: Maps — directions to a place, find a place, explore, driving, transit and satellite maps, zoom, traffic, 3D, current location, sidebar
---

{
  "app": "Maps",
  "ids": ["com.apple.Maps"],
  "names": ["apple maps", "maps app"],
  "everyday": true,
  "flows": [
    {"id": "explore", "say": "Show the standard explore map", "phrases": ["[show|switch to|go to|change to] (explore|standard|default|normal) [map|view|mode]"], "steps": [{"menu": ["View → Explore", "View → Explore Map"]}]},
    {"id": "driving", "say": "Show the driving map", "phrases": ["[show|switch to|go to|change to] driving [map|view|mode]"], "steps": [{"menu": ["View → Driving"]}]},
    {"id": "transit", "say": "Show the public transit map", "phrases": ["[show|switch to|go to|change to] (transit|public transport|public transit) [map|view|mode]"], "steps": [{"menu": ["View → Transit"]}]},
    {"id": "satellite", "say": "Show the satellite map", "phrases": ["[show|switch to|go to|change to] (satellite|aerial|hybrid) [map|view|mode|imagery]"], "steps": [{"menu": ["View → Satellite"]}]},
    {"id": "show-traffic", "say": "Show traffic on the map", "phrases": ["(show|turn on|display) traffic", "(how's|how is|what's|what is) traffic [like]"], "steps": [{"menu": ["View → Show Traffic"], "else": "Traffic is already showing, or this map mode has no traffic layer."}]},
    {"id": "hide-traffic", "say": "Hide traffic on the map", "phrases": ["(hide|turn off) traffic"], "steps": [{"menu": ["View → Hide Traffic"], "else": "Traffic is not showing in Maps."}]},
    {"id": "show-3d", "say": "Show the map in 3D", "phrases": ["(show|turn on|switch to) (3d|three d) [map|view]", "(3d|three d) (map|view)"], "steps": [{"menu": ["View → Show 3D Map"], "else": "The map is already in 3D."}]},
    {"id": "hide-3d", "say": "Show the map flat in 2D", "phrases": ["(hide|turn off|leave) (3d|three d) [map|view]", "(switch to|go to|use|back to) (2d|two d|flat) [map|view]", "(2d|two d|flat) (map|view)"], "steps": [{"menu": ["View → Hide 3D Map"], "else": "The map is already flat."}]},
    {"id": "current-location", "say": "Go to my current location on the map", "phrases": ["(show|go to|center on|find) (current location|location|position)", "where am i", "(show|center on) me"], "steps": [{"menu": ["View → Go to Current Location"]}]},
    {"id": "zoom-in", "say": "Zoom in on the map", "phrases": ["zoom in", "closer", "get closer"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Zoom out of the map", "phrases": ["zoom out", "further away"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "north", "say": "Turn the map so north is up", "phrases": ["(snap|point|turn|face) [map] [to] north", "north up"], "steps": [{"menu": ["View → Snap to North"]}]},
    {"id": "show-sidebar", "say": "Show the sidebar", "phrases": ["(show|open) sidebar"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Maps."}]},
    {"id": "hide-sidebar", "say": "Hide the sidebar", "phrases": ["(hide|close) sidebar"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Maps."}]},
    {"id": "settings", "say": "Open the settings of Maps", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Maps → Settings…", "Maps → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find"], "keys": "cmd+f"}]},
    {"id": "directions", "say": "Get directions to a place", "front": true, "ask": {"input": "Which words from `request` name the place to go to, complete and with no extra words?"}, "phrases": ["[get|show|give me] directions to {input}", "(how do i|how can i|how to) get to {input}", "(navigate|route|take me|drive|walk) to {input}", "(route|way) to {input}"], "steps": [{"link": "maps://?daddr={{input}}"}]},
    {"id": "find-place", "say": "Find a place and show it on the map", "ask": {"input": "Which words from `request` name the place or kind of place to find, complete and with no extra words?"}, "phrases": ["show {input} on map", "(where is|where's) {input}", "(find|search for|search|look for|look up|locate) {input}", "(show|find) [me] {input} (near me|nearby|around here)"], "steps": [{"link": "maps://?q={{input}}"}]}
  ]
}
