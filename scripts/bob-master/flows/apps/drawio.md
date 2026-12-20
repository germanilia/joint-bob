---
name: drawio
description: draw.io — new, open, save, export dialogs, zoom, fit, grid, format panel, outline, layers, find
---

{
  "app": "draw.io",
  "ids": ["com.jgraph.drawio.desktop"],
  "names": ["drawio", "draw io", "diagrams net", "diagrams dot net"],
  "flows": [
    {"id": "new", "say": "Start a new diagram", "phrases": ["(new|create|start|make) [new|blank] (diagram|drawing|file|chart)"], "steps": [{"menu": ["File → New..."], "keys": "cmd+n"}]},
    {"id": "open", "say": "Open the dialog to choose a diagram to open", "phrases": ["open [existing|saved|another] (diagram|drawing|file)", "open from (device|disk|computer)"], "steps": [{"menu": ["File → Open..."], "keys": "cmd+o"}]},
    {"id": "save-as", "say": "Save the diagram under a new name", "phrases": ["save [diagram|file] as", "save (copy|new copy) [of diagram]", "save under (new|different|another) name"], "steps": [{"menu": ["File → Save As..."], "keys": "cmd+shift+s"}]},
    {"id": "save", "say": "Save the diagram", "phrases": ["save [diagram|drawing|file|it|changes|work]"], "steps": [{"menu": ["File → Save"], "keys": "cmd+s"}]},
    {"id": "export-png", "say": "Open the dialog to export the diagram as a PNG image", "phrases": ["export [diagram|it] as (png|image|picture)", "export (png|image)", "save as (png|image)"], "steps": [{"menu": ["File → Export as → PNG..."]}]},
    {"id": "export-svg", "say": "Open the dialog to export the diagram as SVG", "phrases": ["export [diagram|it] as svg", "export svg", "save as svg"], "steps": [{"menu": ["File → Export as → SVG..."]}]},
    {"id": "export-pdf", "say": "Open the dialog to export the diagram as PDF", "phrases": ["export [diagram|it] as pdf", "export pdf", "save as pdf"], "steps": [{"menu": ["File → Export as → PDF..."]}]},
    {"id": "format-panel", "say": "Show or hide the format panel", "phrases": ["(show|hide|toggle|open|close) (format|style|properties) (panel|pane|sidebar)", "(show|hide|toggle) format"], "steps": [{"menu": ["View → Format"], "keys": "cmd+shift+p"}]},
    {"id": "outline", "say": "Show or hide the outline window", "phrases": ["(show|hide|toggle|open|close) outline [window|panel|view]", "outline"], "steps": [{"menu": ["View → Outline"], "keys": "cmd+shift+o"}]},
    {"id": "layers", "say": "Show or hide the layers window", "phrases": ["(show|hide|toggle|open|close) layers [window|panel|view]", "layers"], "steps": [{"menu": ["View → Layers"], "keys": "cmd+shift+l"}]},
    {"id": "grid", "say": "Show or hide the grid", "phrases": ["(show|hide|toggle|turn on|turn off) grid", "grid (on|off)"], "steps": [{"menu": ["View → Grid"], "keys": "cmd+shift+g"}]},
    {"id": "fit", "say": "Fit the whole diagram in the window", "phrases": ["fit [diagram|drawing|page|everything] [to|in] (window|screen)", "(zoom|fit) to fit", "fit (page|diagram|everything|all)", "(show|see) whole (diagram|page|drawing)"], "steps": [{"menu": ["View → Fit Window", "View → Fit"], "keys": "cmd+shift+h"}]},
    {"id": "zoom-in", "say": "Zoom in", "phrases": ["zoom in", "(make|make diagram) bigger"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Zoom out", "phrases": ["zoom out", "(make|make diagram) smaller"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "find", "say": "Open find in the diagram", "phrases": ["find [in diagram|text|shape]", "(search|look) in diagram", "open (find|search) [box|window]"], "steps": [{"menu": ["Edit → Find..."], "keys": "cmd+f"}]}
  ]
}
