# bob-master-flows

The flows of Bob Master, the Mac voice and computer-use companion: what it does in an app at once, how the words of a request reach a flow, and the flows it learns by itself.

## r-bmFlow

Bob Master's built-in flows are one knowledge topic per app in `scripts/bob-master/flows/apps`, listed in the `INDEX.md` there and read by `src/bob-master/app-flows.ts`. Add or change a flow in the app's topic, not in code, and run `test/bob-master-app-flows.test.ts`, which checks every wording of every flow. A flow is a command the app already has: a menu command, a shortcut, text typed into the field a command opens, the app's own link, or a page of a website. No flow sends, deletes or buys, and no flow chooses a command whose title says so. A flow never does worse than no flow: when the app lacks the command at that moment, the request goes on as work in the app's window. A command most apps have, such as a new tab, runs only where the menus of the app in front hold it. Play, pause and skip are the Mac's media keys, the one key press that goes to the whole Mac and not to one app.

Evidence: user asked on 2026-12-20 for "as many possible built in flow … use the kb system we have in joint bob to index them per app … so it will be snappy" · Added 2026-12-20

## r-bmWay

A request that names one way of a switch, such as "mute me", "hide the sidebar" or "turn off shuffle", never presses something that could turn it the other way. Bob Master then uses only a menu command titled for that way, from a step that lists a title for each way, such as "Mute Audio" and "Unmute Audio". A shortcut, a command titled for neither way, and one title that names a way, such as "Always Show Bookmarks Bar", cannot tell the ways apart: such a request is work in the app's window, where Bob Master sees how the switch stands (`wayAsked`, `titledFor` and `build` in `src/bob-master/app-flows.ts`). Only a request that names no way, such as "toggle the sidebar" or "sidebar", turns the switch over. A flow for one way only keeps the words for the other way out of its phrases.

Evidence: the drafted flows pressed one shortcut for "mute me" and "unmute", which unmutes a microphone that is already muted; found in review on 2026-12-20 before release · Added 2026-12-20

## r-bmWords

The words a flow, a rule or a search takes from a request are read by Jev from what the person said, and by the planning model when Jev is not sure or says the request asks for more. A fixed wording only names the action, never its words (`readWords` in `src/bob-master/core.ts`, `valueQuestions` in `src/bob-master/driver-questions.ts`). Take a run of words only when Jev gave that run a real share itself and it holds, with the runs inside it, most of Jev's choice (`words` in `src/bob-master/driver.ts`): never Jev's first choice alone, and never the longest run Bob offers. A word keeps the signs that belong to it, such as "C++" or "$100" (`spans` in `src/bob-master/driver-questions.ts`). A search inside a plan of several steps is read by Jev when Jev is sure of the whole plan, and otherwise the wording stands: the planning model alone misread 2 of 8 such made-up requests that the wording read right. A flow that takes no words is not the whole of a request that names what to search for, and a flow that only opens a search field is named for that. Nothing that takes words starts while the person may still be speaking. Measure a change to these questions or thresholds on made-up requests with the real Jev before release.

Evidence: user on 2026-12-20: "it will miss a lot of words by using hard coded patterns, maybe the jev+llm is better approach I saw issues here it missed in the search terms"; measured that day, Jev's first choice cut 3 of 20 searches short ("chocolate cake" for "a recipe for chocolate cake") · Added 2026-12-20

## r-bmLearn

Bob Master learns a flow by itself from every completed request it had to work out in a window: the planning model names the job and its values, and code checks them against the request (`learnFlow` in `src/bob-master/flows.ts`). A person's learned flows are kept only on their Mac, encrypted under the node data directory in `bob-master/flows`. Never add them, or anything made from a person's requests, to the repository, a release or another machine. A learned flow holds places for values and not the text that was typed, and it ends before anything that sends, deletes or pays, before text Bob composed, before a control named after a value, and before a press on something listed in the window (a row, a link, a line of text) that the flow's name does not name. Beside work in windows it holds only the app, the menu command or the page that work starts from, and a page address with no word of the request outside a place. These checks are code and do not depend on what the planning model says (`template` in `src/bob-master/flows.ts`). A learned route never does worse than no route: when the window does not match it, the planning model looks at the window.

Evidence: user on 2026-12-20: "Learning new flows should be automatic once new sequence was used, it should paraetized using llm and stored in local file system, users flows will not be added to the repo" · Added 2026-12-20
