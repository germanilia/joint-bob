# bob-master-browser

How Bob Master, the Mac voice and computer-use companion, opens web pages.

## r-bmTab

Bob Master opens a page in the tab it already uses, not in a new tab each time. In Chrome, Edge, Brave and Safari it steers the tab in front when that tab shows the same site, shows no page yet, or is the tab Bob Master opened its last page in. A page of the person's on another site is left alone and the page gets a new tab, which is Bob Master's tab from then on (`useFrontTab` in `scripts/bob-master/BrowserTab.swift`). A tab whose address the browser does not give is left alone too. Only the tab in front is looked at, through Accessibility, so no macOS prompt can come up. Safari's window does not name the page it shows: the address is read from the page itself, and a window with no page and an empty address field is the start page (`shownAddress`).

Evidence: user reported "it keep sopeenin muliptle tabs in browser while it's already opened" and "in chroem it waslays open a new tabg nver uses the samser, this is a wide issue". Safari was left out at first because its window gives no address. The user browses in Safari and reported on 2026-12-19 that a search on AliExpress "opened a new tab"; reading the address from the page and steering through the address field were then measured on the user's Mac in a private Safari window · Added 2026-12-19 · Changed 2026-12-19

## r-bmShort

A page that shows fewer results than the person asked for, or no view count or age for some of them, still gives what it has: Bob Master takes the links that fit, says how many it found, and leaves the cell of a missing count empty (`selectLinks`, `counted` and `writeTable` in `scripts/bob-master/BrowserPage.swift`, `missing` in `scripts/bob-master/Main.swift`). A ranking by views takes only links with a count, and a list by date only links with an age. Only a page with none of them ends the request. On YouTube more of the page is loaded first.

Evidence: requests in the user's records ended with "Verified 5 of 10 requested links. No file saved", and one link without a count took the view counts out of the whole table; the user on 2026-12-22 about the links copied to Excel: they did not have "the view counter like I asked" · Added 2026-12-23

## r-bmCopies

Only a copy of a browser that the person can see counts. Agents and test suites on the same Mac run Chromes without a window, under the same app identifier, and macOS may hand an address to such a copy or list it first (`seen` and `bringForward` in `scripts/bob-master/Desktop.swift`). Look an app up through these and never through the first running app with its identifier. Do not refuse a request because several copies run, and never stop such a copy: it belongs to someone else's work.

Evidence: on 2026-12-23 the user's requests all failed ("it just completly failed", "it didnt work at all") because hidden Chromes of other agents' tests were counted as windows of theirs · Added 2026-12-24

## r-bmOnePage

A request that one page answers opens that page at once, without the planning model and without work in the page: a question about the world is a Google search (`looksUp` in `src/bob-master/driver.ts`), videos are a YouTube search, places a search on Google Maps, and "open SITE and find X" is that site's search (`searchThere` in `src/bob-master/core.ts`). Jev says whether the request is such a search and which words it is for, and whether the person asks for more, which is then work in that page. An app's own search is only for what that app holds: "search for red shoes" with Calendar in front is a search of the web. A question about this Mac, the app in front or what is on the screen is not a look-up.

Evidence: on 2026-12-23 a request for the top videos about something lost its topic, and a plain search took the slow way through the planning model. Measured with the real Jev on 2026-12-24: 186 of 200 look-ups and other requests were told apart as wanted, and all 34 requests to search a site were read right. Nine of eleven comparisons of what two shops have counted as a look-up, and Bob opened one of the shops only, until the question named them: none did after that, and the look-ups stayed as they were (83 of 87, 84 before) · Added 2026-12-24
