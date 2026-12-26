---
name: bob-master-learning
description: Bob Master learns apps and websites by itself, and nobody writes notes or flows for one more app by hand.
---

# bob-master-learning

What Bob Master finds out about an app or a website, and how it uses that.

## r-bmSelf

Do not write a topic, a hint or a flow for one more app or website, and do not ask the user which app to do next. Bob Master learns them itself: by doing, whenever somebody asks for something there, and on request. Work on the way it learns, which every app and website shares. The topics in `scripts/bob-master/flows/apps` stay, and a wrong command in one of them is still corrected.

Evidence: user on 2026-12-26: "I want it to be able to learn apps on his own, not that you teach it every app it's not possible, it should have a learning mode and it will either learn by being asked to operate a new app and just remember from doing, and it should be possible to select an app and ask bob to learn it from the settings", and later that day: "Learning should apply to websites as well". That day 43 of the 68 apps on the user's Mac had no topic · Added 2026-12-26

## r-bmNotes

After a request that took three looks at a window or more, or in which an action did nothing, the planning model notes what the run showed about how the place works (`learnPlace` in `src/bob-master/places.ts`): in an app, on a website and in a window Bob only sees. The notes closest to the goal go with every decision there. They hold nothing of the person. The model never hears what was typed or what was listed in the window, code refuses a note with a typed text or a name of the request, and Jev refuses one that names something of one person (`forEverybody`) or was so only at that moment (`lasting`), such as a command that was greyed out. Notes stay on the Mac, encrypted, like learned flows (r-bmLearn), and the person can remove them in Settings.

Measure a change to these questions with the real models on made-up notes, right and wrong ones, and what notes bring on a made-up app: a small program that says what each press brings into the window. That needs no screen. Give such an app names a person could guess at. An export called "Hand Over…" measures nothing.

Evidence: measured on 2026-12-26 with the user's models. One note took turning on the spell check in a made-up app from 14 looks and 15.2 s to 5 looks and 5.0 s. In a made-up boat shop two of three searches missed "used" without the note, and neither of two did with it. Of 56 made-up notes the check refused 25 of the 26 personal ones and none of the other 30. Asked instead whether a note is about the place alone, it let "Press the name of a contact, such as Dana Levi" through · Added 2026-12-26

## r-bmMenus

A decision in an app gets every command of its menus, one line for each menu, and the model names the command instead of opening one menu after the other (`withCommands` in `src/bob-master/menus.ts`, `reach` in `scripts/bob-master/Interaction.swift`). The lists an app keeps in its menus, such as recent documents, windows and history, are left out (`Desktop.commands`): they are the person's, and long.

A short request can be one of those commands, in any app. Jev chooses among all of them in one question of at most 254 commands, and a second question asks whether the command does all of the request (`menuCommandFor` in `src/bob-master/driver.ts`). That stands beside the standard actions, and where both fit another question says whether they are the same. A command that opens a box is the first action of the work in that box. Reading a menu can fail once and work right after, so Bob Master asks again. Measure a change on made-up requests against the menus of real apps, and count apart what did something wrong and what did nothing.

Evidence: measured on 2026-12-26 in a made-up notes app whose export is in the Note menu: with one menu at a time 1 of 5 jobs got done, and with every command in view 4 of 5. Reading the menus of 20 running apps took under 70 ms in 15 of them and 262 ms at most, and the picture of the window is taken in that time anyway. Of 223 made-up requests that one command of 382 does, 194 got it, in half a second, and 2 got something wrong · Added 2026-12-26
