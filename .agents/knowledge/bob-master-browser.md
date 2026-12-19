# bob-master-browser

How Bob Master, the Mac voice and computer-use companion, opens web pages.

## r-bmTab

Bob Master opens a page in the tab it already uses, not in a new tab each time. In Chrome, Edge, Brave and Safari it steers the tab in front when that tab shows the same site, shows no page yet, or is the tab Bob Master opened its last page in. A page of the person's on another site is left alone and the page gets a new tab, which is Bob Master's tab from then on (`useFrontTab` in `scripts/bob-master/BrowserTab.swift`). A tab whose address the browser does not give is left alone too. Only the tab in front is looked at, through Accessibility, so no macOS prompt can come up. Safari's window does not name the page it shows: the address is read from the page itself, and a window with no page and an empty address field is the start page (`shownAddress`).

Evidence: user reported "it keep sopeenin muliptle tabs in browser while it's already opened" and "in chroem it waslays open a new tabg nver uses the samser, this is a wide issue". Safari was left out at first because its window gives no address. The user browses in Safari and reported on 2026-12-19 that a search on AliExpress "opened a new tab"; reading the address from the page and steering through the address field were then measured on the user's Mac in a private Safari window · Added 2026-12-19 · Changed 2026-12-19
