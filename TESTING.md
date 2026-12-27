# Testing

Every feature ships with tests that would fail if the feature broke. This file
describes the infrastructure available and how to use it.

## Commands

```bash
npm test          # full suite; no browser needed
npm run test:ci   # release gate: health smoke and selected upgrade fixtures
npm run test:ui   # browser journey against a seeded node (needs Chrome)
npm run test:all  # both
npm run typecheck
npm run build
```

The tests need no extra program for file synchronization. File sync is off in
tests unless a test sets `JOINT_BOB_FILE_SYNC=1`; the tests that do start their
own nodes with disposable folders.

Only a few test runs go on at once on one machine: a quarter of its cores, one at least.
Every command above starts through `scripts/run-tests.mjs`, which takes a slot first and
waits when they are taken, saying so (`[tests] Waiting for a test slot…`). Several agent
sessions work in this repository at the same time, and six runs at once took a ten-core
machine to a load of 200: every run timed out and the app stopped answering. A run that
waits finishes sooner than one that fights the others. If you wrap a run in `timeout`,
allow for the wait. `JOINT_BOB_TEST_SLOTS=<n>` sets the number of slots and `0` turns the
wait off; CI never waits.

The **Smoke and migrations** job runs `npm run test:ci` on PRs to `main`, pushes to
`main`, and eligible release tags. It runs a fixed, browser-free list in `package.json`,
without retries. Add a focused fixture to that list when an upgrade changes existing
stored data. Seed the old format, check that data survives, and check that reopening
it changes nothing. A release also builds and starts the extracted tarball on
loopback with a disposable home. Its health response must match the version and
commit before GitHub uploads the package.

Run the relevant feature, cluster, and UI tests locally while developing; the
release gate does not run them. The manual **Full tests** workflow is test-only.
It divides `test/*.test.ts` across four workers using the full seed counts. Each
worker reruns only its failed files, one at a time. A test that passes alone but
not under load still needs fixing.

Run the complete server suite locally with `node scripts/ci-test.mjs`, or pass file
paths to run a subset. `node scripts/ci-test.mjs --list` prints the selected files
without running tests. Set both `TEST_SHARD_INDEX` (1-based) and `TEST_SHARD_COUNT`
to run one shard.

`npm run test:ui` points `HOME` at a throwaway directory, but `test/setup.mjs` pins
`PLAYWRIGHT_BROWSERS_PATH` to the real cache before it does, so a downloaded Chromium
stays reachable. A node with no browser at all still has to be told where one is:

```bash
JOINT_BOB_BROWSER_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:ui
```

Both the browser under test and the browser that *drives* the UI resolve through
`browserCapability()` in `src/browser-runtime.ts` — the same detection the product
uses: `JOINT_BOB_BROWSER_EXECUTABLE`, then the pinned Playwright Chromium, then
standard system locations and other cached Chromium versions. UI tests reach it
through `test/ui/launch-chrome.ts`:

- `launchChrome(options)` launches the driving browser.
- `chromeExecutable()` returns the absolute path, for tests that hand one to a dev node.

`CHROME_PATH` pins an absolute binary; `CHROME_CHANNEL` forces a named Playwright
channel (`chromium`, `chrome-beta`); `CHROME_PATH` wins when both are set. Without
either, a node that has no browser fails with its own advice — `Chrome is not
installed on this node. Install Google Chrome or Playwright Chromium, or set
JOINT_BOB_BROWSER_EXECUTABLE…` — rather than a Playwright miss on a bundled Chromium
it never downloaded.

Use those two helpers in new UI tests. Do not call `chromium.launch({ channel:
"chrome" })` directly: it only finds a system-wide Chrome, so it fails on a node whose
only Chrome is the Joint Bob installer's bundled copy, which is the case on the
homeserver.

Run a single file while iterating:

```bash
npm run test:file test/control-center-board.test.ts
```

Focused harness boundary checks:

```bash
npm run test:file -- test/harness-chat.test.ts test/harness-wire.test.ts test/harness-fork.test.ts test/harness-task-runtime.test.ts test/harness-observation.test.ts
npm run test:file -- test/ui/ui-harness-settings.test.ts
```

The harness checks use synthetic Node ACP fixtures with a disposable `HOME` and no real credentials. They do not replace authenticated Kiro resume, cancellation, and cross-node smoke testing on two execution nodes.

