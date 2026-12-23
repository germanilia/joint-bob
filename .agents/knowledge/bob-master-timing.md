# bob-master-timing

When Bob Master, the Mac voice and computer-use companion, starts work on a spoken request.

## r-bmEarly

Bob Master starts work as soon as a part of a spoken request is workable, not when the speech ends. Once the person has gone on to a further instruction, the instructions before it start while they keep speaking (`startPart` in `scripts/bob-master/Main.swift`, `goneOn` in `src/bob-master/driver.ts`). Only steps that open or place something start this way (`Step.startsMidSpeech` in `scripts/bob-master/Desktop.swift`). A step that asks first, quits, closes or works inside a window waits for the whole request, which skips what is already done.

Evidence: user said "The work mast start as soon as we have workable instructions and not when the speech ends" · Added 2026-12-19

## r-bmCarry

What the person says while Bob Master works inside an app must not drop that work. The words stop the action at once and are then added to the request: Bob Master goes back to the same app with the earlier request and the new words together, told what it already did there (`StoppedWork` in `scripts/bob-master/Main.swift`). Only "stop", a "no" or "wait", or a complete command of its own ends the work, and a sound that asks for nothing lets it go on as it was.

Evidence: on 2026-12-19 the user asked for an email in Outlook and added an instruction while Bob Master was working. The new words cancelled the task and its context was lost, which they reported as "the writing email not working". They want a conversation to "act like a phone line it should always listen and let me intruupt the acotins" · Added 2026-12-19

## r-bmContext

Bob Master keeps the conversation between requests. A request that failed stays in it with what Bob Master had done and why it stopped (`recall` in `scripts/bob-master/Main.swift`). Words that correct or continue the request before them are no command of their own: Jev says whether they lean on it (`leansOn` in `src/bob-master/driver.ts`, the `follows` question in `src/bob-master/driver-questions.ts`), and Bob Master then works on that request and the new words as one, in the app or on the page the request was about (`whole` in `resolveMasterRequest`, `src/bob-master/core.ts`). The steps of reading the words alone wait for Jev's answer, so a correction starts no web search.

Evidence: on 2026-12-19 the user asked for an email in Outlook, then said the name was misspelled and to try just the first name: Bob Master searched the web and opened tabs. They reported "I was unable to write an email, I treid very hard … like it doesn't have a context to the conversaotin, it opened a new tab". Read alone, the real planning model put a corrected name into the app's own search; given the request and the words together it set the recipient field · Added 2026-12-19

## r-bmAgain

A planning model that gives no usable answer is asked once more, on a new connection: when it was silent for eight seconds, when the line dropped, when the answer was cut short (`askTwice` and `Unanswered` in `src/bob-master/output.ts`), or when Bob Master cannot carry out its plan, which it is then told in words it can act on (`Refused` in `src/bob-master/core.ts`). Measure silence, never the whole time: an answer on its way brings something all the time, and a limit on the whole time cuts off long ones. Never ask again once a step of the first answer has run or the person has stopped. The decision model gets four seconds in a window, and an outage counts as unsure. The helper sets Joint Bob's network defaults before its first connection (`configureNetworkDefaults` in `src/bob-master/cli.ts`): Node by itself gives each address of a model 250 ms to connect, so on a slow network every model seems to be down.

Evidence: a plan stalled for 20.5 s on 2026-12-22 and the request failed, and two plans were refused without a second try. The slowest whole answers of the planning model in the user's records took under eight seconds. On a network with a ping of 325 ms, half of all new connections to both models failed with Node's own limit and none with Joint Bob's · Added 2026-12-23
