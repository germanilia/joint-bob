---
name: youtube
description: YouTube — subscriptions, history, watch later, liked videos, playlists, shorts, trending, Studio
---

{
  "app": "YouTube",
  "sites": ["youtube.com"],
  "flows": [
    {"id": "subscriptions", "say": "Show the subscriptions feed", "phrases": ["[show|open|go to] subscriptions [feed|page]", "[show|open|go to] channels feed"], "steps": [{"page": "https://www.youtube.com/feed/subscriptions"}]},
    {"id": "history", "say": "Show the watch history", "phrases": ["[show|open|go to] [watch] history", "[show|open|go to] (videos i watched|what i watched)"], "steps": [{"page": "https://www.youtube.com/feed/history"}]},
    {"id": "watch-later", "say": "Show the Watch later playlist", "phrases": ["[show|open|go to] watch later [list|playlist|videos]"], "steps": [{"page": "https://www.youtube.com/playlist?list=WL"}]},
    {"id": "liked", "say": "Show the liked videos", "phrases": ["[show|open|go to] liked videos", "[show|open|go to] videos i liked"], "steps": [{"page": "https://www.youtube.com/playlist?list=LL"}]},
    {"id": "you", "say": "Show the You page with the library and channel", "phrases": ["[show|open|go to] (you tab|you page|channel page|profile page)"], "steps": [{"page": "https://www.youtube.com/feed/you"}]},
    {"id": "playlists", "say": "Show the playlists", "phrases": ["[show|open|go to] playlists", "[show|open|go to] playlist list"], "steps": [{"page": "https://www.youtube.com/feed/playlists"}]},
    {"id": "shorts", "say": "Open the Shorts feed", "phrases": ["[show|open|go to] shorts", "[show|open|go to] short videos"], "steps": [{"page": "https://www.youtube.com/shorts"}]},
    {"id": "trending", "say": "Show the trending videos", "phrases": ["[show|open|go to] trending [videos|page]", "what's trending"], "steps": [{"page": "https://www.youtube.com/feed/trending"}]},
    {"id": "studio", "say": "Open the creator studio", "phrases": ["[open|show|go to] (studio|creator studio|channel dashboard)"], "steps": [{"page": "https://studio.youtube.com/"}]}
  ]
}
