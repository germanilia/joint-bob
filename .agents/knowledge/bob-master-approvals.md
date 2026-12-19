# bob-master-approvals

When Bob Master, the Mac voice and computer-use companion, asks the person first, and how it gets macOS permissions.

## r-bmAsk

Bob Master confirms with the person before any action that sends, deletes or buys, and before it presses a control or types. These approvals are never saved. Only opening an app or a page, reading, scrolling, a standard Mac action and a menu command the person named themselves may run without a question, and such a menu command still asks when its name says it sends, deletes or buys (`Step.asksFirst`, `Step.macActions` and `Step.commits` in `scripts/bob-master/Desktop.swift`). The standard Mac actions are placing, sizing, minimizing or closing the window in front, changing the volume, opening a page of System Settings or a folder, and hiding or quitting an app. Locking, sleep, restart, shutdown and emptying the Trash are not among them, and Bob Master does not do them.

Evidence: user said "we need to have confirtmaotn form the user before any send/delete/buy actoin" and "we need to ask for permissions before we click any button"; for the standard Mac actions the user asked that "the code will execute it" · Added 2026-12-18 · Changed 2026-12-19

## r-bmPerm

A request must never raise a macOS permission prompt, and Bob Master must not ask again for access it already has. Show what is missing when Bob Master opens and grant it from Bob → Permissions. Grants must survive a reinstall: keep the pinned signing identity (`~/Applications/.joint-bob-master-signing-identity`) and do not re-sign the app on server-only updates.

Evidence: user reported it "keeps asking permisosins mid turn", "im not hjere to approve popups" and "preferably we don't ask them after each reinstall" · Added 2026-12-18

## r-bmHand

When the person takes the mouse while Bob Master works inside a window, automation pauses until they resume. Bob Master never types a password: at a secure field it waits for the person to sign in, then continues.

Evidence: user said "if the user takes the mouse the automaotin shuold pause and wait, also when need to fill password it needs to waitt for the user and hten continue" · Added 2026-12-18