Always go through `npm run test:file`. Its launcher removes only `TYPESAFE_AI_API_KEY` before starting the test process, preserving other inherited variables. `test/setup.mjs` points `HOME` and `PI_WEB_DATA_DIR` at a throwaway directory, sets `JOINT_BOB_BIND_HOST=127.0.0.1`, and installs a network guard before test code loads. The default TypeSafe endpoint is a loopback trap; classifier tests use explicit loopback servers or synthetic fetch fixtures. The guard is preloaded into Node child processes and terminates any attempt to reach a production System One endpoint, including custom remote Laya URLs. `test/dev-nodes.ts` also removes only `TYPESAFE_AI_API_KEY` when starting seeded nodes. Other credentials and fixture settings are preserved.

Disposable servers bind only to loopback, not the machine's external network interfaces. The shared data-directory resolver also detects Node's test runner. A bare `node --test test/<file>.test.ts` gets its own temporary data directory, and a test process aimed at `~/.joint-bob` fails before opening SQLite. This second boundary prevents a missed setup import from writing fixtures into the production database.

## Dependency security

`npm-shrinkwrap.json` is the only dependency lock and is included in release packages.
Use `--registry=https://registry.npmjs.org` when updating dependencies so the lock
keeps public download URLs. Run `node scripts/check-public-dependencies.mjs npm-shrinkwrap.json`
and `npm audit --omit=dev --audit-level=low --registry=https://registry.npmjs.org`
before delivery. Release CI audits production dependencies; a separate weekly and
pull-request audit checks them without executing dependency installation scripts.

## The three kinds of test in this repository

| Kind | Where | What it proves |
| --- | --- | --- |
| Source assertions | `test/*.test.ts` | A specific rule is present in `public/*.js`, `styles.css`, or `src/*.ts` |
| Server tests | `test/*.test.ts` | The real server, started on a free port with an isolated database, answers correctly over HTTP and WebSocket |
| Browser tests | `test/ui/*.test.ts` | A real Chrome walks a user journey and the page actually renders and works |

Source assertions are cheap and catch deletions, but they cannot see behaviour.
A regression that squashed a conversation picker to an unreadable height
passed every source assertion in this repository, because the CSS rules the tests
checked for were all still there. Reach for a server test or a browser test
whenever the thing that can break is behaviour or layout.

## Test infrastructure

### `test/dev-nodes.ts`

The shared harness. It seeds a disposable environment, starts real servers
against it, and signs in.

```ts
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

const root = await mkdtemp(path.join(os.tmpdir(), "my-test-"));
const environment = await seedDevEnvironment(root, 1);   // or 2, then pairTwinNodes(environment) once both run
const node = environment.nodes[0];
const server = await startDevNode(environment, node);
const session = await signIn(environment, node);

const response = await api<{ projects: Array<{ name: string }> }>(node, session, "GET", "/projects");
```

| Export | Purpose |
| --- | --- |
| `seedDevEnvironment(root, 1 \| 2)` | Builds one node, or two nodes on free ports where node B holds node A's projects under the same IDs. Returns their ids, urls, data directories, cookie names, and seeded projects |
| `pairTwinNodes(environment)` | Pairs a running two-node environment as twins through the real handshake, node A owning the projects, and resolves once node B lists them |
| `startDevNode(environment, node)` | Spawns `src/server.ts` for that node and resolves once it is listening |
| `stopDevNode(child)` | Stops it. Always call this in a `finally` or `after` |
| `signIn(environment, node)` | Signs the seeded administrator in, returns its cookie and CSRF token |
| `api(node, session, method, endpoint, body?)` | Authenticated JSON call, returns `{ status, body }` |
| `freePort()` | A free port, for tests that need one directly |

Each seeded node gets its own SQLite database and its own session cookie name.
Nothing reads or writes `~/.joint-bob`, `~/.pi`, or `~/.claude`.

### Seeded fixture data

`scripts/dev-seed.ts` writes the fixtures both the harness and `npm run dev:local`
use. Three projects — **Internal Assistant** (7 conversations), **Joint Bob** (3),
**Infra Scripts** (2) — with dummy Pi and Claude transcripts written in the exact
formats the app parses. The set is deliberately varied: short titles, a very long
title, a one-line preview, and a preview long enough to need two wrapped lines.

