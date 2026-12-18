import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { test } from "node:test";
import { masterSettingsSchema, resolveMasterRequest } from "../src/bob-master/core.js";

const seed = Number(process.env.BOB_VARIATION_SEED ?? randomInt(1, 2 ** 31));
const apps = [
  { name: "Microsoft Excel", id: "com.microsoft.Excel", active: false },
  { name: "Apple Numbers", id: "com.apple.iWork.Numbers", active: false },
  { name: "Studio Tables", id: "org.test.Tables", active: false },
];
const config = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "test" } });
const local = { plan: async () => assert.fail("unexpected model call"), rank: async () => assert.fail("unexpected ranking") };

test("randomized speech preserves query, destination, count and browser (seed " + seed + ")", async t => {
  let state = seed;
  function pick<T>(items: readonly T[]): T {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return items[Math.floor(state / 2 ** 32 * items.length)];
  }
  const failures: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 1500; i++) {
    const app = pick(apps), name = pick([app.name, app.name.split(" ").at(-1)!]);
    const [number, count] = pick([["three", 3], ["7", 7], ["thirteen", 13], ["twenty-five", 25], ["forty", 40], ["50", 50]] as const);
    const topic = pick(["C++ tips & tricks", "陶芸", "how to make a kite", "birds and plants", "מתכונים", "2026 jazz", "50 mm photography", "café", "clowns"]);
    const intro = pick(["", "Please ", "Hey Bob, ", "So I need you to ", "Could you ", "I would like you to "]);
    const browser = pick(["", "chrome", "safari", "firefox"]);
    const site = pick(["YouTube", "Google"]);
    const source = (browser ? "open " + browser + " and " : "") + "search " + site + " for " + topic;
    const subject = "the first " + number + " results";
    const output = pick([
      "put " + subject + " in " + name,
      "export " + subject + " into " + name + " for me",
      "make a " + name + " list with " + subject,
      "create a spreadsheet in " + name + " containing " + subject,
      "write " + subject + " to a " + name + " workbook",
      "save " + subject + " in " + name + ", one per row",
      "organize " + subject + " as a table using " + name,
    ]);
    const text = intro + source + pick([" and ", ", then ", " and then ", " then "]) + output + pick([".", "", ", please", "?"]);
    if (seen.has(text)) continue;
    seen.add(text);
    const url = new URL(site === "Google" ? "https://www.google.com/search" : "https://www.youtube.com/results");
    url.searchParams.set(site === "Google" ? "q" : "search_query", topic);
    try {
      const plan = await resolveMasterRequest(text, config, [], local, undefined, undefined, apps);
      const [page, sheet] = plan.steps ?? [];
      assert.equal(plan.steps?.length, 2, plan.reply);
      assert.deepEqual(page, { kind: "browser", target: url.href, ...(browser ? { browser } : {}) });
      assert.ok(sheet.kind === "exportLinks" && sheet.target === app.id && sheet.limit === count && !sheet.rankByViews && !sheet.includeViews,
        JSON.stringify(sheet));
    } catch (error) { failures.push(text + " → " + String(error).slice(0, 230)); }
  }
  t.diagnostic("Unique sentences " + seen.size + ", failures " + failures.length);
  assert.ok(seen.size > 1400);
  assert.equal(failures.length, 0, failures.slice(0, 5).join("\n"));
});

test("unrelated app actions cannot become exports or reuse a different app's controls (seed " + seed + ")", async () => {
  const random = (items: string[], n: number) => items[((seed ^ n) >>> 0) % items.length];
  const desktop = [...apps, { name: "Sketch Book", id: "org.fixture.Sketch", active: true }];
  for (let i = 0; i < 240; i++) {
    const app = desktop[(seed + i) % desktop.length];
    const verb = random(["remove", "delete", "buy", "archive", "hide", "inspect", "select"], i);
    const noun = random(["those links", "them", "the first result", "the selected rows"], i * 7);
    const text = "Search for sample " + i + " and then " + verb + " " + noun + " in " + app.name;
    assert.deepEqual((await resolveMasterRequest(text, config, [], local, undefined, undefined, desktop)).steps,
      [{ kind: "operate", target: app.id, goal: text }], text);
  }
});
