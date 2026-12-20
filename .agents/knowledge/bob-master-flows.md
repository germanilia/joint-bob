# bob-master-flows

The built-in flows of Bob Master, the Mac voice and computer-use companion: what it does in an app at once, without a model.

## r-bmFlow

Bob Master's built-in flows are one knowledge topic per app in `scripts/bob-master/flows/apps`, listed in the `INDEX.md` there and read by `src/bob-master/app-flows.ts`. Add or change a flow in the app's topic, not in code, and run `test/bob-master-app-flows.test.ts`, which checks every wording of every flow. A flow is a command the app already has: a menu command, a shortcut, text typed into the field a command opens, the app's own link, or a page of a website. No flow sends, deletes or buys, and no flow chooses a command whose title says so. A flow never does worse than no flow: when the app lacks the command at that moment, the request goes on as work in the app's window. A command most apps have, such as a new tab, runs only where the menus of the app in front hold it. Play, pause and skip are the Mac's media keys, the one key press that goes to the whole Mac and not to one app.

Evidence: user asked on 2026-12-20 for "as many possible built in flow … use the kb system we have in joint bob to index them per app … so it will be snappy" · Added 2026-12-20

## r-bmWay

A request that names one way of a switch, such as "mute me", "hide the sidebar" or "turn off shuffle", never presses something that could turn it the other way. Bob Master then uses only a menu command titled for that way, from a step that lists a title for each way, such as "Mute Audio" and "Unmute Audio". A shortcut, a command titled for neither way, and one title that names a way, such as "Always Show Bookmarks Bar", cannot tell the ways apart: such a request is work in the app's window, where Bob Master sees how the switch stands (`wayAsked`, `titledFor` and `build` in `src/bob-master/app-flows.ts`). Only a request that names no way, such as "toggle the sidebar" or "sidebar", turns the switch over. A flow for one way only keeps the words for the other way out of its phrases.

Evidence: the drafted flows pressed one shortcut for "mute me" and "unmute", which unmutes a microphone that is already muted; found in review on 2026-12-20 before release · Added 2026-12-20
