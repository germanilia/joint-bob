import type { ActingAccount } from "../account-context.js";
import { listLocalUsers } from "../auth.js";
import { getClusterNode } from "../cluster.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { adminAccountId } from "../ownership.js";
import { accountSnapshotFor } from "../user-replication.js";
import { ensureRoamingSchema } from "./roaming.js";

/**
 * The person a peer names as the one asking, in a request it signed. A peer may name only
 * someone whose home it is, one of our people who signed in on it (as for live projects),
 * or, when it is the admin's own twin, the admin. Anyone else is unknown.
 */
export async function forwardedAccount(sender: string, accountId: string): Promise<ActingAccount | undefined> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const user = listLocalUsers().find((candidate) => candidate.accountId === accountId && !candidate.disabled);
  if (user) {
    ensureRoamingSchema(db);
    const ownTwin = user.role === "admin" && accountId === adminAccountId(db) && isTrustedTwin(db, local.id, sender);
    const signedInThere = Boolean(db.prepare("SELECT 1 FROM account_roaming_nodes WHERE account_id = ? AND node_id = ?").get(accountId, sender))
      && accountSnapshotFor(db, local.id, sender).accounts.some((account) => account.accountId === accountId && (user.role === "admin" || account.clusterIds.length > 0));
    if (!ownTwin && !signedInThere) return undefined;
    return { accountId, userId: user.userId, username: user.username, email: user.email, role: user.role, isRemoteLogin: false, homeNodeId: null };
  }
  const visitor = db.prepare("SELECT id, username, email, role FROM users WHERE account_id = ? AND home_node_id = ? AND disabled = 0").get(accountId, sender) as { id: string; username: string; email: string | null; role: ActingAccount["role"] } | undefined;
  return visitor && { accountId, userId: visitor.id, username: visitor.username, email: visitor.email, role: visitor.role, isRemoteLogin: true, homeNodeId: sender };
}
