import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import tls from "node:tls";

/**
 * Minimum per-address timeout for Node's Happy Eyeballs (autoSelectFamily) connects.
 * Node's default (250 ms on Node 22, 500 ms on Node 24+) aborts dual-stack TCP handshakes
 * to high-RTT hosts such as api.z.ai before the IPv4 SYN-ACK returns, failing with
 * AggregateError (ETIMEDOUT) when IPv6 is unreachable.
 */
export const MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 3_000;

export function configureNetworkDefaults(): void {
  // A company's own GitLab often has a certificate from the company's authority: the operating system trusts it, Node by
  // default does not. Node 24.0 to 24.4 cannot change the list.
  if (tls.setDefaultCACertificates) tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]);
  if (getDefaultAutoSelectFamilyAttemptTimeout() < MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS) {
    setDefaultAutoSelectFamilyAttemptTimeout(MIN_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS);
  }
}
