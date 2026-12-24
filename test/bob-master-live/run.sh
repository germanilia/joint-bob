#!/bin/sh
# A live test of Bob Master on this Mac: the requests of a scenario go through the whole app, in the real apps and
# with the models the installed Bob Master uses. Read "Bob Master live test" in TESTING.md first: this is no part of
# `npm test`, and it works in the apps of the person at this Mac.
#
# Builds a test copy of the app from this checkout with the live-test driver, signs it with Bob Master's own identity
# so that it holds the same macOS access and no prompt comes up, and runs one scenario. The copy always sits in one
# place, so that macOS meets one program and not a new one with each run. Its settings have pictures off (the tap),
# so that it never takes a picture of the screen.
#
# Usage: sh test/bob-master-live/run.sh SCENARIO.json OUT_DIR [seconds to wait]
# Writes OUT_DIR/events.jsonl (what the test app saw) and OUT_DIR/tap.jsonl (every helper request and answer: private).
# With BOB_LIVE_PLAN=FILE the steps in FILE (a JSON list) are carried out for the first request in place of the
# helper's plan. The file is renamed to FILE.used once it has served.
set -u
SCN=${1:?scenario file}; OUT=${2:?folder for the results}; WAIT=${3:-240}
# LaunchServices starts the app outside the directory the test was invoked from.
case "$SCN" in /*) ;; *) SCN="$PWD/$SCN" ;; esac
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
[ -f "$SCN" ] || { echo "no scenario file at $SCN: not run"; exit 1; }
/usr/bin/python3 -I -c 'import json,sys; json.load(open(sys.argv[1]))' "$SCN" || { echo "the scenario is not JSON: not run"; exit 1; }
[ -f "$ROOT/dist/bob-master/cli.js" ] || { echo "no built helper: run npm run build first"; exit 1; }
PIN="$HOME/Applications/.joint-bob-master-signing-identity"
REAL="$HOME/Applications/Bob Master.app"
APP="$HOME/Library/Caches/joint-bob-master-live/Bob Master.app"
[ -f "$PIN" ] && [ -d "$REAL" ] || { echo "Bob Master is not installed on this Mac: not run"; exit 1; }
if pgrep -f "$APP/Contents/MacOS/BobMaster" > /dev/null; then echo "a test copy is still running: not run"; exit 1; fi
# The LIVE_TEST build checks that its private approval store is empty before any request runs.
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd) || exit 1
B=$(mktemp -d "${TMPDIR:-/tmp}/bob-master-live-build.XXXXXX")
if ! /usr/bin/xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos13.0" -parse-as-library -D LIVE_TEST -o "$B/BobMaster" \
  "$ROOT"/scripts/bob-master/*.swift "$HERE/LiveTest.swift" > "$B/build.log" 2>&1; then
  echo "build failed"; grep -m 10 " error: " "$B/build.log" | cut -c1-260; rm -rf "${B:?}"; exit 1
fi
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$ROOT/scripts/bob-master/Info.plist" "$APP/Contents/Info.plist"
/usr/bin/plutil -insert CFBundleShortVersionString -string "0.0.0-live-test" "$APP/Contents/Info.plist"
cp "$B/BobMaster" "$APP/Contents/MacOS/BobMaster"
rm -rf "${B:?}"
if ! /usr/bin/codesign --force --sign "$(tr -d ' \n' < "$PIN")" "$APP" > "$OUT/sign.log" 2>&1; then echo "signing failed"; exit 1; fi
# Access on macOS goes by the signature requirement. With another one the copy would be a new program to macOS.
A=$(/usr/bin/codesign -d -r- "$APP" 2>/dev/null | sed -n 's/^designated => //p' | shasum | awk '{print $1}')
R=$(/usr/bin/codesign -d -r- "$REAL" 2>/dev/null | sed -n 's/^designated => //p' | shasum | awk '{print $1}')
if [ "$A" != "$R" ]; then echo "the test app's signature requirement differs from Bob Master's: not run"; exit 1; fi
# The node program, Joint Bob's address and the data folder the installed app was started with.
setting() { /usr/bin/defaults read com.joint-bob.master launchConfiguration | sed -n "$1p" | sed 's/^ *"//; s/",\{0,1\}$//'; }
NODE=$(setting 2); URL=$(setting 4); DATA=$(setting 5)
[ -x "$NODE" ] && [ -d "$DATA" ] || { echo "could not read the real app's launch settings"; exit 1; }
: > "$OUT/tap.jsonl"; chmod 600 "$OUT/tap.jsonl"
cp "$HERE/bridge-tap.mjs" "$OUT/bridge-tap.mjs"
PLAN=${BOB_LIVE_PLAN:-}
if [ -n "$PLAN" ]; then
  /usr/bin/python3 -I -c 'import json,sys; assert isinstance(json.load(open(sys.argv[1])), list)' "$PLAN" || { echo "the plan file is no JSON list: not run"; exit 1; }
fi
MEMORY=$(/usr/bin/python3 -I -c 'import json,sys; print(json.dumps(any(s.get("expectMemory") for s in json.load(open(sys.argv[1])))))' "$SCN") || exit 1
VOICE=$(/usr/bin/python3 -I -c 'import json,sys; print(next((s["recognizer"] for s in json.load(open(sys.argv[1])) if "recognizer" in s), ""))' "$SCN") || exit 1
printf '{"cli":"%s","log":"%s","plan":"%s","memory":%s,"voice":"%s"}\n' "$ROOT/dist/bob-master/cli.js" "$OUT/tap.jsonl" "$PLAN" "$MEMORY" "$VOICE" > "$OUT/tap-config.json"
: > "$OUT/events.jsonl"
/usr/bin/open -n -g "$APP" --args --live-test "$NODE" "$OUT/bridge-tap.mjs" "$URL" "$DATA" "$SCN" "$OUT/events.jsonl"
i=0
while ! grep -q '"event":"done"' "$OUT/events.jsonl" 2>/dev/null && [ "$i" -lt $((WAIT * 2)) ]; do sleep 0.5; i=$((i + 1)); done
if ! grep -q '"event":"done"' "$OUT/events.jsonl"; then
  pkill -f "$APP/Contents/MacOS/BobMaster" 2>/dev/null
  echo "the test app did not finish in ${WAIT} s"
  exit 1
fi
# A completed driver can still mean a failed request. Compare the expected text with what the panel actually showed.
"$NODE" --input-type=module - "$SCN" "$OUT/events.jsonl" "$OUT/tap.jsonl" <<'JS' || exit 1
import { readFileSync } from "node:fs";
const steps = JSON.parse(readFileSync(process.argv[2], "utf8"));
const events = readFileSync(process.argv[3], "utf8").trim().split("\n").map(line => JSON.parse(line));
const raw = events.filter(e => e.event === "result").map(e => e.detail);
const results = raw.map(text => text.replace(/[\u200e\u200f]/g, ""));
if (events.some(e => ["timeout", "system-dialog", "pause", "missing-guide", "window-mismatch", "missing-memory", "missing-holding", "no-interruption"].includes(e.event) || (e.event === "config" && e.detail !== "loaded"))) {
  throw new Error("Live test stopped. Check the event log.");
}
// The panel can still show the successful first step when work in the app failed.
const tap = readFileSync(process.argv[4], "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
const recorded = tap.filter(row => row.request?.op === "record");
const expectedStops = steps.flatMap(step => step.hear ?? []).filter(phrase => phrase.whenChecking);
const stopped = recorded.filter(row => row.request.turn.status === "interrupted");
const turns = recorded.filter(row => row.request.turn.status !== "interrupted");
if (stopped.length !== expectedStops.length || expectedStops.some((phrase, i) =>
    !stopped[i].request.turn.trace.some(e => e.text === "New words stopped the work inside the app") ||
    !tap.some(row => row.request?.unfinished?.app === phrase.whenChecking && row.request?.text === phrase.words) ||
    (steps.some(s => s.expectNoApproval) && stopped[i].request.turn.trace.some(e => e.kind === "ask"))) ||
    tap.filter(row => row.frame?.continuing).length !== expectedStops.length) {
  throw new Error("Unexpected interruption or missing continuation in live test.");
}
if (turns.length !== results.length || turns.some(row => row.request.turn.status !== "completed")) {
  throw new Error("Bob Master did not complete every request. Check the event log.");
}
const calls = events.filter(e => e.event === "call-start"), lengths = events.filter(e => e.event === "audio-duration");
const ownRecognizer = steps.some(s => s.recognizer);
for (const [i, step] of steps.filter(s => s.say || s.hear || s.recording).entries()) {
  if (!step.recording) continue;
  if (tap.some(row => row.replacedBy)) throw new Error("Expected a complete call with the installed models.");
  const trace = turns[i].request.turn.trace;
  if (!ownRecognizer && (!trace.some(e => e.text === "Line to OpenAI open") || trace.some(e => e.text.startsWith("Listening through OpenAI stopped")))) {
    throw new Error("The live call did not use the configured OpenAI recognizer throughout.");
  }
  const tail = step.expectTranscript;
  if (tail && !turns[i].request.turn.request.toLowerCase().includes(tail.toLowerCase())) throw new Error("Incomplete voice request.");
  const name = step.expectEarlyApp;
  if (name) {
    const last = trace.find(e => e.kind === "heard" && e.text === "Phrase");
    const early = trace.find(e => e.kind === "step" && !e.failed && e.text.includes(name) && e.at + e.ms < last?.at);
    const call = steps.slice(0, steps.indexOf(step)).filter(s => s.recording).length, start = calls[call].t;
    const end = start + Number(lengths[call].detail);
    const front = events.find(e => e.event === "front" && e.detail === name && e.t > start && e.t < end);
    if (!early || !front) throw new Error("The requested app did not come forward during speech.");
    console.log("App in front at least", Math.floor((end - front.t) * 1000), "ms before the audio ended,", last.at - early.at - early.ms, "ms before final transcript");
  }
}
for (const [i, step] of steps.filter(s => s.say || s.hear || s.recording).entries()) {
  if (!results[i]) throw new Error("No result in request " + (i + 1));
  if (step.expectMemory && !tap.some(row => row.id === turns[i].id && row.frame?.memory === "Memory updated.")) {
    throw new Error("No verified memory update in request " + (i + 1));
  }
  if (step.expectPreferredApp && !turns[i].request.turn.trace.some(entry => entry.kind === "route" && entry.detail?.includes("Preferred app: " + step.expectPreferredApp))) {
    throw new Error("The remembered app was not selected for request " + (i + 1));
  }
  if (step.expectNoApproval && turns[i].request.turn.trace.some(entry => entry.kind === "ask")) {
    throw new Error("Unexpected approval in request " + (i + 1));
  }
  if (step.expectEvidence !== undefined) {
    const cited = results[i].split("\n").find(line => line.startsWith("Evidence: "));
    if (!cited?.slice("Evidence: ".length).split(" · ").includes(step.expectEvidence)) {
      throw new Error("Missing evidence in request " + (i + 1));
    }
  }
  if (step.expectSteps !== undefined) {
    const traces = results[i].split("\n").filter(line => line.startsWith("Steps: "));
    if (traces.length !== 1 || traces[0] !== "Steps: " + step.expectSteps) {
      throw new Error("Wrong action sequence in request " + (i + 1));
    }
  }
  if (step.expectReportIn) {
    // The source app's report alone can look like success when the destination was skipped.
    const report = tap.map(row => row.frame?.decision).find(d => d?.kind === "report" && raw[i].includes(d.reply));
    const destination = new Map(tap.filter(row => row.request?.interaction?.target === step.expectReportIn)
      .map(row => [row.id, row.request.interaction]));
    const writes = tap.filter(row => destination.has(row.id) && ["add", "set"].includes(row.frame?.decision?.kind));
    const write = writes[0]?.frame.decision;
    const verified = [...destination.values()].some(input => input.completed.some(a => a.kind === write?.kind && a.changed && a.verifiedInput));
    if (!report || writes.length !== 1 || write.value !== report.reply || !verified) {
      throw new Error("Expected the exact report to be written and verified once in " + step.expectReportIn);
    }
  }
  for (const expected of step.expect ?? []) {
    if (!results[i]?.includes(expected)) throw new Error("Missing expected result in request " + (i + 1));
  }
}
JS
echo "finished"
echo "read it with: node test/bob-master-live/read.mjs summary $OUT"
