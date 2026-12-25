# bob-master-memory

What Bob Master keeps about the person, and how it uses that.

## r-bmFacts

"Remember that …" and "Forget …" are orders: what the person says there is kept whole, also about the people in their life, and Bob Master answers with what it keeps now (`answerMemory` and `receipt` in `src/bob-master/memory.ts`). "Remember that" by itself means the words before it. What is known already, what is to go, and which fact answers a question about the person, is asked of Jev, and only something new goes to the memory model, which takes seconds. Ask Jev about each fact with the fact inside the question. Told its place in a list, Jev took the one next to it.

Evidence: on 2026-12-24 the user said "Remember that" twice and nothing was kept. In tests the same day a birthday was answered with "No memory changed.", and "Which seat do I like on a plane?" opened a web search. Measured that night with the real Jev on seven facts each: the right ones gave 0.78 or more to forget and the others 0.07 or less · Added 2026-12-25

## r-bmOwn

"The calendar", "my mail" and "my notes" mean the app or the website the person uses for it, never the app of macOS that happens to be called so (`ownApps` in `src/bob-master/core.ts`). The one of macOS counts when it is in front, or when the words name Apple. A kept website, such as Gmail, works the same way. "From there, …", and a request right after "open Gmail", stay in the page or the app in front (`fromThere`).

Evidence: on 2026-12-24 the user, whose calendar is in Outlook, asked for a week "in the calendar", and Bob Master opened the Calendar of macOS · Added 2026-12-25
