#!/usr/bin/env node
import { readFile } from "node:fs/promises";

async function main() {
  const [action, key, file, ...extra] = process.argv.slice(2);
  if (!key || extra.length || !(action === "send" && file || action === "status" && !file))
    throw new Error('Usage: node "$JOINT_BOB_REPORT_CLI" send EVENT_KEY FILE | status EVENT_KEY');
  const { JOINT_BOB_REPORT_URL: url, JOINT_BOB_REPORT_TOKEN: token } = process.env;
  if (!url || !token) throw new Error("Reporting is unavailable for this run");
  const body = file ? { action, key, text: await readFile(file, "utf8") } : { action, key };
  const response = await fetch(url, {
    method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Report request failed (${response.status})`);
  console.log(JSON.stringify(result));
  if (result.state !== "confirmed") process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
