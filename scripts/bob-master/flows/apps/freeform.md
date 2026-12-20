---
name: freeform
description: Freeform — new board, sticky notes, text boxes, shapes, tables, grid, zoom, sidebar, export as PDF, print, find
---

{
  "app": "Freeform",
  "ids": ["com.apple.freeform"],
  "names": ["apple freeform", "freeform app"],
  "flows": [
    {"id": "new-board", "say": "Start a new board", "phrases": ["(new|create|make|add|start) [new|blank] (board|canvas|whiteboard)"], "steps": [{"menu": ["File → New Board"], "keys": "cmd+n"}]},
    {"id": "sticky", "say": "Add a sticky note to the board", "phrases": ["(add|insert|new|create|make) [new] (sticky|sticky note|sticky notes|note)"], "steps": [{"menu": ["Insert → Sticky Note"]}]},
    {"id": "text-box", "say": "Add a text box to the board", "phrases": ["(add|insert|new|create|make) [new] (text box|textbox|text)"], "steps": [{"menu": ["Insert → Text Box"]}]},
    {"id": "table", "say": "Add a table to the board", "phrases": ["(add|insert|new|create|make) [new] table"], "steps": [{"menu": ["Insert → Table"]}]},
    {"id": "grid", "say": "Show or hide the grid", "phrases": ["(show|hide|turn on|turn off|toggle) grid"], "steps": [{"menu": ["View → Show Grid", "View → Hide Grid"]}]},
    {"id": "zoom-in", "say": "Zoom in on the board", "phrases": ["zoom in"], "steps": [{"menu": ["View → Zoom → Zoom In"]}]},
    {"id": "zoom-out", "say": "Zoom out of the board", "phrases": ["zoom out"], "steps": [{"menu": ["View → Zoom → Zoom Out"]}]},
    {"id": "show-sidebar", "say": "Show the boards sidebar", "phrases": ["(show|open) (sidebar|boards)"], "steps": [{"menu": ["View → Show Sidebar"], "else": "The sidebar is already showing in Freeform."}]},
    {"id": "hide-sidebar", "say": "Hide the boards sidebar", "phrases": ["(hide|close) (sidebar|boards)"], "steps": [{"menu": ["View → Hide Sidebar"], "else": "The sidebar is already hidden in Freeform."}]},
    {"id": "export-pdf", "say": "Export the board as a PDF", "phrases": ["(export|save) [it|board] (as|to) pdf", "export [it|board]"], "steps": [{"menu": ["File → Export Board as PDF…", "File → Export as PDF…"]}]},
    {"id": "print", "say": "Open the print dialog for the board", "phrases": ["print [it|board]"], "steps": [{"menu": ["File → Print Board…", "File → Print…"], "keys": "cmd+p"}]},
    {"id": "find", "say": "Find text on the board", "ask": {"input": "Which words from `request` are the text to find on the board, complete and with no extra words?"}, "phrases": ["(find|search [for]|look for) {input} [on board]"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Find…"], "submit": true}]}
  ]
}
