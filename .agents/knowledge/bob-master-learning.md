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

## r-bmRooms

Many controls are in view only once something was opened. Bob Master keeps what a tab, a panel, a menu or a box holds together with the way there (`src/bob-master/rooms.ts`, in the encrypted file of the place). Every request adds to it, and a tour (r-bmTour) fills it at once. The planning model gets these places beside the commands of the menus, and so does the first question to Jev (`menuCommandFor`). Bob then goes there by itself (`walk` in `scripts/bob-master/Tour.swift`): it opens what leads there and presses a button, a tab or a menu at the end. A field, a box to tick, and what does something for good only come into view. A place that was not there three times is forgotten. What is chosen in a box counts only once its OK is pressed: `go` leaves a box with an OK and a Cancel to the work in the window.

Keep only what the app has of its own. A label with a number of two digits or the ending of a file, a long list of choices, and a button that only closes its box stay out (`worthKeeping`).

Evidence: measured on 2026-12-26 with the user's models in a made-up layout app. Six everyday jobs took 29 looks and 33.9 s, and 4 of them got done. After a tour they took 13 looks and 18.3 s, and 5 got done. Of 80 made-up requests in three made-up apps Jev chose the right place or command for 77 and a wrong one for none · Added 2026-12-26

## r-bmTour

"Learn this app" is a tour: Bob opens one panel, tab, menu and box after the other, keeps what each holds, and closes it (`src/bob-master/tour.ts`, `scripts/bob-master/Tour.swift`). Only Jev is asked. Do not go back to letting Bob practise made-up jobs: that took the planning model and minutes, and the next requests were no better for it.

On a tour Bob types nothing and presses nothing that asks first or does something for good. It puts things into a new, empty document of its own only. That one counts as its own only while it is an ordinary window and the main window of the app: a panel or a box over the person's document takes the front, and the commands of the menus still go into the document. However a tour ends, by a click, by Stop or by an error, Bob closes what it opened.

A command of the menus is chosen only when no box lies over the window (`visit` in `tour.ts`). While one does, the app takes the command and does nothing, or gets stuck. A window with a button such as "Open" or "Create" (`takesFile`) is for choosing one of the person's files or a template: Bob closes it at once and keeps nothing of it. What uses the camera, the microphone or a phone (`usesDevice`) is not pressed either. A view that comes in the place of Bob's document, such as a slide show, is left with Escape (`carryOut` in `Tour.swift`).

A tour chooses commands of the app alone (`isOfApp`). macOS puts its own into the menus of every app: the services, “Show All”, and the boxes with the person's passwords and contacts. They are told by the place in the app's own menu or by an action that begins with an underscore, in every language. The help menu opens web pages. A command with a check mark is on already, and one that got its mark from the tour is chosen once more at the end. An app that keeps passwords gets no tour (`keepsPasswords`).

Whether a press only opens something is one question for each control (`mayOpen`), and one for the whole row where several stand side by side: alone, "Dark" and "Small" pass for tabs. Measure a change on made-up controls and rows of both kinds. In a test, a made-up app gives states and the order of its controls exactly as the Mac app does: "1" for the tab that is on, and the menus and the other windows first. Two faults hid behind "on" and a window that came first.

Evidence: user on 2026-12-26: "it should be possible to select an app and ask bob to learn it from the settings". Measured that day, eight practised jobs left the next six at 40 looks and 4 of 6 done, against 37 to 43 looks and 4 or 5 done without them. In the window test the first tour put its table into the person's document. The first live one, of Digital Color Meter on 2026-12-27, chose “Show All” and “Services Settings…”, and the second opened System Settings. One of Grapher chose four commands while a box was open: none of them did anything, and Grapher no longer closed the empty document, not even by its own menu. With the box closed first the tour kept 113 controls behind 28 panels, and the document was gone. In PowerPoint the reading view took the place of the document and the tour ended there, and "Open" in the start window went for a shared file; "Cameo" put the picture of the camera into a slide. After that a whole tour kept 728 controls behind 72 panels in 106 s · Added 2026-12-26
