# bob-master-approvals

When Bob Master, the Mac voice and computer-use companion, asks the person first, and how it gets macOS permissions.

## r-bmAsk

Bob Master confirms with the person before any action that sends, deletes or buys. Inside a window that means a control whose name says so or an action the planning model marks as irreversible. It also asks before it replaces a text a field already holds, before Return in a message box, before it presses a place it found only in a picture, before it reads mail and before it runs an Apple shortcut. These approvals are never saved. Every other press, selection and typed text inside a window runs without a question, and so do opening an app or a page, reading, scrolling, a standard Mac action and a menu command the person named themselves, which still asks when its name says it sends, deletes or buys (`Step.asksFirst`, `Step.commits`, `Step.sendsOnReturn` and `Step.macActions` in `scripts/bob-master/Desktop.swift`). On a Mac whose language is not English every press and every Return asks, and so does a menu command or a saved workflow's press whose name is written in another alphabet. A route Bob Master learns keeps the planning model's marks, so a replay asks again (`RouteAction.irreversible` in `scripts/bob-master/Interaction.swift`). On a web page whose address says it places or pays for an order, every press asks, whatever the control is called (`Step.pays(on:)` in `scripts/bob-master/Desktop.swift`). The standard Mac actions are placing, sizing, minimizing or closing the window in front, changing the volume, opening a page of System Settings or a folder, and hiding or quitting an app. Locking, sleep, restart, shutdown and emptying the Trash are not among them, and Bob Master does not do them.

Evidence: user said "we need to have confirtmaotn form the user before any send/delete/buy actoin" and "im not hjere to approve popups". Until 2026-12-19 this rule also asked before every press and every typed text, which made work inside a window a row of questions. The user was told twice that the new flow asks "only before send, delete and buy" in place of that, with the offer to keep the old rule, and asked for the release. Their "ask for permissions before we click any button" is about macOS permissions, see r-bmPerm. The paying-page question came with work inside web pages, which the user asked for with "fill my AliExpress shipping cart, my groceries" · Added 2026-12-18 · Changed 2026-12-19

## r-bmPerm

A request must never raise a macOS permission prompt, and Bob Master must not ask again for access it already has. Show what is missing when Bob Master opens and grant it from Bob → Permissions. Grants must survive a reinstall: keep the pinned signing identity (`~/Applications/.joint-bob-master-signing-identity`) and do not re-sign the app on server-only updates.

Evidence: user reported it "keeps asking permisosins mid turn", "im not hjere to approve popups" and "preferably we don't ask them after each reinstall" · Added 2026-12-18

## r-bmHand

When the person clicks or drags while Bob Master works inside a window, automation pauses until they resume. Moving the pointer or scrolling does not pause it. Bob Master never types a password: at a secure field it waits for the person to sign in, then continues. That holds in a web page too: fields for a password, a card number or a security code are not listed for the model (`AppControl.sensitive` in `scripts/bob-master/Interaction.swift`), and a sign-in form in view makes Bob Master wait.

Evidence: user said "if the user takes the mouse the automaotin shuold pause and wait, also when need to fill password it needs to waitt for the user and hten continue". Narrowed to a click or a drag on 2026-12-19: in the user's own tests a moving pointer paused Bob for 4 to 62 seconds again and again, and the change was put to them twice without objection · Added 2026-12-18 · Changed 2026-12-19
