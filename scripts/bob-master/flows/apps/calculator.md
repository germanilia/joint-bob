---
name: calculator
description: Calculator — basic, scientific and programmer modes, converter, RPN mode, math notes, paper tape and history
---

{
  "app": "Calculator",
  "ids": ["com.apple.calculator"],
  "flows": [
    {"id": "basic", "say": "Switch to the basic calculator", "phrases": ["(switch|change|go) to basic [mode]", "basic"], "steps": [{"menu": ["View → Basic"], "keys": "cmd+1"}]},
    {"id": "scientific", "say": "Switch to the scientific calculator", "phrases": ["(switch|change|go) to scientific [mode]", "scientific [mode]", "(show|open|use) scientific [mode]"], "steps": [{"menu": ["View → Scientific"], "keys": "cmd+2"}]},
    {"id": "programmer", "say": "Switch to the programmer calculator", "phrases": ["(switch|change|go) to programmer [mode]", "programmer [mode]", "(show|open|use) programmer [mode]"], "steps": [{"menu": ["View → Programmer"], "keys": "cmd+3"}]},
    {"id": "convert", "say": "Open the unit and currency converter", "phrases": ["(show|open|use|start) (converter|conversion|unit converter|currency converter)", "convert [units|currency]", "(converter|conversion)"], "steps": [{"menu": ["View → Convert"], "keys": "opt+cmd+c"}]},
    {"id": "rpn", "say": "Turn RPN mode on or off", "phrases": ["(turn on|turn off|toggle|switch|enable|disable|use) rpn [mode]", "rpn [mode]", "reverse polish [notation|mode]"], "steps": [{"menu": ["View → RPN Mode"], "keys": "cmd+r"}]},
    {"id": "math-notes", "say": "Open Math Notes", "phrases": ["(show|open|use|start) math notes", "math notes"], "steps": [{"menu": ["View → Math Notes"], "keys": "opt+cmd+m"}]},
    {"id": "history", "say": "Show the calculation history", "phrases": ["(show|open|see|view|hide|close) [calculation] history", "history"], "steps": [{"menu": ["View → Show History", "View → Hide History"], "keys": "ctrl+cmd+s"}]},
    {"id": "paper-tape", "say": "Show the paper tape", "phrases": ["(show|open|see|view|hide|close) paper tape", "paper tape"], "steps": [{"menu": ["Window → Show Paper Tape", "Window → Hide Paper Tape"], "keys": "cmd+t"}]},
    {"id": "full-screen", "say": "Enter or leave full screen", "phrases": ["(enter|go|exit|leave|toggle|start|stop) [in|into|out of|from] full screen [mode]", "full screen", "fullscreen"], "steps": [{"menu": ["View → Enter Full Screen", "View → Exit Full Screen"], "keys": "ctrl+cmd+f"}]}
  ]
}
