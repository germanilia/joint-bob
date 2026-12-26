# bob-master-engineering

How changes to Bob Master, the Mac voice and computer-use companion, are made and checked.

## r-bmGeneric

Fix a failure of Bob Master in the layer every app and every website shares: how a window or a page is read, how menus are opened, how text is entered and read back, what the planning model and the decision model are told, and how flows are learned and reused. Never add a branch for one app or one site to make a test pass. Find what that app showed about the shared layer and fix that: Gmail's new-message box stood at the end of a long page, so every page's open dialog is now read first. What is particular to an app is a flow in its topic file (`scripts/bob-master/flows/apps`), never code.

Evidence: user on 2026-12-20: "it's very important ot make the fixes focused and generci so other flowas and new apps will benifit from them", and earlier: "don't over fit we need more genral soultoin peopel speaj in different ways" · Added 2026-12-20

## r-bmLive

Before a Bob Master release, run what changed in the real apps on a Mac, end to end, the way a person asks for it, and read back in the app what Bob did. Unit tests and the Mac fixture do not show what real apps do: a menu inside a menu, a window that goes on filling for seconds, a page of three thousand elements, an editor that adds a line break. The live test (`test/bob-master-live`, described in `TESTING.md`) runs a test copy of the app signed with the pinned identity, so no macOS prompt comes up, with pictures off, a made-up recipient, and "no" as the answer to every question about sending, deleting or buying. Say first what a run will touch, run only while the person is away from the Mac, and say afterwards what it left behind. Speak the requests, with the timing of real speech (`recording` steps, with `"recognizer": "on-device"`), and start with the person's own latest requests in new words: typed requests skip the recognizer and everything Bob Master does while they speak.

Evidence: user on 2026-12-20: "I need you to run actuall tests, I don't want to keep finding the bugs, you need to do actual tests which will find actual issues". The live runs that day found defects in every chain they ran (a mail in Outlook, a calendar entry, a mail in Gmail) that 250 passing unit tests had not shown. On 2026-12-23 a release that had passed typed live runs failed with the user's first two spoken requests · Added 2026-12-20 · Changed 2026-12-24

## r-bmActual

When asked to test Bob Master's workflows, use the actual feature with the configured live models. If a provider is out of credits or the session cannot run the feature, report that limit. Never substitute manual browser actions or scripted planner answers for a requested live run. Measure speed on Bob's own run.

Evidence: the user saw slow manual flight and AliExpress searches and asked for the actual feature with restored credits, with no further workarounds · Added 2026-12-20

## r-bmReopen

An update replaces the release under a running Bob Master, which goes on with the old one until it is opened again and fails with every request once the files of that release are gone. The server opens it again from the new release by itself (`reopenOutdatedMaster` in `scripts/bob-master/launch.mjs`), only once it is out of use: the companion keeps its helper through a call, a request, a question and words not sent yet (`inUse` in `scripts/bob-master/Main.swift`), so a companion without a helper has nothing to do. Its window shows only if it was open. After a release, check that `bob-master-shortcuts.json` in the node data directory names the new release.

Evidence: on 2026-12-23 the user's Bob Master still ran from 2.393.0 while the node was on 2.393.4, so fixes the user had asked for were released and not in use · Added 2026-12-23

## r-bmOldSwift

GitHub builds the Mac app with an older Swift compiler than the Xcode on this Mac. Before a push that changes a Swift file, type-check all of them with the compiler of the Command Line Tools as well, which fails where GitHub's does: in `scripts/bob-master`, `DEVELOPER_DIR=/Library/Developer/CommandLineTools xcrun swiftc -swift-version 5 -target arm64-apple-macos13.0 -parse-as-library -typecheck` with the files of `swift` in `launch.mjs`. It takes ten seconds. A list of several optional parts with closures inside is what it gives up on: name the type of the list (`let what: [String?] = …`) and take the longest part out into a line of its own.

Evidence: on 2026-12-26 the build of 2.420.0 failed on GitHub with "the compiler is unable to type-check this expression in reasonable time", for a list this Mac's Xcode took, so the version was on main and never came out. Swift 6.3.3 of the Command Line Tools gave the same error in 26 seconds · Added 2026-12-26
