# Joint Bob navigation implementation plan

Use the executing-plans skill for the approved inline work.

**Goal**
Give Bob Master direct access to the places, lookup and current activity available to the signed-in Joint Bob user.

**Architecture**
The planner recognizes Joint Bob requests before app launch. Swift hands a bounded navigation request to the web client in a URL fragment. The signed-in page resolves it against its existing navigation, search, settings, team hub and live data.

**Tech stack**
TypeScript, Swift, browser modules and the repository's Node and Chrome fixtures.

**Spec**
The approved scope covers projects, conversations, Teams, Inbox, automations, settings and live status. Use the existing commands and current permissions. Keep changes under human control.

## Global constraints

No credentials in links, no arbitrary selectors or commands, no automatic mutation, no guess between matches. Use the installed browser only in the project's isolated test harness.

## Review focus

- Ambiguous names should present a choice.
- Restricted tabs must stay restricted.
- Search text with Unicode and reserved characters must survive a round trip.
- A malformed fragment must never dispatch an action.
- Stale or missing results must not silently pick an unrelated target.

## Tasks

- [x] Add failing planner cases to test/bob-master-navigation.test.ts for the 24 wording variations, other apps, mutation attempts and targeted navigation. Extend src/bob-master/core.ts and the Mac URL builder in scripts/bob-master/Desktop.swift. Verify with the focused tests and Swift self-test.
- [x] Add a failing test/ui/ui-bob-master-navigation.test.ts journey. Consume the fragment in public/app/state.js and auth.js. In public/app/bob-master-navigation.js resolve allowed destinations and return live matches through existing UI controls. Test missing, ambiguous, restricted and special-character requests.
- [x] Verify using npm run build, the focused Bob Master and UI tests, and the release checks. Document supported actions and limits in README.md. Integrate only the reviewed paths as one worktree commit.