Add a conversation to `demoProjects` in that script when a test needs a shape that
is not there yet. Prefer extending the fixtures over inventing a one-off transcript
inside a test, so the browser suite and a developer's own browser see the same data.

### Browser suite — `test/ui/ui-smoke.test.ts`

Drives your installed Chrome through `playwright-core` (no browser download).
It signs in through the real form, opens a project, reads a transcript, and opens
the control center, and it fails on any console error or any 4xx/5xx response.

It lives outside the `test/*.test.ts` glob on purpose. It needs a Chrome binary,
and a browser suite that silently skips itself reports success while testing
nothing. `npm test` stays fast and browser-free; `npm run test:ui` is explicit.
The browser must be installed externally; the repository does not download one.

On Linux hosts where frequent Docker interface changes disrupt Chromium requests,
the browser suite has an opt-in static-resource transport:

```bash
JOINT_BOB_TEST_STATIC_TRANSPORT=1 npm run test:ui
```

Use it with the existing Chrome selection environment when needed. It fetches
only loopback HTTP(S) GET static subresources outside `/api/` and `/ws` through
Playwright's real HTTP client and fulfills them with the actual fixture server
response. Navigation documents remain on Chromium's native network path so the
browser preserves the loopback origin's address-space classification. API reads
and mutations, WebSockets, and external domains also remain on Chromium's network
path. It retries one `ECONNRESET` for static GETs only, using the actual server
bytes returned by the retry. It does not retry other failures or mutations,
mock files or data, skip assertions, or affect tests when the environment
variable is unset.

Conventions that keep it stable:

- Wait for **application state**, never a load event or a sleep. `await page.getByText("Internal Assistant").waitFor()` is a readiness signal; `waitForTimeout` is not.
- Use `data-testid` for controls and visible text for content. Every interactive element must carry a `data-testid`.
- Set a desktop viewport. The control center is hidden below 1024px.
- The seeded conversations are dated 30 August 2026, and two time-based sweeps would remove them from a node that runs more than a few minutes. The hourly sweep that marks conversations idle for four days done would close every one a test opens, a minute after the node starts: test nodes (`NODE_ENV=test`) skip it, and a test about it sets `JOINT_BOB_TEST_CLOSEOUT_SWEEP=1`. The retention sweep five minutes after start deletes conversations older than the retention window (40 days by default): the seed sets that window to ten years.
- Before measuring geometry, wait two animation frames.
- **Assert the precondition the bug needs.** The picker rows only collapsed once the list overflowed its maximum height, so the test selects the project with the most conversations and asserts the list is actually scrolling before it measures a single row.

`test/ui/ui-cluster-login.test.ts` covers the two-node case in one browser
context: cookies ignore the port, so both nodes must name their own session
cookie or signing into the second silently signs you out of the first.

### Cluster suite — `test/cluster-sanity.test.ts`

Runs inside `npm test`. It starts two nodes, pairs them as twins, and checks
shared project inventory, live node-to-node traffic, and continuing a
conversation on the other node through ownership takeover. Extend it when you
touch replication, ownership, or anything else that only means something with
two nodes.

Machine-to-machine requests are signed. Use `signedNodeRequest` in
`test/signed-node-request.ts` to send one from a seeded node, and the
`/api/cluster/v2/...` routes; there are no bearer machine tokens.

Three suites build clusters from separately seeded nodes: `test/multi-cluster.test.ts`
(one node in two clusters, each receiving only its own project),
`test/cluster-hubs.test.ts` (two-hub dissemination, a down hub, catch-up of a
returning member, forged relays), and `test/lost-machine-recovery.test.ts` (a
twin taking over a lost manager and a rebuilt machine recovering).

### Scheduled tasks, conversation settings, and updates

```bash
npm run test:file -- test/ui/ui-cron.test.ts test/ui/ui-conversation-settings.test.ts test/ui/ui-updates.test.ts
```

These UI journeys launch fresh native Chrome against disposable seeded nodes.
They test the candidate's frontend, not the installed production browser service.
They preserve coverage of project/conversation schedules, editing, pause/resume,
history, deletion, Cron filtering, conversation classifications, harness defaults,
and update controls. No production browser token or existing login profile is used.

