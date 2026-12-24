// The automation editor reads its list, options and projects from the machine that owns the automation. When that
// machine is away the server answers 503 and the editor says so in place with a Retry button, so the 503 must not
// also raise an error toast and an error report (reported as "Could not complete GET /api/automations/options").
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the editor's machine load handles an away machine in place", async () => {
  const source = await readFile(new URL("../public/app/automation-editor.js", import.meta.url), "utf8");
  const load = source.slice(source.indexOf("async function loadMachine()"), source.indexOf("let loadMessage"));
  assert.match(load, /const request = \{ signal: AbortSignal\.timeout\(20_000\), quietStatuses: \[503\] \};/);
  for (const route of ['endpoint("")', 'endpoint("/options")', 'endpoint("/projects")']) assert.ok(load.includes(`api(${route}, request)`), route);
  assert.match(source, /loadMessage = `Could not load automation settings: \$\{errorText\(error\)\}`;/);
  assert.match(source, /makeButton\("Retry", "automation-load-retry"/);
});

test("an agent that cannot run its model is told beside the split button, without a toast or an error report", async () => {
  const source = await readFile("public/app/automation-editor.js", "utf8");
  const split = source.slice(source.indexOf('ctx.endpoint("/plan/draft")'), source.indexOf("const addPhaseBtn"));
  assert.match(split, /quietStatuses: \[422\]/);
  assert.match(split, /showStatus\(planStatus, error\.status === 422 \? error\.cause\.message : errorText\(error\), "error"\)/);
});
