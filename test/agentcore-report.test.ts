import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { test } from "node:test";
import { RemoteRun } from "../src/agentcore/runs.js";
import type { ExecutorLink } from "../src/agentcore/executor-link.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { createWebhook, webhookInputSchema } from "../src/webhooks.js";
import { automationResourceContext } from "../src/server/automation-context.js";
import { setAutomationTeamReport } from "../src/server/automation-team-reports.js";
import { saveSecretAccount } from "../src/secrets.js";
import { fixture } from "./assistant-team-fixture.js";

test("only a live AgentCore run may send to its configured group through the internal CLI", async () => {
  const server = createServer((await import("../src/app.js")).createApp());
  const f = await fixture();
  const account = await saveSecretAccount({ label: "Fixture", provider: "custom", variables: [
    { name: "FIXTURE_TOKEN", kind: "value", value: "synthetic-test-value" },
  ] });
  const { webhook } = createWebhook(await clusterV2Database(), webhookInputSchema.parse({
    name: "Report", target: { kind: "project", projectId: f.team.projectId }, runInWorktree: true, secretAccountIds: [account.id], executionTarget: "agentcore",
  }));
  const cwd = mkdtempSync(path.join(tmpdir(), "jb-report-"));
  const run = new RemoteRun({} as ExecutorLink, cwd);
  const original = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1:")) return original(url, init);
    if (!String(url).endsWith("/sendMessage")) throw new Error("Unexpected external request");
    sends++;
    return Response.json({ ok: true, result: { message_id: 42 } });
  };
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const session = "automated";
  run.bind(f.team.projectId, session);
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/webhook-agent/report`;
    assert.doesNotMatch(await automationResourceContext(webhook.id, undefined, run), /JOINT_BOB_REPORT_CLI/);
    assert.equal((await run.environment({}, "pi")).JOINT_BOB_REPORT_CLI, undefined);
    await setAutomationTeamReport("webhook", webhook.id, f.team.id, "-1", null, false, true);
    assert.match(await automationResourceContext(webhook.id, undefined, run), /JOINT_BOB_REPORT_CLI/);
    assert.equal((await run.environment({}, "setup")).JOINT_BOB_REPORT_CLI, undefined);
    const env = await run.environment({}, "pi");
    assert.ok(env.JOINT_BOB_AGENTCORE_SECRETS_TOKEN);
    const selection = url.replace(/report$/, "secrets");
    const select = (accountId?: string) => fetch(selection, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.JOINT_BOB_AGENTCORE_SECRETS_TOKEN}` },
      body: JSON.stringify(accountId ? { accountId } : {}),
    });
    const accounts = await (await select()).json();
    assert.deepEqual(accounts.map((a: { id: string }) => a.id), [account.id]);
    assert.doesNotMatch(JSON.stringify(accounts), /synthetic-test-value/);
    const selected = await (await select(account.id)).json();
    assert.equal(selected.values.FIXTURE_TOKEN, "synthetic-test-value");
    assert.equal((await select(crypto.randomUUID())).status, 403);
    const post = (body: object) => fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.JOINT_BOB_REPORT_TOKEN}` },
      body: JSON.stringify(body),
    });
    const command = { action: "send", key: "incident", text: "Investigate" };
    assert.equal((await post({ ...command, chatId: "-2" })).status, 400);
    const file = path.join(cwd, "report.md");
    writeFileSync(file, command.text);
    const cli = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, [env.JOINT_BOB_REPORT_CLI, ...args],
        { env: { ...env, JOINT_BOB_REPORT_URL: url } });
      return JSON.parse(stdout);
    };
    assert.deepEqual(await cli("send", command.key, file), { state: "confirmed", receipts: [42] });
    assert.deepEqual(await cli("status", command.key), { state: "confirmed", receipts: [42] });
    run.unbind(f.team.projectId, session);
    assert.equal((await post(command)).status, 401);
    assert.equal((await select(account.id)).status, 401);
    assert.equal(sends, 1);
  } finally {
    run.unbind(f.team.projectId, session);
    rmSync(cwd, { recursive: true, force: true });
    globalThis.fetch = original;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
