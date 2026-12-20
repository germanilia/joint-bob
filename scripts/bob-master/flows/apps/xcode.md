---
name: xcode
description: Xcode — build, run, test, stop, analyze, clean, open quickly, find, navigators, inspectors, debug area, canvas, assistant, devices, organizer, settings
---

{
  "app": "Xcode",
  "ids": ["com.apple.dt.Xcode"],
  "flows": [
    {"id": "clean", "say": "Clean the build folder", "phrases": ["clean [build|build folder|project]", "clean build folder"], "steps": [{"menu": ["Product → Clean Build Folder"], "keys": "cmd+shift+k"}]},
    {"id": "analyze", "say": "Analyze the code for problems", "phrases": ["analyze [code|project|app]", "run (analyzer|static analysis|static analyzer)"], "steps": [{"menu": ["Product → Analyze"], "keys": "cmd+shift+b"}]},
    {"id": "build", "say": "Build the project", "phrases": ["build [project|app|it|code]", "compile [project|app|it|code]"], "steps": [{"menu": ["Product → Build"], "keys": "cmd+b"}]},
    {"id": "test", "say": "Run the tests", "phrases": ["(run|start) [all] [unit] tests", "test [project|app|it]"], "steps": [{"menu": ["Product → Test"], "keys": "cmd+u"}]},
    {"id": "run", "say": "Build and run the app", "phrases": ["run [app|project|it]", "(build and run|launch) [app|project|it]", "(start|launch) [app] in simulator"], "steps": [{"menu": ["Product → Run"], "keys": "cmd+r"}]},
    {"id": "stop", "say": "Stop the running app", "phrases": ["stop [running|app|it|build|debugging]", "stop (running app|run)"], "steps": [{"menu": ["Product → Stop"], "else": "Nothing is running in Xcode."}]},
    {"id": "edit-scheme", "say": "Open the scheme editor", "phrases": ["edit scheme", "[open|show] scheme (editor|settings)"], "steps": [{"menu": ["Product → Scheme → Edit Scheme..."]}]},
    {"id": "project-navigator", "say": "Show the project navigator", "phrases": ["[show|open|go to] (project navigator|file navigator|project files|file list)"], "steps": [{"menu": ["View → Navigators → Project"], "keys": "cmd+1"}]},
    {"id": "open-quickly-box", "say": "Open the Open Quickly box", "phrases": ["open quickly", "[open|show] quick open", "(go to|find|open) file [by name]"], "steps": [{"menu": ["File → Open Quickly..."], "keys": "cmd+shift+o"}]},
    {"id": "open-quickly", "say": "Find a file or symbol by name and open it", "front": true, "ask": {"input": "Which words from `request` are the file or symbol name to open, complete and with no extra words?"}, "phrases": ["(open|go to|jump to|switch to) file {input}", "open quickly {input}"], "steps": [{"type": "{{input}}", "via": "cmd+shift+o", "submit": true}]},
    {"id": "go-to-line", "say": "Go to a line number in the open file", "front": true, "phrases": ["(go|jump|move|skip) to line [number] {n:digits}", "line [number] {n:digits}"], "steps": [{"type": "{{n}}", "via": "cmd+l", "submit": true}]},
    {"id": "go-to-line-box", "say": "Open the jump to line box", "phrases": ["(go|jump) to line", "go to line number"], "steps": [{"menu": ["Navigate → Jump to Line..."], "keys": "cmd+l"}]},
    {"id": "definition", "say": "Jump to the definition of the symbol at the cursor", "phrases": ["(go|jump) to definition", "(show|open) definition"], "steps": [{"menu": ["Navigate → Jump to Definition"]}]},
    {"id": "reveal", "say": "Reveal the current file in the project navigator", "phrases": ["(reveal|show) [file|this file|current file] in (project navigator|navigator|project)", "where is (this|current) file"], "steps": [{"menu": ["Navigate → Reveal in Project Navigator"]}]},
    {"id": "find-workspace", "say": "Open the search across the whole project", "phrases": ["(find|search) in (workspace|project|all files|files|everywhere)", "(workspace|project|global) search"], "steps": [{"menu": ["Find → Find in Workspace...", "Find → Find in Project..."], "keys": "cmd+shift+f"}]},
    {"id": "search-workspace", "say": "Search the whole project for some text", "ask": {"input": "Which words from `request` are the text to search for, complete and with no extra words?"}, "phrases": ["(search|find) [in] (workspace|project|all files|files|everywhere) for {input}", "(search|find) {input} in (workspace|project|all files|files|everywhere)"], "steps": [{"type": "{{input}}", "via": ["Find → Find in Workspace...", "Find → Find in Project..."], "submit": true}]},
    {"id": "find", "say": "Open find in the current file", "phrases": ["find [in file]", "(search|look) in (file|editor)", "open find [box|bar]"], "steps": [{"menu": ["Find → Find..."], "keys": "cmd+f"}]},
    {"id": "comment", "say": "Comment or uncomment the selected lines", "phrases": ["(toggle|add) [line] comment", "(comment|uncomment) [out] [line|lines|this|that|it|selection|code]"], "steps": [{"menu": ["Editor → Structure → Comment Selection"], "keys": "cmd+slash"}]},
    {"id": "navigator", "say": "Show or hide the navigator on the left", "phrases": ["(show|hide|toggle|open|close) [left] (navigator|navigator area|sidebar|side bar|left panel)"], "steps": [{"menu": ["View → Navigators → Show Navigator", "View → Navigators → Hide Navigator"], "keys": "cmd+0"}]},
    {"id": "source-control-navigator", "say": "Show the source control navigator", "phrases": ["[show|open|go to] (source control|git) [navigator]"], "steps": [{"menu": ["View → Navigators → Source Control"], "keys": "cmd+2"}]},
    {"id": "find-navigator", "say": "Show the find navigator", "phrases": ["[show|open|go to] find navigator"], "steps": [{"menu": ["View → Navigators → Find"], "keys": "cmd+4"}]},
    {"id": "issues", "say": "Show the issue navigator with errors and warnings", "phrases": ["[show|open|go to] (issues|issue navigator|errors|warnings|errors and warnings|build errors)"], "steps": [{"menu": ["View → Navigators → Issues"], "keys": "cmd+5"}]},
    {"id": "tests-navigator", "say": "Show the test navigator", "phrases": ["[show|open|go to] (test navigator|tests navigator|test list|tests list)"], "steps": [{"menu": ["View → Navigators → Tests"], "keys": "cmd+6"}]},
    {"id": "breakpoints-navigator", "say": "Show the breakpoint navigator", "phrases": ["[show|open|go to] (breakpoints|breakpoint navigator|breakpoint list)"], "steps": [{"menu": ["View → Navigators → Breakpoints"], "keys": "cmd+8"}]},
    {"id": "reports", "say": "Show the report navigator with build logs", "phrases": ["[show|open|go to] (reports|report navigator|build log|build logs)"], "steps": [{"menu": ["View → Navigators → Reports"], "keys": "cmd+9"}]},
    {"id": "inspectors", "say": "Show or hide the inspectors on the right", "phrases": ["(show|hide|toggle|open|close) (inspector|inspectors|right panel|right sidebar|utilities)"], "steps": [{"menu": ["View → Inspectors → Show Inspectors", "View → Inspectors → Hide Inspectors"], "keys": "cmd+opt+0"}]},
    {"id": "console", "say": "Show the debug console", "phrases": ["[show|open|activate|go to] (console|debug console|debugger console|output)"], "steps": [{"menu": ["View → Debug Area → Activate Console"], "keys": "cmd+shift+c"}]},
    {"id": "debug-area", "say": "Show or hide the debug area", "phrases": ["(show|hide|toggle|open|close) (debug area|debug panel|bottom panel)"], "steps": [{"menu": ["View → Debug Area → Show Debug Area", "View → Debug Area → Hide Debug Area"], "keys": "cmd+shift+y"}]},
    {"id": "canvas", "say": "Show or hide the preview canvas", "phrases": ["(show|hide|toggle|open|close) (canvas|preview|previews|swiftui preview)", "(canvas|preview) (on|off)"], "steps": [{"menu": ["Editor → Canvas"]}]},
    {"id": "assistant", "say": "Show or hide the assistant editor", "phrases": ["(show|hide|toggle|open|close) assistant [editor]", "assistant editor"], "steps": [{"menu": ["Editor → Assistant"]}]},
    {"id": "minimap", "say": "Show or hide the minimap", "phrases": ["(show|hide|toggle|turn on|turn off) minimap", "minimap (on|off)"], "steps": [{"menu": ["Editor → Minimap"]}]},
    {"id": "editor-only", "say": "Show only the editor", "phrases": ["(show|switch to|use) editor only", "editor only", "just editor"], "steps": [{"menu": ["Editor → Show Editor Only"]}]},
    {"id": "font-bigger", "say": "Make the editor font bigger", "phrases": ["(increase|bigger) font size", "(make|make text|make font) (bigger|larger)", "zoom in"], "steps": [{"menu": ["Editor → Font Size → Increase"]}]},
    {"id": "font-smaller", "say": "Make the editor font smaller", "phrases": ["(decrease|smaller) font size", "(make|make text|make font) smaller", "zoom out"], "steps": [{"menu": ["Editor → Font Size → Decrease"]}]},
    {"id": "new-project", "say": "Start a new project", "phrases": ["(new|create|start|make) [new] (project|app)"], "steps": [{"menu": ["File → New → Project..."], "keys": "cmd+shift+n"}]},
    {"id": "new-file", "say": "Open the template chooser for a new file", "phrases": ["(new|create|make|add) [new] (file|swift file|source file)", "new file from template"], "steps": [{"menu": ["File → New → File from Template...", "File → New → File..."]}]},
    {"id": "new-tab", "say": "Open a new tab", "phrases": ["(new|open|another) [new] tab"], "steps": [{"menu": ["File → New → Tab"], "keys": "cmd+t"}]},
    {"id": "save", "say": "Save the current file", "phrases": ["save [file|it|changes|work]"], "steps": [{"menu": ["File → Save"], "keys": "cmd+s"}]},
    {"id": "devices", "say": "Open the Devices and Simulators window", "phrases": ["[open|show] (devices|simulators|devices and simulators) [window|list]", "manage (devices|simulators)"], "steps": [{"menu": ["Window → Devices and Simulators"]}]},
    {"id": "organizer", "say": "Open the Organizer window", "phrases": ["[open|show] organizer [window]", "[open|show] (archives|crash reports|crashes)"], "steps": [{"menu": ["Window → Organizer"]}]},
    {"id": "docs", "say": "Open the developer documentation", "phrases": ["[open|show] [developer|apple] (documentation|docs)"], "steps": [{"menu": ["Window → Developer Documentation"]}]},
    {"id": "settings", "say": "Open Xcode's settings", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Xcode → Settings…", "Xcode → Preferences…"], "keys": "cmd+comma"}]}
  ]
}
