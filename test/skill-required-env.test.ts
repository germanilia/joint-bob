import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { skillRequiredEnv } from "../src/resource-activation.ts";

test("a skill's required variables come from its frontmatter, without the optional ones", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "skill-env-"));
  try {
    const manifest = path.join(folder, "SKILL.md");
    await writeFile(manifest, "---\nname: mail\nrequires:\n  env:\n    - name: MAIL_JSON\n    - name: MAIL_ROOT\n      required: false\n---\n# mail\n");
    assert.deepEqual(skillRequiredEnv(folder), ["MAIL_JSON"]);
    assert.deepEqual(skillRequiredEnv(manifest), ["MAIL_JSON"]);
    await writeFile(manifest, "---\nname: mail\n---\n");
    assert.deepEqual(skillRequiredEnv(folder), []);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
