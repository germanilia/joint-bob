# bob-master-browser

How Bob Master, the Mac voice and computer-use companion, opens web pages.

## r-bmTab

Bob Master opens a page in the tab it already uses, not in a new tab each time. In Chrome, Edge and Brave it steers the tab in front when that tab shows the same site, shows no page yet, or is the tab Bob Master opened its last page in. A page of the person's on another site is left alone and the page gets a new tab, which is Bob Master's tab from then on (`useFrontTab` in `scripts/bob-master/BrowserTab.swift`). A tab whose address the browser does not give is left alone too. Only the tab in front is looked at, through Accessibility, so no macOS prompt can come up. Safari is left out: its window does not name the page it shows, so a page of the person's would pass for an empty tab.

Evidence: user reported "it keep sopeenin muliptle tabs in browser while it's already opened" and "in chroem it waslays open a new tabg nver uses the samser, this is a wide issue". Safari's missing address was measured on the user's Mac on 2026-12-19 · Added 2026-12-19
