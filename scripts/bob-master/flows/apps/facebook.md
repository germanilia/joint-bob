---
name: facebook
description: Facebook website — feed, marketplace, watch, groups, events, friends, messages, notifications, saved, search
---

{
  "app": "Facebook",
  "names": ["fb"],
  "sites": ["facebook.com"],
  "flows": [
    {"id": "marketplace", "say": "Show Marketplace", "phrases": ["[show|open|go to|view] marketplace"], "steps": [{"page": "https://www.facebook.com/marketplace/"}]},
    {"id": "marketplace-search", "say": "Search Marketplace for items", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input} (in|on) marketplace", "find [me] {input} (in|on) marketplace"], "steps": [{"page": "https://www.facebook.com/marketplace/search?query={{input}}"}]},
    {"id": "watch", "say": "Show Facebook Watch videos", "phrases": ["[show|open|go to|view] watch"], "steps": [{"page": "https://www.facebook.com/watch/"}]},
    {"id": "groups", "say": "Show the feed of my groups", "phrases": ["[show|open|go to|view] (groups|groups feed)"], "steps": [{"page": "https://www.facebook.com/groups/feed/"}]},
    {"id": "events", "say": "Show the events page", "phrases": ["[show|open|go to|view] events"], "steps": [{"page": "https://www.facebook.com/events/"}]},
    {"id": "friends", "say": "Show the friends page", "phrases": ["[show|open|go to|view] (friends|friend requests)"], "steps": [{"page": "https://www.facebook.com/friends/"}]},
    {"id": "messages", "say": "Show the messages", "phrases": ["[show|open|go to|view] (messages|messenger|chats|inbox)"], "steps": [{"page": "https://www.facebook.com/messages/"}]},
    {"id": "notifications", "say": "Show the notifications", "phrases": ["[show|open|go to|view] notifications"], "steps": [{"page": "https://www.facebook.com/notifications"}]},
    {"id": "saved", "say": "Show the saved items", "phrases": ["[show|open|go to|view] (saved|saved items|saved posts)"], "steps": [{"page": "https://www.facebook.com/saved/"}]},
    {"id": "home", "say": "Show the news feed", "phrases": ["[show|open|go to|view] (feed|news feed|home feed|home)"], "steps": [{"page": "https://www.facebook.com/"}]},
    {"id": "search-people", "say": "Search Facebook for people", "ask": {"input": "Which words from `request` name the person to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (people|person|profiles) [named|called|for] {input}", "find [me] (people|person|profiles) [named|called|for] {input}"], "steps": [{"page": "https://www.facebook.com/search/people/?q={{input}}"}]},
    {"id": "search-groups", "say": "Search Facebook for groups", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] groups [named|called|about|for] {input}", "find [me] groups [named|called|about|for] {input}"], "steps": [{"page": "https://www.facebook.com/search/groups/?q={{input}}"}]},
    {"id": "search-pages", "say": "Search Facebook for pages", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] pages [named|called|about|for] {input}", "find [me] pages [named|called|about|for] {input}"], "steps": [{"page": "https://www.facebook.com/search/pages/?q={{input}}"}]},
    {"id": "search", "say": "Search Facebook for anything", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.facebook.com/search/top/?q={{input}}"}]}
  ]
}