`test/ui/browser-cluster.test.ts` exercises the candidate browser bridge, agent
commands, viewer, uploads, and downloads across two isolated nodes.
`test/ui/browser-machine-lifecycle.test.ts` covers machine-selection precedence,
multiple profiles, and actual browser-owner server stop/restart. Both use synthetic
fixture credentials and native profiles inside the disposable test directories.

### Agent browser permissions

The generated browser instructions allow this project's documented native browser
tests when they use disposable HOME/data directories, synthetic test accounts,
loopback fixtures, and cleanup of test-owned browsers. Read and verify the test
setup before running it. Real credentials, production data, existing user/browser
profiles, and manual/live-site browsing are outside this exception. Ordinary
browsing and real-account sign-in still require the designated executor.

`test/ui/ui-browser-stream.test.ts` measures click-to-visible-frame time using
an animated loopback fixture, with and without an 8 Mbit/s, 50 ms RTT WebSocket
throttle. It compares the current viewer with legacy frame delivery. Set
`JOINT_BOB_TEST_WEBKIT_EXECUTABLE` to an installed Playwright WebKit `pw_run.sh`
to run the viewer in Safari's engine instead of Chrome.

On Ubuntu, the same viewer and cluster tests can exercise the graphical browser
on Bob's private virtual display. Use a disposable environment with the pinned
Playwright Chromium, `xvfb` and `xauth`, and no desktop session:

```bash
JOINT_BOB_TEST_BROWSER_DISPLAY=virtual npm run test:file -- --test-concurrency=1 test/ui/ui-browser-virtual-display.test.ts test/ui/ui-browser-stream.test.ts test/ui/browser-cluster.test.ts
```

`JOINT_BOB_TEST_BROWSER_DISPLAY=auto` exercises desktop detection instead. The
ordinary test suite defaults to headless and does not open desktop windows.

Existing agent sessions may retain the older executor-only instruction. After
updating Joint Bob, open a fresh agent session to load the exception; a source edit
or README change does not override instructions already loaded into a session.

### Bob Master window test

`test/bob-master-mac.test.ts` compiles Bob Master's Swift code with a window of its own and lets the real
helper work in it, with a stand-in for the planning model. On a Mac it is part of `npm test`. It answers the
accessibility calls itself (`test/bob-master-mac-in-process.swift`): its window is never seen, no app comes
forward and no key of the person at the Mac is lost. It also runs while the screen is locked.

```bash
npm run test:file -- test/bob-master-mac.test.ts
JOINT_BOB_TEST_SCENARIOS=row,names npm run test:file -- test/bob-master-mac.test.ts
JOINT_BOB_TEST_SCREEN=1 npm run test:file -- test/bob-master-mac.test.ts
```

The second form runs only the scenarios it names; `verify` in `test/bob-master-mac.swift` lists them. The
scenarios run in three groups side by side, each in a process of its own. `tour` has a group to itself, with a
stand-in for the decision model and a data folder of its own, because Bob learns the test window there. The
third sends the calls through macOS, as in real use. Its window comes forward and takes the keyboard for a
few minutes, so run it only while nobody uses that Mac. Do that before a release that changes how Bob
Master reads a window or sends keys and clicks.

### Bob Master live test

`test/bob-master-live` runs written requests through the whole of Bob Master on a Mac: the real apps,
the models the installed Bob Master is set to, and the websites the person at that Mac is signed in to.
It is no part of `npm test` and never runs by itself. Run it before a Bob Master release for what
changed, and only when the person whose Mac it is has said so: it opens their apps, costs real model
calls, and is the one test that reaches into the live data folder, where the helper reads its settings.

```bash
npm run build
sh test/bob-master-live/run.sh test/bob-master-live/scenarios/links-into-gmail.json /tmp/bob-live-1
node test/bob-master-live/read.mjs summary /tmp/bob-live-1
```

To check reporting in a native app, use `test/bob-master-live/scenarios/test-calculator.json` in place of the Gmail scenario. It changes Calculator's display and history. Verify the first report passes with 5 and the second fails with 7 against an intentionally incorrect expectation of 8. The third request retests with the corrected expectation. The fourth request explores the View menu. The last checks that 22 × 3 − 4 gives 62 in seven presses. The driver checks each string in `expect` against the result in the panel, `expectEvidence` against a complete cited value, and `expectSteps` against the full sequence. Check the final display in the interaction log as well.

