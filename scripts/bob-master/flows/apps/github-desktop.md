---
name: github-desktop
description: GitHub Desktop — changes and history, repository and branch lists, new branch, compare, open in editor, Finder or GitHub, clone or add a repository, settings
---

{
  "app": "GitHub Desktop",
  "ids": ["com.github.GitHubClient"],
  "names": ["github app", "github client"],
  "flows": [
    {"id": "changes", "say": "Show the changes in the working copy", "phrases": ["[show|open|go to] (changes|changes tab|changed files|local changes|uncommitted changes)", "what (changed|did i change)"], "steps": [{"menu": ["View → Changes"], "keys": "cmd+1"}]},
    {"id": "history", "say": "Show the commit history", "phrases": ["[show|open|go to] (history|history tab|commit history|commits|log|git log)"], "steps": [{"menu": ["View → History"], "keys": "cmd+2"}]},
    {"id": "repositories", "say": "Show the repository list", "phrases": ["[show|open] (repository|repositories|repo|repos) [list]", "(switch|change) (repository|repo)"], "steps": [{"menu": ["View → Repository List"], "keys": "cmd+t"}]},
    {"id": "new-branch", "say": "Open the dialog to create a new branch", "phrases": ["(new|create|make|start) [new] branch"], "steps": [{"menu": ["Branch → New Branch…"], "keys": "cmd+shift+n"}]},
    {"id": "compare", "say": "Compare the current branch with another branch", "phrases": ["compare [to|with] [another|other] branch", "compare branches", "(show|open) branch comparison"], "steps": [{"menu": ["Branch → Compare to Branch"]}]},
    {"id": "branches", "say": "Show the branch list", "phrases": ["[show|open] (branch|branches) [list]", "(switch|change) branch", "(which|what) branch [am i on]"], "steps": [{"menu": ["View → Branches List"], "keys": "cmd+b"}]},
    {"id": "compare-github", "say": "Open the branch comparison on GitHub", "phrases": ["compare on github", "(show|open) comparison on github"], "steps": [{"menu": ["Branch → Compare on GitHub"]}]},
    {"id": "view-github", "say": "Open the repository on GitHub in the browser", "phrases": ["(view|open|show) [repository|repo] on github", "(open|show) [repository|repo] (in browser|on web|online)"], "steps": [{"menu": ["Repository → View on GitHub"]}]},
    {"id": "finder", "say": "Show the repository folder in Finder", "phrases": ["(show|open|reveal) [repository|repo|folder|it] in finder", "(open|show) (repository|repo) folder"], "steps": [{"menu": ["Repository → Show in Finder"], "keys": "cmd+shift+f"}]},
    {"id": "terminal", "say": "Open the repository in the terminal", "phrases": ["(open|show) [repository|repo|it] in terminal", "open terminal [here|for repository|for repo]"], "steps": [{"menu": ["Repository → Open in Terminal"]}]},
    {"id": "editor", "say": "Open the repository in the code editor", "phrases": ["(open|show) [repository|repo|it|project] in (editor|code editor|external editor|vs code|visual studio code)", "(open|edit) [repository|repo] (code|project) in editor"], "steps": [{"menu": ["Repository → Open in Visual Studio Code", "Repository → Open in External Editor"], "keys": "cmd+shift+a"}]},
    {"id": "clone", "say": "Open the dialog to clone a repository", "phrases": ["clone [new|another] (repository|repo|project)", "clone"], "steps": [{"menu": ["File → Clone Repository…"], "keys": "cmd+shift+o"}]},
    {"id": "add-local", "say": "Open the dialog to add a local repository", "phrases": ["add [existing] local (repository|repo|folder)", "add existing (repository|repo)", "open local (repository|repo)"], "steps": [{"menu": ["File → Add Local Repository…"], "keys": "cmd+o"}]},
    {"id": "new-repo", "say": "Open the dialog to create a new repository", "phrases": ["(new|create|make|start) [new] (repository|repo)"], "steps": [{"menu": ["File → New Repository…"], "keys": "cmd+n"}]},
    {"id": "repo-settings", "say": "Open the repository settings", "phrases": ["[open|show] (repository|repo) (settings|options)"], "steps": [{"menu": ["Repository → Repository Settings…"]}]},
    {"id": "settings", "say": "Open GitHub Desktop's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["GitHub Desktop → Settings…", "GitHub Desktop → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
