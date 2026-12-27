# Bob Master learns apps and websites by itself

Date: 2026-12-26
Status: approved in chat on 2026-12-26. Step 1 is released with 2.420.0.

## Why

Bob Master knows 52 apps and 68 websites because agents wrote a topic for each of them. That cannot go on: on the user's Mac 43 of 68 apps have none. The user wants Bob Master to learn an app by being asked to work in it and remembering, and to have a learning mode for an app or a website chosen in Settings. People should also be able to make flows of their own and to share what their Bob Master knows.

Until now Bob Master kept the row of controls a finished request went through (`src/bob-master/flows.ts`). It kept nothing of what it found out on the way and nothing from windows it only sees in a picture, and nobody could look at it, remove it or pass it on.

## What the user decided

1. No topic is written by hand for an app any more. Bob writes its own.
2. Two ways in: by doing, whenever somebody asks for something in an app or on a website, and on request.
3. Both apps and websites.
4. People can make flows of their own, and export and import what Bob knows.

## What was proposed and accepted

- While it practises, Bob never sends, deletes, buys, prints or saves over anything. It stops when the person uses the mouse.
- An app is practised in a new, empty document. In an app that has none, such as a messenger, Bob only reads the menus and looks.
- On a website Bob only opens pages, searches, filters and sorts. It never signs in, sends a form, posts, buys or changes an account.
- Notes tell how an app or a website works, never what it showed about the person.
- An export holds no texts and no names. An import shows what is in it before Bob uses it.
- Everything learned can be seen and removed in Settings.

## Parts

**1. What Bob knows about a place.** A place is an app, by its identifier, or a website, by its host. One encrypted file for each place under the node data directory (`bob-master/places`) holds `notes`: single sentences about how the place works ("The layer height is in the Quality tab. A number there counts only after Return."). Step 2 adds `rooms`: what a tab, a panel, a menu or a box holds, with the way there. The flows with a way through a window stay in `bob-master/flows`.

**2. Learning by doing.** The Mac app reports what was done in a window with what came of each action, also when it failed. After the request, in the background, the planning model writes at most four notes about it. Code keeps only notes that rest on something Bob did, hold nothing the person said or Bob typed, and are not known yet. The decision model refuses a note that names something of one person. A note that a later run contradicts goes.

**3. Using it.** Each decision in a window gets the notes about that place that are closest to the goal, in ordinary windows, in windows Bob works in by picture, and on web pages. What the window shows counts more than a note. A decision in an app also gets every command of its menus. That helps in an app Bob knows nothing about: in a made-up one 4 of 5 jobs got done with it, and 1 of 5 when the model had to open one menu after the other.

**4. Learn on request.** "Learn this app" in Settings, or said to Bob. The first plan was to let Bob practise everyday jobs and to have the planning model name the commands. Both were measured on 2026-12-26 and dropped: eight practised jobs left the next requests as slow as before, and the decision model picks a command from the menus without prepared wordings. What a model lacks in an app it does not know is where the controls are that are out of view.
- So Bob takes a tour: it opens one panel, tab, menu and box after the other, keeps what each holds, and closes it. In an app with documents that happens in a new, empty one of its own, with a table, a shape and the like put into it, because many panels show a thing's settings only while one is selected.
- Only the decision model is asked: what a press does, which buttons side by side are tabs, which command makes an empty document. A tour of a small app takes seconds and no planning model.
- The places are offered beside the commands of the menus, to the decision model for a whole request and to the planning model for each step, and Bob goes there by itself.
- What asks for a permission in ordinary work is not pressed on a tour.
- Websites follow in a step of their own.

**5. Settings.** A list of places with what Bob knows there, removal of single things and of a whole place. With step 2 a button to learn a place and its progress, with step 3 own flows in plain words, export and import.

## Order

1. Notes by doing, their use, and the list in Settings.
2. Learning on request: apps first, then websites.
3. Own flows, export and import.

Each step is released by itself.

## Not part of it

- No demonstration mode in which Bob watches the person.
- No sync of what was learned between machines. A file is the way to share.
- No reading of manuals on the web.

## How it is checked

- Real models on made-up apps and websites, without the screen: what is noted, whether anything private is, and how many decisions a job takes with and without notes.
- Real apps nobody wrote a topic for, before and after learning: how many of the same requests succeed, and how long they take.
- Requests in places Bob has learned must not get slower than before.
