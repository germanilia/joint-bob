# bob-master-memory

What Bob Master keeps about the person, and how it uses that.

## r-bmFacts

"Remember that …" and "Forget …" are orders: what the person says there is kept whole, also about the people in their life, and Bob Master answers with what it keeps now (`answerMemory` and `receipt` in `src/bob-master/memory.ts`). "Remember that" by itself means the words before it. What is known already, what is to go, and which fact answers a question about the person, is asked of Jev, and only something new goes to the memory model, which takes seconds. Ask Jev about each fact with the fact inside the question. Told its place in a list, Jev took the one next to it.

Evidence: on 2026-12-24 the user said "Remember that" twice and nothing was kept. In tests the same day a birthday was answered with "No memory changed.", and "Which seat do I like on a plane?" opened a web search. Measured that night with the real Jev on seven facts each: the right ones gave 0.78 or more to forget and the others 0.07 or less · Added 2026-12-25

## r-bmOwn

"The calendar", "my mail" and "my notes" mean the app or the website the person uses for it, never the app of macOS that happens to be called so (`ownApps` in `src/bob-master/core.ts`). The one of macOS counts when it is in front, or when the words name Apple. A kept website, such as Gmail, works the same way. "From there, …", and a request right after "open Gmail", stay in the page or the app in front (`fromThere`).

Jev says whether a request means such an app (`preferredApp` in `src/bob-master/memory.ts`). At 0.85 the work starts there without the planning model, and at 0.75 where that app is in front already (`defaultHere` in `src/bob-master/driver-questions.ts`): a wrong yes then stays in the app the person is looking at. Do not lower the 0.85 for an app that is not in front. "Remind me to call Dana at five" got 0.85, and "Save this page as a PDF" got 0.80.

Evidence: on 2026-12-24 the user, whose calendar is in Outlook, asked for a week "in the calendar", and Bob Master opened the Calendar of macOS. On 2026-12-26, of 64 made-up requests for the app in front, 40 instead of 32 started without the planning model at 0.75, about two seconds earlier · Added 2026-12-25 · Changed 2026-12-26
