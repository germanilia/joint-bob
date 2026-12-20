---
name: notes
description: Notes — new note or folder, search, folders list, gallery or list view, attachments, checklist, table, text styles, pin, export PDF, print
---

{
  "app": "Notes",
  "ids": ["com.apple.Notes"],
  "names": ["apple notes", "notes app"],
  "everyday": true,
  "flows": [
    {"id": "new-smart-folder", "say": "Start a new smart folder", "phrases": ["(new|create|make|add) [new] smart folder"], "steps": [{"menu": ["File → New Smart Folder"]}]},
    {"id": "new-folder", "say": "Start a new folder", "phrases": ["(new|create|make|add) [new] folder"], "steps": [{"menu": ["File → New Folder"], "keys": "cmd+shift+n"}]},
    {"id": "write-note", "say": "Start a new note and write the text asked for in it", "ask": {"text": "Which words from `request` are what the note should say or be about?"}, "phrases": ["(new|create|make|add|start|write|take) [new] note (saying|that says|with|about|for|to) {text}", "(note down|jot down|write down) {text}"], "steps": [{"menu": ["File → New Note"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-note", "say": "Start a new note", "phrases": ["(new|create|make|add|start|write|take) [new|blank] note"], "steps": [{"menu": ["File → New Note"], "keys": "cmd+n"}]},
    {"id": "duplicate", "say": "Duplicate the note", "phrases": ["(duplicate|copy) [it|this|that] note", "duplicate (it|this|that)"], "steps": [{"menu": ["File → Duplicate Note"], "keys": "cmd+d"}]},
    {"id": "pin", "say": "Pin or unpin the note", "phrases": ["(pin|unpin) [it|this|that|note]", "(pin|unpin) (it|this|that|note) to top"], "steps": [{"menu": ["File → Pin Note", "File → Unpin Note"]}]},
    {"id": "export-pdf", "say": "Export the note as a PDF", "phrases": ["(export|save) [it|this|that|note] (as|to) pdf"], "steps": [{"menu": ["File → Export as → PDF", "File → Export as PDF…"]}]},
    {"id": "print", "say": "Open the print dialog for the note", "phrases": ["print [it|this|that|note]"], "steps": [{"menu": ["File → Print…"], "keys": "cmd+p"}]},
    {"id": "checklist", "say": "Make a checklist in the note", "phrases": ["[add|insert|make|start|create|new] (checklist|check list|to do list|todo list)", "(turn|make) (it|this|that) into checklist"], "steps": [{"menu": ["Format → Checklist"], "keys": "cmd+shift+l"}]},
    {"id": "table", "say": "Add a table to the note", "phrases": ["(add|insert|make|create) [new] table"], "steps": [{"menu": ["Format → Table"], "keys": "cmd+opt+t"}]},
    {"id": "title", "say": "Format the text as a title", "phrases": ["(make|format|set) [it|this|that|text|line] (as|to|into) title", "title (style|format)"], "steps": [{"menu": ["Format → Title"], "keys": "cmd+shift+t"}]},
    {"id": "heading", "say": "Format the text as a heading", "phrases": ["(make|format|set) [it|this|that|text|line] (as|to|into) heading", "heading (style|format)"], "steps": [{"menu": ["Format → Heading"], "keys": "cmd+shift+h"}]},
    {"id": "body", "say": "Format the text as body text", "phrases": ["(make|format|set) [it|this|that|text|line] (as|to|into) (body|body text|normal text|plain text)", "body (style|format|text)"], "steps": [{"menu": ["Format → Body"], "keys": "cmd+shift+b"}]},
    {"id": "bullets", "say": "Make a bulleted list", "phrases": ["[add|insert|make|start|create] (bulleted|bullet|bullet point) list", "[add|insert|make|start] bullet points"], "steps": [{"menu": ["Format → Bulleted List"], "keys": "cmd+shift+7"}]},
    {"id": "numbered", "say": "Make a numbered list", "phrases": ["[add|insert|make|start|create] numbered list"], "steps": [{"menu": ["Format → Numbered List"], "keys": "cmd+shift+9"}]},
    {"id": "gallery", "say": "Show the notes as a gallery", "phrases": ["(show|view|switch to) [them|everything] (as gallery|gallery view|in gallery|as grid|grid view)", "gallery view"], "steps": [{"menu": ["View → as Gallery"], "keys": "cmd+2"}]},
    {"id": "list", "say": "Show the notes as a list", "phrases": ["(show|view|switch to) [them|everything] (as list|list view|in list)", "list view"], "steps": [{"menu": ["View → as List"]}]},
    {"id": "attachments", "say": "Show the attachments browser", "phrases": ["(show|open|browse|view) [all] attachments [browser]", "attachments browser"], "steps": [{"menu": ["View → Show Attachments Browser"], "keys": "cmd+3"}]},
    {"id": "show-folders", "say": "Show the folders list", "phrases": ["(show|open) folders [list]", "(show|open) sidebar"], "steps": [{"menu": ["View → Show Folders"], "else": "The folders are already showing in Notes."}]},
    {"id": "hide-folders", "say": "Hide the folders list", "phrases": ["(hide|close) folders [list]", "(hide|close) sidebar"], "steps": [{"menu": ["View → Hide Folders"], "else": "The folders are already hidden in Notes."}]},
    {"id": "zoom-in", "say": "Make the note text bigger", "phrases": ["zoom in", "(bigger|larger) text", "make (it|text) (bigger|larger)"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Make the note text smaller", "phrases": ["zoom out", "smaller text", "make (it|text) smaller"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "settings", "say": "Open the settings of Notes", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Notes → Settings…", "Notes → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field for notes", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find → Note List Search…", "Edit → Find → Search"], "keys": "cmd+opt+f"}]},
    {"id": "search", "say": "Search all notes", "ask": {"input": "Which words from `request` are the thing to search the notes for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [note] [about|with|for] {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Note List Search…", "Edit → Find → Search"], "submit": true}]}
  ]
}
