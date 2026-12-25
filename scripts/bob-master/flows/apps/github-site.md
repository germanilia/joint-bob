---
name: github-site
description: GitHub website — notifications, pull requests, issues, stars, gists, new repository, trending, discussions, codespaces, search then work, search repositories, code, issues, users, settings
---

{
  "app": "GitHub",
  "sites": ["github.com"],
  "flows": [
    {"id": "search-refine", "say": "Search GitHub for something, then sort, filter or pick in the results page", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no sorting or filter words?"}, "phrases": ["(search|look) [for] {input} and (sort|filter|pick|choose|show|open) {more}", "find [me] {input} and (sort|filter|pick|choose|show|open) {more}"], "steps": [{"page": "https://github.com/search?q={{input}}"}, {"work": true}]},
    {"id": "notifications", "say": "Show the notifications inbox", "phrases": ["[show|open|go to|view] notifications"], "steps": [{"page": "https://github.com/notifications"}]},
    {"id": "prs-assigned", "say": "Show the pull requests assigned to me", "phrases": ["[show|open|go to|view] assigned (pull requests|prs|pull request)", "[show|open|go to|view] (pull requests|prs) assigned to me"], "steps": [{"page": "https://github.com/pulls/assigned"}]},
    {"id": "prs-mentioned", "say": "Show the pull requests that mention me", "phrases": ["[show|open|go to|view] mentioned (pull requests|prs|pull request)", "[show|open|go to|view] (pull requests|prs) (mentioning|that mention) me"], "steps": [{"page": "https://github.com/pulls/mentioned"}]},
    {"id": "prs-review", "say": "Show the pull requests waiting for my review", "phrases": ["[show|open|go to|view] (pull requests|prs|pull request|reviews) (waiting for|needing|that need|requested for) review", "[show|open|go to|view] review requests", "[show|open|go to|view] review requested [pull requests|prs]"], "steps": [{"page": "https://github.com/pulls/review-requested"}]},
    {"id": "prs", "say": "Show my pull requests", "phrases": ["[show|open|go to|view|list] [open] (pull requests|prs|pull request)"], "steps": [{"page": "https://github.com/pulls"}]},
    {"id": "issues-assigned", "say": "Show the issues assigned to me", "phrases": ["[show|open|go to|view] assigned issues", "[show|open|go to|view] issues assigned to me"], "steps": [{"page": "https://github.com/issues/assigned"}]},
    {"id": "issues-mentioned", "say": "Show the issues that mention me", "phrases": ["[show|open|go to|view] mentioned issues", "[show|open|go to|view] issues (mentioning|that mention) me"], "steps": [{"page": "https://github.com/issues/mentioned"}]},
    {"id": "issues", "say": "Show my issues", "phrases": ["[show|open|go to|view|list] [open] issues"], "steps": [{"page": "https://github.com/issues"}]},
    {"id": "stars", "say": "Show the repositories I starred", "phrases": ["[show|open|go to|view] (stars|starred repositories|starred repos|starred)"], "steps": [{"page": "https://github.com/stars"}]},
    {"id": "gists", "say": "Open the gists site", "phrases": ["[show|open|go to|view] gists"], "steps": [{"page": "https://gist.github.com/"}]},
    {"id": "new-repo", "say": "Open the form for a new repository", "phrases": ["(new|create|make|start) [new] (repository|repo)"], "steps": [{"page": "https://github.com/new"}]},
    {"id": "trending", "say": "Show the trending repositories", "phrases": ["[show|open|go to|view] trending [repositories|repos]"], "steps": [{"page": "https://github.com/trending"}]},
    {"id": "explore", "say": "Open the Explore page", "phrases": ["[show|open|go to|view] explore"], "steps": [{"page": "https://github.com/explore"}]},
    {"id": "settings", "say": "Open the account settings", "phrases": ["[show|open|go to|view] (settings|account settings|profile settings)"], "steps": [{"page": "https://github.com/settings/profile"}]},
    {"id": "search-repos", "say": "Search GitHub for repositories", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (repositories|repos|repository|repo) [for|about|called|named] {input}", "find [me] (repositories|repos|repository|repo) [for|about|called|named] {input}"], "steps": [{"page": "https://github.com/search?q={{input}}&type=repositories"}]},
    {"id": "search-code", "say": "Search GitHub for code", "ask": {"input": "Which words from `request` are the code to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] code [for|about|containing] {input}", "find [me] code [for|about|containing] {input}"], "steps": [{"page": "https://github.com/search?q={{input}}&type=code"}]},
    {"id": "search-issues", "say": "Search GitHub for issues", "ask": {"input": "Which words from `request` are the issue to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] issues [for|about|with] {input}", "find [me] issues [for|about|with] {input}"], "steps": [{"page": "https://github.com/search?q={{input}}&type=issues"}]},
    {"id": "search-prs", "say": "Search GitHub for pull requests", "ask": {"input": "Which words from `request` are the pull request to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (pull requests|prs) [for|about|with] {input}", "find [me] (pull requests|prs) [for|about|with] {input}"], "steps": [{"page": "https://github.com/search?q={{input}}&type=pullrequests"}]},
    {"id": "search-users", "say": "Search GitHub for people", "ask": {"input": "Which words from `request` name the person to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] (users|people|developers|user) [named|called] {input}", "find [me] (users|people|developers|user) [named|called] {input}"], "steps": [{"page": "https://github.com/search?q={{input}}&type=users"}]},
    {"id": "search", "say": "Search GitHub for anything", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://github.com/search?q={{input}}"}]},
    {"id": "dashboard", "say": "Show the GitHub home dashboard", "phrases": ["[show|open|go to|view] (dashboard|home|home page)"], "steps": [{"page": "https://github.com/"}]},
    {"id": "discussions", "say": "Show the discussions I take part in", "phrases": ["[show|open|go to|view] discussions"], "steps": [{"page": "https://github.com/discussions"}]},
    {"id": "codespaces", "say": "Show my codespaces", "phrases": ["[show|open|go to|view] codespaces"], "steps": [{"page": "https://github.com/codespaces"}]},
    {"id": "marketplace", "say": "Open the GitHub Marketplace", "phrases": ["[show|open|go to|view] marketplace"], "steps": [{"page": "https://github.com/marketplace"}]},
    {"id": "topics", "say": "Open the topics list", "phrases": ["[show|open|go to|view] topics"], "steps": [{"page": "https://github.com/topics"}]},
    {"id": "organizations", "say": "Show my organizations settings", "phrases": ["[show|open|go to|view] (organizations|orgs)"], "steps": [{"page": "https://github.com/settings/organizations"}]},
    {"id": "ssh-keys", "say": "Open the SSH and GPG keys settings", "phrases": ["[show|open|go to|view] (ssh keys|ssh settings|keys)"], "steps": [{"page": "https://github.com/settings/keys"}]},
    {"id": "tokens", "say": "Open the personal access tokens settings", "phrases": ["[show|open|go to|view] (tokens|access tokens|personal access tokens)"], "steps": [{"page": "https://github.com/settings/tokens"}]}
  ]
}
