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
  // A browser is addressed by its process, so that a hidden copy under the same name gets no request.
  const pids = [501, 502];
  const run = runInNewContext(script + "\nlookup", { Application: (pid: number) => builds[pids.indexOf(pid)] });
  return {
    query: (url: string, site = false, selected = "", browsers = ids, own = "") =>
      run({ url, site, selected, browsers: browsers.map(id => ({ id, pid: pids[ids.indexOf(id)] })), active, own }),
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

test("several tabs that match are no question for the person: Bob's own page first, then a tab in view", () => {
  const url = "https://example.org/inbox", root = "https://example.org/";
  // Two browsers show the page: the first one found is taken, and selecting it works.
  const twice = tabs([url], [url]);
  assert.equal(twice.query(url), "com.apple.Safari:34:0");
  assert.equal(twice.query(url, false, "com.apple.Safari:34:0"), "com.apple.Safari");
  // Of several pages of a site, the one Bob opened itself is taken, also when it is behind another tab.
  const site = tabs([root + "watch", root + "results?q=boats"], [root + "feed"]);
  assert.equal(site.query(root, true, "", undefined, root + "results?q=boats"), "com.apple.Safari:34:1");
  assert.equal(site.query(root, true, "com.apple.Safari:34:1", undefined, root + "results?q=boats"), "com.apple.Safari");
  assert.equal(site.builds[0].window.currentTab().url(), root + "results?q=boats");
  // With no page of Bob's among them, a tab that is in view in its window comes before one behind another tab.
  assert.equal(tabs(["https://other.test/", url], [url]).query(url), "com.google.Chrome:35:0");
  assert.equal(tabs([root + "a", root + "b"], []).query(root, true), "com.apple.Safari:34:0");
});

test("tab changes never select an unrelated tab", () => {
  const url = "https://example.org/inbox", urls = ["https://example.org/", url];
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
  assert.equal(tabs([url], [url], "com.google.Chrome").query(url), "com.google.Chrome:35:0");
});
