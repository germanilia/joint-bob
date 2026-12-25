# bob-master-drawing

How Bob Master draws over the screen, and which words are about the drawing.

## r-bmPen

Drawings are asked for in words that are read by rule (`drawingCommand` in `src/bob-master/drawing-commands.ts`) and made by a quick text model that writes one part per line. Each part appears as soon as its line is complete (`askLines` in `src/bob-master/providers.ts`). A realtime model gives its answer only as a whole, so it draws nothing before the end: a text model on the same key draws instead (`writers`). Ask two of them at the same moment, further ones 0.9 s later, and take the first that begins. One alone keeps silent for 2 to 10 s in about every other call. For lines that are to follow something in a picture, the more exact model goes first. The request is over as soon as the drawing has begun, so the person can go on speaking and drawing beside other work.

Where to draw, as in "on my desktop", is no part of what to draw: the same drawing asked for twice got a caption nobody wanted. What began with the first words gives way to the drawing for all of them, also after a word the recognizer corrected, and goes away when the words are for an app after all ("draw a line", and then "under the total in this sheet").

The panel lies above all windows and takes no clicks (`Drawing.swift`). For something that is to be seen on the screen, the model gets a picture of it and answers with places in it. Do not offer it a way to say that something is missing: it then said so of clouds that were there.

Evidence: on 2026-12-24 the user showed a video in which another assistant draws on the desktop two seconds after the words and said it should work like that. Measured on 2026-12-25: one model alone took more than 2 s to begin in 7 of 14 calls, the first of two in 1 of 16, with 0.7 s in the middle. In a live talk with recorded speech the first lines came 1.9 to 2.5 s after the last word, about 1 s of it until the line to OpenAI brings that word · Added 2026-12-25

## r-bmOnto

"Erase the sun" goes by the names of the parts, so every part has one that begins with the thing it belongs to. Whether other words, such as "add a sun", are about the drawing that came last is asked of Jev together with what the drawing shows (`shows` in `src/bob-master/drawing-commands.ts`, `ontoIt` in `src/bob-master/core.ts`), and not with the last request.

Evidence: in a live talk on 2026-12-25 "Add a sun" after "Make the boat bigger" went into the document in front. Measured with the real Jev: next to that request alone 7 of 22 additions were taken for something else, and with the parts of the drawing all 26 were right (0.63 or more, 25 other requests 0.57 or less) · Added 2026-12-25
