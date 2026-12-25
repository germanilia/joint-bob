// Bob Master's helper loads parts of the server to reach the models of a connection. It then watched every project's conversations as well,
// which took more than half a processor core, and its answers came too late.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

test("conversations are watched once the server starts, and not by a program that only loads its modules", async () => {
  const { resolveDataDirectory } = await import("../src/data-directory.js"), { addProject, listProjects } = await import("../src/store.js");
  const folder = path.join(resolveDataDirectory(), "boats");
  await mkdir(folder, { recursive: true });
  await addProject("Boats", folder);
  await import("../src/bob-master/connections.js");
  const { sessionWatcher, startSessionWatchers } = await import("../src/server/chat.js");
  const watched = () => (sessionWatcher as unknown as { projects: Map<string, unknown> }).projects.size;
  try {
    await listProjects();
    await new Promise(done => setTimeout(done, 200));
    assert.equal(watched(), 0);
    startSessionWatchers();
    for (let waited = 0; !watched() && waited < 5_000; waited += 50) await new Promise(done => setTimeout(done, 50));
    assert.equal(watched(), 1);
  } finally { sessionWatcher.close(); }
});
