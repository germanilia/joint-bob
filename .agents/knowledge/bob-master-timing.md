# bob-master-timing

When Bob Master, the Mac voice and computer-use companion, starts work on a spoken request.

## r-bmEarly

Bob Master starts work as soon as a part of a spoken request is workable, not when the speech ends. Once the person has gone on to a further instruction, the instructions before it start while they keep speaking (`startPart` in `scripts/bob-master/Main.swift`, `goneOn` in `src/bob-master/driver.ts`). Only steps that open or place something start this way (`Step.startsMidSpeech` in `scripts/bob-master/Desktop.swift`). A step that asks first, quits, closes or works inside a window waits for the whole request, which skips what is already done.

Evidence: user said "The work mast start as soon as we have workable instructions and not when the speech ends" · Added 2026-12-19

## r-bmCarry

What the person says while Bob Master works inside an app must not drop that work. The words stop the action at once and are then added to the request: Bob Master goes back to the same app with the earlier request and the new words together, told what it already did there (`StoppedWork` in `scripts/bob-master/Main.swift`). Only "stop", a "no" or "wait", or a complete command of its own ends the work, and a sound that asks for nothing lets it go on as it was.

Evidence: on 2026-12-19 the user asked for an email in Outlook and added an instruction while Bob Master was working. The new words cancelled the task and its context was lost, which they reported as "the writing email not working". They want a conversation to "act like a phone line it should always listen and let me intruupt the acotins" · Added 2026-12-19
