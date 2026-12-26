# bob-master-dictation

How Bob Master writes down what a person dictates, while they are still speaking.

## r-bmDictate

Words to be written down go into the message without a planning model and while the person speaks: the subject, the text, the title, the place and an address (`dictation` in `src/bob-master/dictation.ts`, `dictates` in `src/bob-master/core.ts`). Read what the person has said so far as one stream and never wait for the end of a phrase. The line to OpenAI brings a whole email with pauses under about 1.2 s as one phrase, brings its words 0.7 to 1.5 s behind the voice, gives a mark such as "." with the next words, and leaves the last mark out. The Mac's own recognizer closes a phrase after about a second and rewrites it until then. So every reading gives the whole text so far, and the Mac app changes what it wrote into what stands there now (`dictated` in `scripts/bob-master/Dictation.swift`).

The helper says how many steps are certain while the person speaks on (`ready`), because only it knows whether a further word can still change one. A subject is over when words follow it, and a text counts from the fourth word. An order after the text waits for the rest: with the line to OpenAI a voice rests only after 1.3 s, and "minimize" is read before "Safari" arrives. A sentence that can be for Bob Master or for the text goes to Jev (`nextWordsQuestion`), once for each sentence. The rules alone must leave it out: "Now go" typed into a letter cannot be taken back.

What is said before the dictated words is planned by the rules and Jev alone, because it only opens the message. Where that takes the planning model, the model gets the request as a whole. In "put the invoices of May into one email to robin@boats.example" the address was read as a field to fill in, and it was to be entered before there was any message.

Evidence: on 2026-12-24 the user showed a video in which another assistant writes a dictated email about a second behind the voice, and said "In the above YouTube is a good demonstrate of how it should work". Measured that night with recorded speech on both recognizers, and with the real Jev on made-up sentences: 40 of 42 next sentences of a text gave 0.54 or more, 46 wishes for the text or the Mac 0.48 or less. Of the first three words only, one wish of 34 passed 0.7, and of the first five none · Added 2026-12-25

## r-bmPageText

Each kind of field takes text in its own way, and what an app answers about it does not say whether it worked. A field in a web page has an `AXDOMIdentifier` in every browser and in apps built on one. There, setting the selected text always reports success and shows nothing. WebKit takes text through `AXTextOperation` within some milliseconds and tells the page about it like typing. Chromium has no such way, so an editor there gets key events, 20 characters each, which arrive a moment later: wait until the whole new text stands in the field (`takesText`, `enter` and `replace` in `scripts/bob-master/Interaction.swift`, `type` in `scripts/bob-master/Dictation.swift`). An empty editor of a page reports one line break, and no caret goes behind the last one. For the field to write in, read only the parts of the page that can be one (`pageFields`), and stop once the open message is through: a whole mail page takes one to two seconds to read.

Evidence: on 2026-12-25 dictated words into a web mail page came 1.5 to 3.3 s late, and in one browser not at all. Measured the same day in Safari and Chrome with a plain field, a text box and an editor. Afterwards the first field took 0.05 to 0.13 s and each phrase 0.01 s in Safari and 0.1 s in Chrome, and both emails stood in the page as they were said · Added 2026-12-25

## r-bmNewMessage

A dictated text belongs in the message that opens for it. After a step that opens one, wait until a window or an editor that was not there before is in front (`opensOver` and `inFront` in `scripts/bob-master/Dictation.swift`), and write nothing into the one that was. What takes no window, such as the volume or the place of another app, is done before the lookup of a recipient by name, which takes seconds. "Send an email to …" with a dictated text opens it and leaves it: it goes out when the person says so.

Evidence: a window test in which the new message appears late wrote the subject into the old one until the wait was there · Added 2026-12-25
