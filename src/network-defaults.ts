import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import tls from "node:tls";
import { Worker } from "node:worker_threads";

/**
 * Minimum per-address timeout for Node's Happy Eyeballs (autoSelectFamily) connects.
 * Node's default (250 ms on Node 22, 500 ms on Node 24+) aborts dual-stack TCP handshakes
 * to high-RTT hosts such as api.z.ai before the IPv4 SYN-ACK returns, failing with
 * AggregateError (ETIMEDOUT) when IPv6 is unreachable.
 */
export const MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 3_000;

export function configureNetworkDefaults(): void {
  if (getDefaultAutoSelectFamilyAttemptTimeout() < MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS) {
    setDefaultAutoSelectFamilyAttemptTimeout(MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS);
  }
}

/**
 * A company's own GitLab often has a certificate from the company's authority: the operating system trusts it, Node by
 * default does not. A Mac takes up to 15 seconds to list the authorities it trusts, so a thread of its own does that and
 * nothing waits for it. Node 24.0 to 24.4 cannot change the list.
 */
export function trustSystemAuthorities(): void {
  if (!tls.setDefaultCACertificates) return;
  const listing = new Worker('require("node:worker_threads").parentPort.postMessage(require("node:tls").getCACertificates("system"))', { eval: true });
  listing.unref();
  listing.once("message", (system: string[]) => tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...system]));
  listing.once("error", error => console.error("Could not list the certificate authorities this system trusts:", error));
}
