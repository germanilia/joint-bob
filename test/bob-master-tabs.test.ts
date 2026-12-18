import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Run the actual Automation code with simulated Safari and Chromium windows.
// No browser is started and no logged-in profile is touched.
function tabs(safari: string[], chrome: string[], active = "") {
  const script = readFileSync("scripts/bob-master/MacActions.swift", "utf8")
    .split('static let tabScript = #"""')[1].split('"""#')[0];
  const builds = [safari, chrome].map((urls, index) => {
    const items = urls.map((_, position) => ({ url: () => urls[position], index: () => position + 1 }));
    const tabs = Object.assign(() => items, items, { url: () => urls.slice() });
    let selected = 1, current = items[0];
    const window = { id: () => 34 + index, tabs, index: 2, minimized: () => false, miniaturized: () => false,
      get activeTabIndex() { return () => selected; }, set activeTabIndex(value: number) { selected = value; },
      get currentTab() { return () => current; }, set currentTab(value: typeof current) { current = value; } };
    return { window, windows: () => [window], running: () => true };
  });
  const ids = ["com.apple.Safari", "com.google.Chrome"];
  const run = runInNewContext(script + "\nlookup", { Application: (id: string) => builds[ids.indexOf(id)] });
  return {
    query: (url: string, site = false, selected = "", browsers = ids) => run({ url, site, selected, browsers, active }),
    builds,
  };
}

test("reuse a verified background tab, keep other origins, paths, queries and fragments distinct", () => {
  const url = "https://example.org/search?q=orchids#two";
  const fixture = tabs(["https://example.org/", "https://example.org/search?q=orchids#one"],
    ["http://example.org/search?q=orchids#two", url]);
  assert.equal(fixture.query(url, false, "", ["com.apple.Safari"]), "missing");
  const found = fixture.query(url);
  assert.equal(fixture.builds[1].window.activeTabIndex(), 1);
  assert.equal(fixture.query(url, false, found), "com.google.Chrome");
  assert.equal(fixture.builds[1].window.activeTabIndex(), 2);
  assert.equal(fixture.builds[1].window.index, 1);
  assert.equal(fixture.query("https://example.org/search?q=trees#two"), "missing");
});

test("only a plain site request can reuse a different page on the same origin", () => {
  const root = "https://example.org/";
  const fixture = tabs(["https://example.org.other.test/", root + "dashboard"], ["https://example.org:8000/", "https://other.test/"]);
  assert.equal(fixture.query(root), "missing");
  const found = fixture.query(root, true);
  assert.equal(fixture.query(root, true, found), "com.apple.Safari");
  assert.equal(fixture.builds[0].window.currentTab().url(), root + "dashboard");
});

test("ambiguity and tab changes never select an unrelated tab", () => {
  const url = "https://example.org/inbox", urls = ["https://example.org/", url];
  assert.equal(tabs([url], [url]).query(url), "ambiguous");
  const fixture = tabs(urls, []);
  const found = fixture.query(url);
  urls[1] = "https://elsewhere.example/";
  assert.equal(fixture.query(url, false, found), "changed");
  assert.equal(fixture.builds[0].window.index, 2);
});

test("the already selected tab breaks a tie only in the active browser", () => {
  const url = "https://example.org/inbox";
  const fixture = tabs([url], [url], "com.apple.Safari");
  const selected = fixture.query(url);
  assert.equal(fixture.query(url, false, selected), "com.apple.Safari");
  assert.equal(fixture.builds[1].window.index, 2);
});
