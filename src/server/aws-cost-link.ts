// Asks another machine about the AWS costs of a project that both share, signed.
import { getClusterNode, type ClusterPeer } from "../cluster.js";
import { signClusterRequest } from "../cluster-protocol.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { peerFetch } from "../relay/transport.js";

export class AwsCostError extends Error {
  readonly expose = true;
  constructor(readonly status: number, message: string) { super(message); this.name = "AwsCostError"; }
}

/** Where a machine takes a command, where it takes an alert for the people who use it, and where it names the projects it follows. */
export const COMMANDS = "/api/cluster/v2/aws-costs", ALERTS = `${COMMANDS}/alert`, PROJECTS = `${COMMANDS}/projects`;

/** What a proxy or the relay answers for a machine it could not reach. */
const GATEWAY_FAILURES = new Set([502, 503, 504]);

/** Answers what the machine does, or throws why it did not. */
export async function askMachine(peer: ClusterPeer, address: string, question: object, patienceMs = 20_000): Promise<unknown> {
  const local = await getClusterNode(), body = Buffer.from(JSON.stringify(question));
  let reply: Awaited<ReturnType<typeof peerFetch>>;
  try {
    reply = await peerFetch(new URL(address, peer.url), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(patienceMs), body,
      headers: { "Content-Type": "application/json", Authorization: signClusterRequest(await clusterV2Database(), local.id, peer.id, "POST", address, body) },
    }, peer.id);
  } catch { throw new AwsCostError(503, `${peer.name} did not answer`); }
  if (reply.ok) return reply.json();
  // An older Joint Bob answers an address it does not know with a page, and so does a proxy or the relay in front of a
  // machine that is restarting or away: that machine did not answer.
  const { error } = await reply.json().catch(() => ({})) as { error?: string };
  if (!error && GATEWAY_FAILURES.has(reply.status)) throw new AwsCostError(503, `${peer.name} did not answer`);
  throw new AwsCostError(reply.status, error ?? `${peer.name} refused the request`);
}
