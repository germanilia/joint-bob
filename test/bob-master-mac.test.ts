import { masterHistory, masterSessions } from "../src/bob-master/history.js";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { promisify } from "node:util";
import { masterSettings, masterSettingsSchema, saveMasterSettings } from "../src/bob-master/core.js";
import { resolveDataDirectory } from "../src/data-directory.js";

type Snapshot = {
  goal: string;
  site?: string;
  controls: { index: number; label: string; actions: string[]; state?: string }[];
  completed: { kind: string; newLabel?: string }[];
};

// Only the model is scripted. It must find each target in the latest real AX snapshot.
function choose({ goal, site, controls, completed }: Snapshot) {
  if (goal.includes("extend the message")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field?.actions.includes("add")) return { kind: "blocked", reply: "Missing composer" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "add", index: field.index, value: " World" };
  }
  if (goal.includes("write two lines")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field?.actions.includes("add")) return { kind: "blocked", reply: "Missing editor" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "add", index: field.index, value: "First line\nSecond line" };
  }
  if (goal.includes("change the tag")) {
    const field = controls.find(c => c.label === "Tag" && c.actions.includes("set"));
    if (!field) return { kind: "blocked", reply: "Missing tag field" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "set", index: field.index, value: "Amber" };
  }
  if (goal.includes("open the palette")) {
    if (controls.some(c => c.label === "Palette open")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "Palette" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No palette button or it did not open" };
  }
  if (goal.includes("type a message")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field) return { kind: "blocked", reply: "Missing composer" };
    if (!completed.length) return { kind: "set", index: field.index, value: "Hello" };
    assert(!field.actions.includes("set"));
    assert(field.actions.includes("returnKey"));
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("open a slow editor")) {
    const trigger = controls.find(c => c.label === "Compose here");
    if (!completed.length && trigger) return { kind: "press", index: trigger.index };
    const body = controls.find(c => c.label === "Unlabeled text area" && c.actions.includes("add"));
    if (!body) return { kind: "blocked", reply: "No editor yet" };
    return completed.length === 1 ? { kind: "add", index: body.index, value: "Verified text" } : { kind: "done", reply: "Verified" };
  }
  if (goal.includes("start a draft")) {
    if (controls.some(c => c.label === "Draft opened")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "New draft" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No draft button or no draft" };
  }
  if (goal.includes("start a report")) {
    if (controls.some(c => c.label === "Report ready")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "New report" && c.actions.includes("press"));
    if (completed.length) return { kind: "wait" };
    return button ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No report button" };
  }
  if (goal.includes("fill in the remark")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    // The field lies behind more controls than the list holds. It is offered, and the list has not grown for it.
    assert.equal(controls.length, 160);
    const field = controls.find(c => c.label === "Unlabeled text area" && c.actions.includes("set"));
    return field ? { kind: "set", index: field.index, value: "Late" } : { kind: "blocked", reply: "No field to type in" };
  }
  if (goal.includes("to the basket")) {
    // The model is told the website of the page, and the page's own button is one it can press.
    assert.equal(site, "unfamiliar.example");
    const more = goal.includes("one more");
    if (!more && controls.some(c => c.label === "In the basket: 1")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "Add to basket" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No basket button or nothing added" };
  }
  if (goal.includes("Gilman")) {
    // Bob reads the page of a browser: its text follows the browser's own controls. A frame inside the page is left
    // out, and what a field holds is not its name.
    const text = controls.findIndex(c => c.label === "Orchids"), own = controls.findIndex(c => ["Gilman", "Active profile"].includes(c.label));
    assert(own >= 0 && text > own, "The page's text must follow the browser's own controls");
    assert(!controls.some(c => /Embedded text|private field/.test(c.label)));
    const profile = controls.find(c => c.label === "Gilman");
    if (profile) return { kind: "press", index: profile.index };
    if (controls.some(c => c.label === "Active profile")) {
      assert.equal(completed.at(-1)?.newLabel, "Active profile");
      return { kind: "done", reply: "Verified" };
    }
    return { kind: "blocked", reply: "No native profile" };
  }
  if (goal.includes("refresh")) {
    if (controls.some(c => c.label === "Work updated")) return { kind: "done", reply: "Verified" };
    const target = controls.find(c => c.label.includes("Work") && c.label.includes("Refresh"));
    if (target && !completed.length) return { kind: "press", index: target.index };
    return { kind: "blocked", reply: "No matching refresh target or result" };
  }
  if (goal.includes("test the filter") && completed.length === 2) {
    const iris = controls.find(c => c.label === "Iris");
    assert.ok(iris);
    return { kind: "report", outcome: "fail", expected: "Fern", actual: "Iris", evidence: [iris.index] };
  }
  const toggle = goal.includes("enable");
  const filter = goal.includes("filter");
  const done = controls.some(c => toggle ? c.label.startsWith("Compact") && c.state === "1"
    : c.label === (filter ? "Iris" : "Saved"));
  if (done && !goal.includes("test the filter")) return { kind: "done", reply: "Verified" };
  const set = !toggle && !completed.length;
  const kind = set ? "set" : "press";
  const item = controls.find(c => c.actions.includes(kind) && (toggle ? c.label.startsWith("Compact")
    : c.label === (set ? filter ? "Prefix" : "Draft" : filter ? "Filter" : "Save draft")));
  if (!item) return { kind: "blocked", reply: JSON.stringify(controls).slice(0, 1500) };
  return { kind, index: item.index, value: set ? goal.split(" ").at(-1) : undefined };
}

test("Mac AX workflows on a newly named app with the real CLI, saved route and revalidation",
  { skip: process.platform !== "darwin" }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "master-app-"));
    const contents = join(dir, "Workflow.app", "Contents");
    const binary = join(contents, "MacOS", "Workflow");
    const original = masterSettings();
    const calls: Snapshot[] = [];
    const server = createServer(async (req, res) => {
      const body = JSON.parse(await text(req));
      if (body.messages[0].content.includes("Bring up Notes followed by Calendar")) {
        res.setHeader("Content-Type", "application/x-ndjson");
        res.write(JSON.stringify({ message: { content: '{"step":{"kind":"open","target":"Notes"}}\n' } }) + "\n");
        const marker = join(resolveDataDirectory(), "early.txt");
        for (let i = 0; i < 200 && !existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(existsSync(marker), "The Mac must receive the first action before the model finishes");
        res.end(JSON.stringify({ message: { content: '{"step":{"kind":"open","target":"Calendar"}}\n{"done":true}' } }) + "\n");
        return;
      }
      const prompt = body.messages[0].content;
      const snapshot = JSON.parse(prompt.split("\n").at(-2));
      if (prompt.includes("Describe the job.")) {
        assert.ok(snapshot.request.includes("Blue"));
        const learned = { say: "Save a draft", values: { draft: { said: "Blue", ask: "What text should be saved?" } } };
        res.end(JSON.stringify({ message: { content: JSON.stringify(learned) } }));
        return;
      }
      if (snapshot.desktopApps) {
        const draft = snapshot.flows.find((flow: { id: string }) => flow.id.startsWith("learned-"));
        const step = snapshot.request.includes("Gold") ? { kind: "flow", id: draft.id, values: { draft: "Gold" } }
          : { kind: "operate", target: snapshot.desktopApps[0].id, goal: snapshot.request };
        res.end(JSON.stringify({ message: { content: JSON.stringify({ steps: [step] }) } }));
        return;
      }
      if (snapshot.links && snapshot.count === 2) {
        assert.match(snapshot.request, /sea and sky/);
        assert.deepEqual(snapshot.links.map((item: { title: string }) => item.title), ["Forest", "Sea", "Clouds"]);
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices: [2, 1] }) } }));
        return;
      }
      if (snapshot.links && snapshot.count === undefined && snapshot.request.includes("no matches")) {
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices: [] }) } }));
        return;
      }
      if (snapshot.links) {
        assert.equal(snapshot.count, 10);
        assert.equal(snapshot.page, undefined);
        assert.doesNotMatch(JSON.stringify(snapshot), /https?:/);
        assert.deepEqual(snapshot.links[1], { index: 1, title: "Result 1" });
        const linkIndices = snapshot.links.filter((link: { title: string }) => link.title.startsWith("Result "))
          .map((link: { index: number }) => link.index).reverse();
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices }) } }));
        return;
      }
      if (snapshot.page) {
        assert.deepEqual(snapshot.linkTitles, ["Orchid guide"]);
        assert.doesNotMatch(JSON.stringify(snapshot), /https?:/);
        res.end(JSON.stringify({ message: { content: JSON.stringify({ reply: snapshot.page.join(", "), linkIndices: [0] }) } }));
        return;
      }
      calls.push(snapshot);
      res.end(JSON.stringify({ message: { content: JSON.stringify(choose(snapshot)) } }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const planner = { provider: "ollama", model: "fixture", endpoint: "http://127.0.0.1:" + address.port };
      saveMasterSettings(masterSettingsSchema.parse({ planner }));
      await mkdir(join(contents, "MacOS"), { recursive: true });
      await writeFile(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>
        <key>CFBundleExecutable</key><string>Workflow</string>
        <key>CFBundleName</key><string>Workflow</string>
        <key>CFBundleIdentifier</key><string>org.fixture.workflow-${process.pid}</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        </dict></plist>`);
      const files = ["Desktop", "BrowserTab", "BrowserPage", "LinkWorkbook", "Bridge", "Interaction", "Visual", "Sight", "MacActions", "MacControls", "Voice"];
      await promisify(execFile)("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", "-o", binary,
        ...files.map(f => "scripts/bob-master/" + f + ".swift"), "test/bob-master-mac.swift"]);
      // The fixture takes about eighty seconds on a Mac that is doing other work.
      const { stdout } = await promisify(execFile)(binary,
        [process.execPath, resolve("src/bob-master/cli.ts"), resolveDataDirectory()],
        { timeout: 150_000, env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import tsx"].filter(Boolean).join(" ") } })
        .catch(error => { throw new Error(error.stdout + error.message + (error.killed ? ' (fixture timed out)' : '')); });
      const filename = /^Workbook: (Bob Links [A-F0-9]+\.xlsx)$/m.exec(stdout)?.[1];
      assert.ok(filename);
      const workbook = join(resolveDataDirectory(), filename);
      const unzip = promisify(execFile);
      const dated = /^Dates: (Bob Links [A-F0-9]+\.xlsx)$/m.exec(stdout)?.[1];
      assert.ok(dated);
      const dates = await unzip("/usr/bin/unzip", ["-p", join(resolveDataDirectory(), dated), "xl/worksheets/sheet1.xml"]);
      assert.match(dates.stdout, /Uploaded.*New film.*53m ago.*Older film.*2mo ago/s);
      const counted = /^Counts: (Bob Links [A-F0-9]+\.xlsx)$/m.exec(stdout)?.[1];
      assert.ok(counted);
      const result = await unzip("/usr/bin/unzip", ["-p", join(resolveDataDirectory(), counted), "xl/worksheets/sheet1.xml"]);
      assert.match(result.stdout, /Views.*Sea.*1\.2M.*Forest.*810K/s);
      await unzip("/usr/bin/unzip", ["-t", workbook]);
      const { stdout: sheet } = await unzip("/usr/bin/unzip", ["-p", workbook, "xl/worksheets/sheet1.xml"]);
      const { stdout: urls } = await unzip("/usr/bin/unzip", ["-p", workbook, "xl/worksheets/_rels/sheet1.xml.rels"]);
      assert.equal(sheet.match(/<row /g)?.length, 11);
      assert.equal(sheet.match(/<hyperlink /g)?.length, 10);
      assert.match(sheet, /Result 1</);
      assert.match(sheet, /Result 10/);
      assert.doesNotMatch(sheet, /Result 11|<f>/);
      assert.match(urls, /https:\/\/site.example\/item\/10"/);
      const session = masterSessions(Number.MAX_SAFE_INTEGER).find(s => s.request === "Find ten links");
      assert.ok(session);
      assert.equal(masterHistory(session.sessionId)[0].result, "Ten rows");
      assert.match(stdout, /Verified save, replay, filter, denial and changed control/);
      assert.deepEqual(calls.filter(c => c.goal.endsWith("Green")).map(c => c.completed.length), [2]);
    } finally {
      saveMasterSettings(original);
      server.close();
      await once(server, "close");
      await rm(dir, { recursive: true });
    }
  });