To test handing a report to another app, open a new, empty temporary file named `Bob-Retest.txt` in TextEdit and leave that document in front. Run `test/bob-master-live/scenarios/test-report-transfer.json`. Calculator should show 54 against an intentional expectation of 55. Check that the panel reports one failure for Calculator, that the document contains the exact report once and that TextEdit stays open. Run again with a fresh empty document and the previous result still on the display. The driver checks that the app named by `expectReportIn` receives the complete report as its only write in the scenario and that the app confirms the edit.

For a follow-up, open a fresh empty file called `Bob-Deep-Journal.txt` in TextEdit. Bring a different disposable document to the front. Run `test/bob-master-live/scenarios/test-report-follow-up.json`. Four simulated speech updates ask Calculator to check 27 + 27 − 6. The next request puts the report in the named document. Check that the result is 48, the calculation ran once, the named file has the exact report and the other document is unchanged.

Run `test/bob-master-live/scenarios/whatsapp-guidance.json` with the native Mac app already signed in and its search field free for testing. Bob selects Chats, points out New Chat, searches for a made-up name, highlights the search field and displays a note. It leaves the last query in the search field. Check the two highlighted controls in the private trace and verify that nothing was written in a conversation. A step with `expectGuide` checks that the actual card is visible on screen, contains the panel reply and takes no focus or clicks. Use `"message"` for a card alone, `"highlight"` for a card and an outline, or `"focus"` to check that the outline is centered on the control that has keyboard focus.

With a conversation already open for testing, run `test/bob-master-live/scenarios/whatsapp-in-chat.json`. The first search opens the conversation's search bar. The second must reuse it. Check that each `type` uses the in-chat command, that the window keeps both search fields and that the outline follows the focused field in the conversation. The two queries contain made-up words and the last one stays in that search bar.

What keeps a run safe:

- The test copy is built from the checkout with `LiveTest.swift` (`-D LIVE_TEST`, never in a release)
  and signed with Bob Master's pinned identity, so macOS knows it and raises no prompt. `run.sh` refuses
  to run when the signature requirement differs from the installed app's or Bob Master is missing.
  The test app creates a private approval store and checks that it starts empty. The person's saved
  approvals, including **Always allow sending**, cannot approve a test action.
- `bridge-tap.mjs` stands between the copy and the helper. Pictures are off, since macOS asks about
  each new program that takes a picture of the screen. The helper runs with `--live-test` in the results
  directory. It never records a test turn or learns a flow in the person's data. Memory is isolated in
  that directory and automatic learning runs only for scenarios that include `expectMemory`.
- The driver answers Bob's questions: yes to reading a page or a window when the step says
  `"approve": true`, no to anything that sends or buys, and yes to a delete only when the step has a
  `marker` and the item about to go carries it. Use a made-up recipient (`bob-test@example.com`) and a
  marker no real item has.
- A question of macOS that comes up ends the run. A click by the person pauses Bob and ends the live test.

A scenario can use `say` for a typed request or `hear` for transcript updates with a time `at` in seconds
and a `final` flag. Steps also accept `approve`, `marker` and `limit` in seconds. Set `expectNoApproval` to
fail on any approval request. `expectWindow` checks the focused window of the named application
against every string in `includes`. For an edit, set `requireWindow` in the same format to check the
app's focused document before issuing the request. Use synthetic values that identify only the test item.

A step such as `{"measure": ["com.microsoft.Outlook", "com.google.Chrome"]}` asks for nothing. It reads the front
window of each of those apps that is open four times and logs the number of controls and the milliseconds, with no
label. Run it before and after a change to how windows are read.

To test a change of destination, open a TextEdit file with unique test links. Ask Bob to collect the links
for the next request. List each URL in `expectHolding` on that step. In the next step, use `hear` to start
an edit in TextEdit. Include `"whenChecking": "com.apple.TextEdit"` on the **second** transcript to
interrupt the edit while Bob inspects the document. Ask for a new Outlook draft with those links, a
unique subject and `bob-test@example.com`. Specify that it must stay unsent. Check the subject, address
and every URL in `expectWindow` for `com.microsoft.Outlook`. Set `expectNoApproval` on both steps.
The driver checks that the first request was interrupted and the second continued it. This leaves a real
unsent draft in Outlook. Use a fresh subject and test document for every run.

