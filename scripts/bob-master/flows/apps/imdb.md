---
name: imdb
description: IMDb website — search titles and people, top 250, most popular, top TV, watchlist, release calendar
---

{
  "app": "IMDb",
  "sites": ["imdb.com"],
  "flows": [
    {"id": "top-tv", "say": "Show the top rated TV shows", "phrases": ["[show|open|go to|view] top [rated] (tv|tv shows|series|shows)"], "steps": [{"page": "https://www.imdb.com/chart/toptv/"}]},
    {"id": "top", "say": "Show the top 250 movies", "phrases": ["[show|open|go to|view] top [250|rated] [movies|films]", "[show|open|go to|view] best [movies|films]"], "steps": [{"page": "https://www.imdb.com/chart/top/"}]},
    {"id": "popular", "say": "Show the most popular movies", "phrases": ["[show|open|go to|view] (most popular|popular) [movies|films]"], "steps": [{"page": "https://www.imdb.com/chart/moviemeter/"}]},
    {"id": "watchlist", "say": "Show the watchlist", "phrases": ["[show|open|go to|view] (watchlist|watch list)"], "steps": [{"page": "https://www.imdb.com/list/watchlist"}]},
    {"id": "calendar", "say": "Show the calendar of upcoming releases", "phrases": ["[show|open|go to|view] (release calendar|upcoming releases|upcoming movies|coming soon|calendar)"], "steps": [{"page": "https://www.imdb.com/calendar/"}]},
    {"id": "search", "say": "Search IMDb for a title, a person or a character", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.imdb.com/find/?q={{input}}"}]}
  ]
}
