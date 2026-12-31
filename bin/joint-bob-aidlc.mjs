#!/usr/bin/env node
// Tells Joint Bob which AI-DLC stage the caller's conversation is at, for the progress bar the person watches.
const usage = 'Usage: joint-bob-aidlc status | stage <stage> <pending|active|waiting|done|skipped> [--note TEXT] | track <name> [--depth minimal|standard|comprehensive]';

function command([action, ...args]) {
  const option = (name) => {
    const at = args.indexOf(name);
    if (at < 0) return undefined;
    const [, value] = args.splice(at, 2);
    if (value === undefined) throw new Error(usage);
    return value;
  };
  if (action === "status" && !args.length) return { action };
  if (action === "stage") {
    const note = option("--note");
    if (args.length === 2) return { action, stage: args[0], status: args[1], note };
  }
  if (action === "track") {
    const depth = option("--depth");
    if (args.length === 1) return { action, track: args[0], depth };
  }
  throw new Error(usage);
}

async function main() {
  const body = command(process.argv.slice(2));
  const url = process.env.JOINT_BOB_AIDLC_URL;
  const token = process.env.JOINT_BOB_AIDLC_TOKEN;
  if (!url || !token) throw new Error("AI-DLC progress is unavailable outside a Joint Bob conversation of an AI-DLC project");
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "AI-DLC progress command failed");
  console.log(JSON.stringify(result));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "AI-DLC progress command failed");
  process.exitCode = 1;
});