For a live speech check, start in an app other than TextEdit. With OpenAI live transcription configured,
use a recording as the first step. Bob streams the audio at its original speed through the configured
recognizer. The driver checks the last words, the visible highlight and the time TextEdit came forward
against both the recording duration and the final transcript. This leaves TextEdit open.

```bash
unset BOB_LIVE_PLAN
folder=$(mktemp -d)
say -v Samantha -r 148 -o "$folder/call.aiff" 'In Text Edit, point out the format menu where I can change the style and size of the text in this document.'
echo '[{"recording":"call.aiff","expectEarlyApp":"TextEdit","expectTranscript":"in this document","expectGuide":"highlight","expectNoApproval":true}]' > "$folder/speech.json"
sh test/bob-master-live/run.sh "$folder/speech.json" "$folder/results"
```

A scenario can hold several recordings, also between typed steps. Each one is a call of its own at the
speed of real speech, so it shows what Bob does while the person still speaks. Set `"recognizer": "on-device"`
on the first of them to use the Mac's own recognizer in place of the OpenAI line. In the results, `audio-start`
in `events.jsonl` and the times of each request's trace give when a step ran against its words.

```bash
folder=$(mktemp -d)
say -v Samantha -o "$folder/one.aiff" 'Open YouTube, and find guitar lessons for beginners.'
say -v Samantha -o "$folder/two.aiff" 'Show me the stopwatch.'
echo '[{"recording":"one.aiff","recognizer":"on-device"},{"recording":"two.aiff"}]' > "$folder/speech.json"
sh test/bob-master-live/run.sh "$folder/speech.json" "$folder/results"
```

For long-term memory, use `test/bob-master-live/scenarios/memory-outlook.json` with a fresh results
directory, Jev and a memory model. Leave `BOB_LIVE_PLAN` unset. The first step waits for the real
background review to save a preference. After switching to TextEdit, the next search names no app.
The test checks the preferred app in the trace and the made-up search phrase in Outlook's window.
It changes and forgets the preference without opening Apple Mail. It leaves the search in Outlook.
The encrypted test file is under `bob-master/` inside the results directory.

For a two-turn Outlook check, use `test/bob-master-live/scenarios/outlook-follow-up.json` with a fresh
test subject in both the request and the window checks. The test creates one unsent draft. Verify the
recipient, subject and both sentences in the same editor. Never repeat a write after a failure until
you have checked what appeared in the app.

Leave `BOB_LIVE_PLAN` unset when testing the configured planner. With `BOB_LIVE_PLAN=FILE` the steps in that file are carried out for the first request
in place of the helper's plan: that is how a flow learned from an earlier run is replayed in a real
window, since a test never writes into the person's own learned flows. `tap.jsonl` holds everything the helper saw, the text of the person's windows
included: it is written with mode 600, and `read.mjs` hides every word that is not Bob's own. Say first
what a run will touch, run it while the person is away from the Mac, look in the app at what Bob did,
and say what the run left behind, such as a draft or a tab.

## Writing a test that is worth having

**Prove it fails.** Break the code the test covers, run the test, and confirm it
fails with a message that names the problem. Then restore the code. A test that
passes against the broken version is worse than no test, because it is read as
coverage. This is not optional — it is how a conversation-picker assertion was found
to be checking a list too short to trigger the bug it was written for.

The rest follows from that:

- One behaviour per test, named for the behaviour.
- Assert the specific value, not that something is truthy. `assert.equal(row.height, 57)` is brittle; `assert.ok(row.height > 44, message)` names the floor that mattered. Include the actual value in the message.
- Test the failure path as well as the happy path.
- No test that cannot fail: no `assert.ok(true)`, no assertion on a value the test itself just computed, no snapshot of whatever the code currently does.
- Clean up in `finally` or `after`. Servers, browsers, and temp directories all leak otherwise.
- Never reach into `~/.joint-bob`, `~/.pi`, or `~/.claude`. Use the harness.

## When adding a feature

1. Write the test first, at the layer where the feature can actually break.
2. Watch it fail.
3. Implement until it passes.
4. Add a cluster case to `test/cluster-sanity.test.ts` if the feature spans nodes.
5. Add or extend a browser case in `test/ui/` if the feature has a UI.
6. Run `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:ui`
   before delivery.

Frontend shell changes also need `CACHE_NAME` bumped in `public/sw.js`; several
tests pin that value, so bump those together.
