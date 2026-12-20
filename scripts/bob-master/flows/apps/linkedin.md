---
name: linkedin
description: LinkedIn website — feed, messaging, notifications, jobs, my network, profile, search all, people, jobs and companies
---

{
  "app": "LinkedIn",
  "sites": ["linkedin.com"],
  "flows": [
    {"id": "feed", "say": "Show the home feed", "phrases": ["[show|open|go to|view] (feed|home feed|timeline)"], "steps": [{"page": "https://www.linkedin.com/feed/"}]},
    {"id": "messaging", "say": "Show the messages", "phrases": ["[show|open|go to|view] (messaging|messages|inbox|chats)"], "steps": [{"page": "https://www.linkedin.com/messaging/"}]},
    {"id": "notifications", "say": "Show the notifications", "phrases": ["[show|open|go to|view] notifications"], "steps": [{"page": "https://www.linkedin.com/notifications/"}]},
    {"id": "jobs", "say": "Show the jobs page", "phrases": ["[show|open|go to|view] jobs"], "steps": [{"page": "https://www.linkedin.com/jobs/"}]},
    {"id": "network", "say": "Show the network page with connections and suggestions", "phrases": ["[show|open|go to|view] (network|connections|contacts)"], "steps": [{"page": "https://www.linkedin.com/mynetwork/"}]},
    {"id": "invitations", "say": "Show the pending connection invitations", "phrases": ["[show|open|go to|view] (invitations|connection invitations|connection requests|pending invitations)"], "steps": [{"page": "https://www.linkedin.com/mynetwork/invitation-manager/"}]},
    {"id": "profile", "say": "Show my own profile", "phrases": ["[show|open|go to|view] (profile|own profile|profile page)"], "steps": [{"page": "https://www.linkedin.com/in/me/"}]},
    {"id": "search-people", "say": "Search LinkedIn for people", "ask": {"input": "Which words from `request` name the person or kind of people to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (people|person|profiles) [named|called|for] {input}", "find [me] (people|person|profiles) [named|called|for] {input}"], "steps": [{"page": "https://www.linkedin.com/search/results/people/?keywords={{input}}"}]},
    {"id": "search-jobs", "say": "Search LinkedIn for jobs", "ask": {"input": "Which words from `request` are the kind of job to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] jobs [for|as|in|about] {input}", "find [me] jobs [for|as|in|about] {input}"], "steps": [{"page": "https://www.linkedin.com/jobs/search/?keywords={{input}}"}]},
    {"id": "search-companies", "say": "Search LinkedIn for companies", "ask": {"input": "Which words from `request` name the company to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (companies|company) [named|called|for] {input}", "find [me] (companies|company) [named|called|for] {input}"], "steps": [{"page": "https://www.linkedin.com/search/results/companies/?keywords={{input}}"}]},
    {"id": "search", "say": "Search LinkedIn for anything", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://www.linkedin.com/search/results/all/?keywords={{input}}"}]}
  ]
}
