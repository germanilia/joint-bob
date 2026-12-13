// Real automations on real AgentCore, one per harness, through the same executeCronRun a schedule uses.
// Run against a COPY of the data directory so the real node never sees the scratch project or runs:
//   CLONE=$(mktemp -d) && cp -cR ~/.joint-bob/. "$CLONE"   (APFS clone: instant)
//   JOINT_BOB_DATA_DIR=$CLONE node "$JOINT_BOB_SECRET_CLI" run <aws account> -- node --import tsx scripts/agentcore-live-e2e.ts <harness> <provider profile id> [model provider] [model id]
// PORT must be set (not the installed node's 8790): agents reach this server by it.
// The AWS account only has to exist in the copied secrets store (agentcore.json names it).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getClusterNode } from "../src/cluster.js";
import { cronStore } from "../src/cron.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import "../src/server.js";
import { executeCronRun } from "../src/server/cron.js";
import { harnessSessions } from "../src/server/harness-sessions.js";
import { server } from "../src/server/state.js";
import { setScopeSecretAccounts } from "../src/secrets.js";
import { addProject } from "../src/store.js";

const [harness, profileId, modelProvider, modelId] = process.argv.slice(2);
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

const root = mkdtempSync(path.join(os.tmpdir(), "jb-live-e2e-"));
// LIVE_CHECKOUT: a checkout whose origin is an https remote (e.g. a private GitHub repo) already holding main;
// LIVE_GITHUB_ACCOUNT: the secret account whose GH_TOKEN the microVM pushes with. Without them a local bare origin is used.
const checkout = process.env.LIVE_CHECKOUT ?? path.join(root, "project");
if (!process.env.LIVE_CHECKOUT) {
  const origin = path.join(root, "origin.git");
  git(root, "init", "--bare", "-b", "main", origin);
  mkdirSync(checkout);
  git(checkout, "init", "-b", "main");
  git(checkout, "remote", "add", "origin", origin);
  writeFileSync(path.join(checkout, "README.md"), "# fixture\n");
  git(checkout, "add", ".");
  git(checkout, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init");
  git(checkout, "push", "-u", "origin", "main");
}

await new Promise<void>((resolve) => server.listen(Number(process.env.PORT), "127.0.0.1", resolve));
const project = await addProject(`AgentCore live ${harness}`, checkout);
if (process.env.LIVE_GITHUB_ACCOUNT) await setScopeSecretAccounts("project", project.id, [process.env.LIVE_GITHUB_ACCOUNT]);
const node = await getClusterNode();
const db = new DatabaseSync(path.join(resolveDataDirectory(), "node.db"), { readOnly: true });
const owner = (db.prepare("SELECT owner FROM provider_profiles WHERE id=?").get(profileId) as { owner: string } | undefined)?.owner;
db.close();
if (!owner) throw new Error(`profile ${profileId} not found`);

const prompt = process.env.LIVE_PROMPT ?? "Run `uname -sm` and `ls /opt/joint-bob | head -3` in the shell, write both outputs to proof.txt in the current folder, then reply with the uname output only." + (process.env.LIVE_CHECKOUT ? ` Also commit proof.txt and publish it with \`git push origin HEAD:refs/heads/${harness === "codex" ? "main" : `agentcore-live-${harness}`}\` (no local branch is needed).` : "");
// LIVE_WEBHOOK=1: the same prompt as a webhook automation, called over HTTP like a real sender.
if (process.env.LIVE_WEBHOOK) {
  const { createWebhook, webhookDeliveries, webhookInputSchema } = await import("../src/webhooks.js");
  const hookDb = new DatabaseSync(path.join(resolveDataDirectory(), "node.db"));
  hookDb.exec("PRAGMA busy_timeout = 30000");
  const input = webhookInputSchema.parse({
    name: `AgentCore webhook ${harness}`, target: { kind: "project", projectId: project.id, engine: harness }, context: prompt, executionTarget: "agentcore",
    providerProfileId: profileId, creatorAccountId: owner, ...(modelId ? { model: { provider: modelProvider, modelId } } : {}),
  });
  const { webhook, secret } = createWebhook(hookDb, input);
  const response = await fetch(`http://127.0.0.1:${process.env.PORT}/hooks/${secret}`, { method: "POST", body: JSON.stringify({ hello: "world" }) });
  console.log("webhook accepted", response.status);
  const hookBegan = Date.now();
  let final = "";
  while (!final && Date.now() - hookBegan < 480_000) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    for (const shared of harnessSessions.values()) for (const event of (shared as { liveEvents?: Array<{ type?: string; text?: string }> }).liveEvents ?? []) if (event.type === "assistantFinal") final = event.text ?? "(empty)";
  }
  console.log(JSON.stringify({ harness, webhook: true, status: final ? "answered" : "timed out", final: final.slice(0, 300), deliveries: webhookDeliveries(hookDb, webhook.id), seconds: Math.round((Date.now() - hookBegan) / 1000) }));
  process.exit(final ? 0 : 1);
}
const task = cronStore().create({
  projectId: project.id, name: `AgentCore live ${harness}`, prompt, engine: harness as never, sessionId: null, ownerNodeId: node.id, enabled: true,
  runInWorktree: true, executionTarget: process.env.LIVE_LOCAL ? "local" : "agentcore", providerProfileId: profileId, creatorAccountId: owner, ...(modelId ? { model: { provider: modelProvider, modelId } } : {}),
  schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
} as never);
const run = cronStore().claim(task.id, node.id, task.nextRun)!;

const seen = new Set<string>();
const began = Date.now();
const watch = setInterval(() => {
  for (const shared of harnessSessions.values()) for (const event of (shared as { liveEvents?: unknown[] }).liveEvents ?? []) {
    const line = `event: ${JSON.stringify(event).slice(0, 700)}`;
    if (!seen.has(line)) console.log(`[${Math.round((Date.now() - began) / 1000)}s] ${line}`);
    seen.add(line);
  }
  for (const session of harnessSessions.values()) for (const message of session.session.messages) {
    const line = `${message.role}: ${JSON.stringify(message).slice(0, 600)}`;
    if (!seen.has(line)) console.log(`[${Math.round((Date.now() - began) / 1000)}s] ${line}`);
    seen.add(line);
  }
}, 500);
const started = Date.now();
await executeCronRun(task, run);
clearInterval(watch);
const finished = cronStore().history(task.id)[0];
console.log(JSON.stringify({ harness, status: finished.status, error: finished.error, seconds: Math.round((Date.now() - started) / 1000) }));
for (const line of seen) console.log(line);
process.exit(finished.status === "succeeded" ? 0 : 1);
