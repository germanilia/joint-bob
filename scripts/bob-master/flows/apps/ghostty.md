---
name: ghostty
description: Ghostty — new windows and tabs, splits and moving between them, font size, find, quick terminal, command palette, settings
---

{
  "app": "Ghostty",
  "ids": ["com.mitchellh.ghostty"],
  "flows": [
    {"id": "new-window", "say": "Open a new terminal window", "phrases": ["(new|open|another) [new] [terminal] window", "open another [terminal] window"], "steps": [{"menu": ["File → New Window"], "keys": "cmd+n"}]},
    {"id": "new-tab", "say": "Open a new terminal tab", "phrases": ["(new|open|another) [new] [terminal] tab", "open another [terminal] tab"], "steps": [{"menu": ["File → New Tab"], "keys": "cmd+t"}]},
    {"id": "split-down", "say": "Split the terminal into a top and a bottom pane", "phrases": ["split (down|below|vertically|horizontally|top and bottom)", "split [terminal|pane|window] (down|below|top and bottom)", "(new|add) split (down|below)"], "steps": [{"menu": ["File → Split Down"], "keys": "cmd+shift+d"}]},
    {"id": "split-left", "say": "Split the terminal with a new pane on the left", "phrases": ["split [terminal|pane|window] left", "(new|add) split [on] left"], "steps": [{"menu": ["File → Split Left"]}]},
    {"id": "split-up", "say": "Split the terminal with a new pane above", "phrases": ["split [terminal|pane|window] (up|above)", "(new|add) split (up|above)"], "steps": [{"menu": ["File → Split Up"]}]},
    {"id": "split-right", "say": "Split the terminal side by side", "phrases": ["split [terminal|pane|window|screen]", "split [terminal|pane|window] (right|side by side|in two)", "(new|add) split [on right]"], "steps": [{"menu": ["File → Split Right"], "keys": "cmd+d"}]},
    {"id": "next-split", "say": "Move to the next split pane", "phrases": ["(next|go to next|switch to next) (split|pane)", "(switch|move) (split|pane)"], "steps": [{"menu": ["Window → Select Next Split"]}]},
    {"id": "previous-split", "say": "Move to the previous split pane", "phrases": ["(previous|go to previous|switch to previous|last) (split|pane)"], "steps": [{"menu": ["Window → Select Previous Split"]}]},
    {"id": "zoom-split", "say": "Zoom the current split pane to fill the window or shrink it back", "phrases": ["(zoom|maximize|unzoom) (split|pane)", "make (split|pane) (full size|fill window)"], "steps": [{"menu": ["Window → Zoom Split"]}]},
    {"id": "equalize", "say": "Make all split panes the same size", "phrases": ["(equalize|even out|balance) (splits|panes)", "make (splits|panes) (equal|same size)"], "steps": [{"menu": ["Window → Resize Split → Equalize Splits", "Window → Equalize Splits"]}]},
    {"id": "bigger", "say": "Make the terminal font bigger", "phrases": ["(increase|bigger) font [size]", "(make|make text|make font) (bigger|larger)", "zoom in"], "steps": [{"menu": ["View → Increase Font Size"]}]},
    {"id": "smaller", "say": "Make the terminal font smaller", "phrases": ["(decrease|smaller) font [size]", "(make|make text|make font) smaller", "zoom out"], "steps": [{"menu": ["View → Decrease Font Size"], "keys": "cmd+minus"}]},
    {"id": "find", "say": "Open find in the terminal", "phrases": ["find [in terminal|in output|text]", "(search|look) in (terminal|output|scrollback)", "open (find|search) [box|bar]"], "steps": [{"menu": ["Edit → Find → Find..."]}]},
    {"id": "palette", "say": "Open the command palette", "phrases": ["[open|show] command palette"], "steps": [{"menu": ["View → Command Palette"], "keys": "cmd+shift+p"}]},
    {"id": "quick-terminal", "say": "Show or hide the quick terminal", "phrases": ["[show|hide|toggle|open|close] quick terminal", "(drop down|dropdown|quake) terminal"], "steps": [{"menu": ["View → Quick Terminal"]}]},
    {"id": "settings", "say": "Open Ghostty's settings", "phrases": ["[open|show|go to|edit] (settings|preferences|config|configuration)"], "steps": [{"menu": ["Ghostty → Settings…"], "keys": "cmd+comma"}]},
    {"id": "updates", "say": "Check for a newer version of Ghostty", "phrases": ["check for (update|updates|new version|newer version)", "(is there|any) (update|updates|new version)"], "steps": [{"menu": ["Ghostty → Check for Updates..."]}]}
  ]
}
