---
name: dictionary
description: Dictionary — look up or define a word, back and forward, other dictionaries and thesaurus, text size, settings
---

{
  "app": "Dictionary",
  "ids": ["com.apple.Dictionary"],
  "flows": [
    {"id": "back", "say": "Go back to the previous entry", "phrases": ["[go] back", "(previous|last) (entry|word|page)"], "steps": [{"menu": ["Go → Back"], "keys": "cmd+leftbracket"}]},
    {"id": "forward", "say": "Go forward to the next entry", "phrases": ["[go] forward", "next (entry|word|page)"], "steps": [{"menu": ["Go → Forward"], "keys": "cmd+rightbracket"}]},
    {"id": "search-new-word", "say": "Go to the search field for a new word", "phrases": ["(search|look up) [for] new word", "new (search|word|lookup)"], "steps": [{"menu": ["Edit → Find → Search For a New Word"], "keys": "opt+cmd+f"}]},
    {"id": "all-dictionaries", "say": "Search in all dictionaries", "phrases": ["(use|search|switch to|show) all dictionaries", "all dictionaries"], "steps": [{"menu": ["Search → All Dictionaries"]}]},
    {"id": "thesaurus", "say": "Switch to the thesaurus", "phrases": ["(use|search|switch to|show|open) thesaurus", "thesaurus", "(find|show) synonyms"], "steps": [{"menu": ["Search → Oxford American Writer's Thesaurus"]}]},
    {"id": "wikipedia", "say": "Switch to Wikipedia", "phrases": ["(use|search|switch to|show|open) wikipedia", "wikipedia"], "steps": [{"menu": ["Search → Wikipedia"], "keys": "cmd+4"}]},
    {"id": "text-bigger", "say": "Make the text bigger", "phrases": ["(make|set) [text|font] (bigger|larger)", "(bigger|larger) (text|font)", "(increase|raise) (text|font) size"], "steps": [{"menu": ["View → Make Text Bigger", "View → Bigger", "View → Increase Font Size"]}]},
    {"id": "text-smaller", "say": "Make the text smaller", "phrases": ["(make|set) [text|font] smaller", "smaller (text|font)", "(decrease|reduce|lower) (text|font) size"], "steps": [{"menu": ["View → Make Text Smaller", "View → Smaller", "View → Decrease Font Size"]}]},
    {"id": "look-up", "say": "Look up a word or phrase in the Dictionary", "front": true, "ask": {"input": "Which words from `request` are the word or phrase to look up, complete and with no extra words?"}, "phrases": ["(look up|lookup|define) {input}", "(definition|meaning) of {input}", "(what is|what's) (definition|meaning) of {input}", "what does {input} mean"], "steps": [{"link": "dict://{{input}}"}]},
    {"id": "settings", "say": "Open the settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Dictionary → Settings", "Dictionary → Preferences"], "keys": "cmd+comma"}]}
  ]
}
