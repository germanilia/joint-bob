---
name: textedit
description: TextEdit — new, open, save, duplicate, export as PDF, print, plain and rich text, wrap, fonts, bold, italic, underline, alignment, find and replace, spelling, zoom
---

{
  "app": "TextEdit",
  "ids": ["com.apple.TextEdit"],
  "flows": [
    {"id": "new-doc", "say": "Create a new document", "phrases": ["(new|create|start|make) [new] [blank] (document|doc|file|note|text file)", "new"], "steps": [{"menu": ["File → New"], "keys": "cmd+n"}]},
    {"id": "open-doc", "say": "Open a document, opening the file dialog", "phrases": ["open (document|doc|file)", "open existing (document|doc|file)"], "steps": [{"menu": ["File → Open"], "keys": "cmd+o"}]},
    {"id": "save", "say": "Save the document", "phrases": ["save [this] [document|doc|file|it]", "save changes"], "steps": [{"menu": ["File → Save"], "keys": "cmd+s"}]},
    {"id": "save-as", "say": "Save the document under a new name, opening the save dialog", "phrases": ["save [this] [document|doc|file|it] as", "save as", "save copy"], "steps": [{"menu": ["File → Save As", "File → Save a Version"], "keys": "opt+shift+cmd+s"}]},
    {"id": "duplicate", "say": "Duplicate the document", "phrases": ["(duplicate|clone) [this] [document|doc|file|it]", "make copy of [this] [document|doc|file|it]"], "steps": [{"menu": ["File → Duplicate"], "keys": "shift+cmd+s"}]},
    {"id": "export-pdf", "say": "Export the document as a PDF, opening the save dialog", "phrases": ["export [this] [document|doc|file|it] as pdf", "export [as] pdf", "(save|make|convert|create) [this] [document|doc|file|it] (as|to|into) pdf"], "steps": [{"menu": ["File → Export as PDF"]}]},
    {"id": "print", "say": "Print the document, opening the print dialog", "phrases": ["print [this] [document|doc|file|it]", "open print dialog"], "steps": [{"menu": ["File → Print"], "keys": "cmd+p"}]},
    {"id": "page-setup", "say": "Open the page setup dialog", "phrases": ["(open|show) page setup", "page setup"], "steps": [{"menu": ["File → Page Setup"], "keys": "shift+cmd+p"}]},
    {"id": "properties", "say": "Show the document properties", "phrases": ["(show|open|get) [document] properties", "document properties"], "steps": [{"menu": ["File → Show Properties"], "keys": "opt+cmd+p"}]},
    {"id": "close-doc", "say": "Close the document window", "phrases": ["close [this] (document|doc|file|window)", "close (this|that|it)"], "steps": [{"menu": ["File → Close"], "keys": "cmd+w"}]},
    {"id": "plain-text", "say": "Make the document plain text", "phrases": ["(make|convert|turn|change|switch) [this] [document|doc|file|it] (to|into|as) plain text", "make plain text", "plain text [mode]"], "steps": [{"menu": ["Format → Make Plain Text"], "keys": "shift+cmd+t"}]},
    {"id": "rich-text", "say": "Make the document rich text", "phrases": ["(make|convert|turn|change|switch) [this] [document|doc|file|it] (to|into|as) rich text", "make rich text", "rich text [mode]"], "steps": [{"menu": ["Format → Make Rich Text"], "keys": "shift+cmd+t"}]},
    {"id": "wrap", "say": "Switch between wrapping to the page and to the window", "phrases": ["(toggle|switch) [text] (wrap|wrapping)", "wrap text"], "steps": [{"menu": ["Format → Wrap to Window", "Format → Wrap to Page"], "keys": "shift+cmd+w"}]},
    {"id": "wrap-page", "say": "Wrap the text to the page", "phrases": ["wrap [text] to page"], "steps": [{"menu": ["Format → Wrap to Page"]}]},
    {"id": "wrap-window", "say": "Wrap the text to the window", "phrases": ["wrap [text] to window"], "steps": [{"menu": ["Format → Wrap to Window"]}]},
    {"id": "bold", "say": "Make the text bold", "phrases": ["(make|set) [selected] [text|it|this] bold", "bold [text|selection|this|it]", "bold"], "steps": [{"menu": ["Format → Font → Bold"], "keys": "cmd+b"}]},
    {"id": "italic", "say": "Make the text italic", "phrases": ["(make|set) [selected] [text|it|this] italic", "(italic|italics|italicize) [text|selection|this|it]", "italic"], "steps": [{"menu": ["Format → Font → Italic"], "keys": "cmd+i"}]},
    {"id": "underline", "say": "Underline the text", "phrases": ["(make|set) [selected] [text|it|this] underlined", "underline [text|selection|this|it]", "underline"], "steps": [{"menu": ["Format → Font → Underline"], "keys": "cmd+u"}]},
    {"id": "bigger", "say": "Make the text bigger", "phrases": ["(make|set) [selected] [text|font|it|this] (bigger|larger)", "(bigger|larger) (text|font)", "(increase|raise) (text|font) size"], "steps": [{"menu": ["Format → Font → Bigger"]}]},
    {"id": "smaller", "say": "Make the text smaller", "phrases": ["(make|set) [selected] [text|font|it|this] smaller", "smaller (text|font)", "(decrease|reduce|lower) (text|font) size"], "steps": [{"menu": ["Format → Font → Smaller"]}]},
    {"id": "align-left", "say": "Align the text to the left", "phrases": ["align [text|paragraph] [to] left", "(move|put) (text|paragraph) [to] left", "left align [text|paragraph]"], "steps": [{"menu": ["Format → Text → Align Left"], "keys": "shift+cmd+leftbracket"}]},
    {"id": "align-center", "say": "Center the text", "phrases": ["(center|centre) [text|paragraph]", "(align|put) [text|paragraph] (to center|in center|center|centre)"], "steps": [{"menu": ["Format → Text → Center"]}]},
    {"id": "align-right", "say": "Align the text to the right", "phrases": ["align [text|paragraph] [to] right", "(move|put) (text|paragraph) [to] right", "right align [text|paragraph]"], "steps": [{"menu": ["Format → Text → Align Right"]}]},
    {"id": "justify", "say": "Justify the text", "phrases": ["justify [text|paragraph]", "(align|make) [text|paragraph] justified"], "steps": [{"menu": ["Format → Text → Justify"]}]},
    {"id": "ruler", "say": "Show or hide the ruler", "phrases": ["(show|hide|toggle) ruler", "ruler"], "steps": [{"menu": ["Format → Text → Show Ruler", "Format → Text → Hide Ruler"], "keys": "cmd+r"}]},
    {"id": "fonts", "say": "Show the fonts panel", "phrases": ["(show|open|bring up) fonts [panel|window]", "(change|choose|pick|select) font", "fonts"], "steps": [{"menu": ["Format → Font → Show Fonts"], "keys": "cmd+t"}]},
    {"id": "colors", "say": "Show the colors panel", "phrases": ["(show|open|bring up) colors [panel|window]", "(change|choose|pick|select) [text] color", "colors"], "steps": [{"menu": ["Format → Font → Show Colors"], "keys": "shift+cmd+c"}]},
    {"id": "make-list", "say": "Open the list options to make a list", "phrases": ["(make|create|add|insert|start) (list|bulleted list|numbered list)", "list options"], "steps": [{"menu": ["Format → List"]}]},
    {"id": "make-table", "say": "Open the table options to insert a table", "phrases": ["(make|create|add|insert) table", "table options"], "steps": [{"menu": ["Format → Table"]}]},
    {"id": "add-link", "say": "Add a link to the selected text, opening the link dialog", "phrases": ["(add|insert|make|create) (link|hyperlink)", "link [this|text|selection]"], "steps": [{"menu": ["Edit → Add Link"], "keys": "cmd+k"}]},
    {"id": "attach-file", "say": "Attach a file, opening the file dialog", "phrases": ["(attach|insert|add) file", "attach files"], "steps": [{"menu": ["Edit → Attach Files"], "keys": "shift+cmd+a"}]},
    {"id": "find", "say": "Open the find bar of the document", "phrases": ["(find|search) [for] [text] [in|on] [document|doc|file|page]", "find", "search [document|doc|file]"], "steps": [{"menu": ["Edit → Find → Find"], "keys": "cmd+f"}]},
    {"id": "find-next", "say": "Jump to the next match", "phrases": ["find next", "next (match|result|occurrence)"], "steps": [{"menu": ["Edit → Find → Find Next"], "keys": "cmd+g"}]},
    {"id": "find-previous", "say": "Jump to the previous match", "phrases": ["find previous", "previous (match|result|occurrence)"], "steps": [{"menu": ["Edit → Find → Find Previous"], "keys": "shift+cmd+g"}]},
    {"id": "spelling", "say": "Show the spelling and grammar panel", "phrases": ["(show|open|check) spelling [and grammar]", "spell check", "(check|run) spelling", "spelling and grammar"], "steps": [{"menu": ["Edit → Spelling and Grammar → Show Spelling and Grammar"]}]},
    {"id": "check-now", "say": "Check the document for spelling and grammar now", "phrases": ["check (document|doc|text|file) [now|for spelling]"], "steps": [{"menu": ["Edit → Spelling and Grammar → Check Document Now"], "keys": "cmd+semicolon"}]},
    {"id": "zoom-in", "say": "Zoom in on the document", "phrases": ["zoom in", "(make|zoom) (document|page|view) (bigger|larger)"], "steps": [{"menu": ["View → Zoom In"]}]},
    {"id": "zoom-out", "say": "Zoom out of the document", "phrases": ["zoom out", "(make|zoom) (document|page|view) smaller"], "steps": [{"menu": ["View → Zoom Out"]}]},
    {"id": "actual-size", "say": "Reset the zoom to actual size", "phrases": ["(actual|normal|default|real) size", "(reset|restore) zoom", "zoom (reset|to normal|to actual size)"], "steps": [{"menu": ["View → Actual Size"], "keys": "cmd+0"}]},
    {"id": "full-screen", "say": "Enter or leave full screen", "phrases": ["(enter|go|exit|leave|toggle|start|stop) [in|into|out of|from] full screen [mode]", "full screen", "fullscreen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"], "keys": "ctrl+cmd+f"}]},
    {"id": "settings", "say": "Open the settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["TextEdit → Settings", "TextEdit → Preferences"], "keys": "cmd+comma"}]}
  ]
}
