import type { AuthSession } from "../auth.js";
import { bobDatabase, readBobSettings } from "../control-center/bob-store.js";
import { otherPersonsMachine } from "../control-center/clusters-data.js";
import { systemMessages, type SystemMessage } from "../control-center/system-messages.js";
import { productionGuardCoverage } from "../guardian/settings.js";
import { peerAway } from "../peer-presence.js";
import { collectSubscriptionDetections } from "../subscription-detection.js";
import { projectsWithSharedNames } from "./projects.js";
import { bobDecisionModel } from "./bob.js";
import { waitingFrameworkUpdate } from "./aidlc-framework.js";
import { loadBoard } from "./control-center-board.js";
import { listRuntimePeers } from "./runtime-peers.js";
import { measureOperation } from "./performance-diagnostics.js";

/**
 * What is wrong with this installation, found now: the messages the control center's list shows first. Each is read from
 * the same facts the rest of the app acts on (the keys projects have attached, Guardian's settings, Claude's own sign-in
 * status, which machines answer), so a message is there exactly while its cause is.
 */
async function guardianFacts(projects: Array<{ id: string; name: string }>) {
  const { status, coveredBy, uncovered } = await productionGuardCoverage(projects);
  return { guardian: status, guardianCoveredBy: coveredBy, guardianUncovered: uncovered };
}

export async function loadSystemMessages(session: AuthSession): Promise<SystemMessage[]> {
  const [projects, db, detections, peers, theirs] = await Promise.all([
    projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }),
    bobDatabase(),
    measureOperation("control_center.system.subscriptions", () => collectSubscriptionDetections()),
    listRuntimePeers(),
    otherPersonsMachine(),
  ]);
  const away = peers.filter((peer) => !theirs(peer.id) && peerAway(peer.id));
  const settings = readBobSettings(db, session.accountId);
  const claude = detections.find((detection) => detection.harnessId === "claude");
  // The board is built only to count the conversations of a machine that is away, and most of the time none is: it
  // was built on every look, and waited for other machines, so the Inbox's system line took 2 s on average and up to 28 s.
  const [cards, decisionModel, guardian] = await Promise.all([
    away.length ? measureOperation("control_center.system.board", async () => (await loadBoard(session)).cards) : Promise.resolve([]),
    measureOperation("control_center.system.decision_model", () => bobDecisionModel(projects, settings)),
    guardianFacts(projects),
  ]);
  const update = waitingFrameworkUpdate();
  return systemMessages({
    aidlcUpdate: update && projects.some((project) => project.id === update.projectId) ? update : null,
    classifier: settings.classifier,
    decisionModelReady: Boolean(decisionModel),
    ...guardian,
    claudeSignedOut: claude?.status === "unavailable" && claude.message.startsWith("Claude is not signed in"),
    machinesAway: away.map((peer) => ({ id: peer.id, name: peer.name, conversations: cards.filter((card) => card.executionNodeId === peer.id).length })),
  });
}
