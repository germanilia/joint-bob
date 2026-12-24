---
name: google-sheets
description: Google Sheets — the list of spreadsheets, a new blank spreadsheet, a new spreadsheet to build something
---

{
  "app": "Google Sheets",
  "names": ["gsheets"],
  "sites": ["docs.google.com"],
  "flows": [
    {"id": "home", "say": "Open the start page of Google Sheets", "phrases": ["[show|open|go to] (home|home page|start page)"], "steps": [{"page": "https://docs.google.com/spreadsheets/u/0/"}], "front": false},
    {"id": "new-with", "say": "Start a new spreadsheet and let the model build what was asked", "ask": {"input": "Which words from `request` say what the spreadsheet is for or what to put in it, complete and with no extra words?"}, "phrases": ["(create|make|build|start) [new] (spreadsheet|sheet) (about|on|for|with|that|to) {input}"], "steps": [{"page": "https://docs.google.com/spreadsheets/create"}, {"work": true}]},
    {"id": "new", "say": "Start a new blank spreadsheet", "phrases": ["(new|create|make|start|open) [new|blank] (spreadsheet|sheet)", "(new|blank) (spreadsheet|sheet)"], "steps": [{"page": "https://docs.google.com/spreadsheets/create"}]},
    {"id": "list", "say": "Show the list of spreadsheets", "phrases": ["[show|open|go to] (spreadsheets|sheets|spreadsheet list|recent spreadsheets|recent sheets)"], "steps": [{"page": "https://docs.google.com/spreadsheets/u/0/"}]}
  ]
}
