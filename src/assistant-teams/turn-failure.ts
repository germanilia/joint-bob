import { listTurnFailures } from '../turn-failures.js';
import { readAssignmentTrace } from './proposals.js';
import { teamAssignmentDestination } from './runtime.js';
import type { TeamAssignment } from './store.js';

/** How long to wait before each automatic retry of a turn the model provider was too busy to answer. */
export const TURN_RETRY_DELAYS_MS = [30_000, 120_000, 300_000];
const PROVIDER_BUSY = /overloaded|too many requests|rate.?limit|service unavailable|temporarily unavailable|\b(502|503|529)\b/i;

// A harness that is not signed in on the host (Antigravity, Claude, Kiro, a profile) answers with this. The
// error comes back over the conversation's socket as a plain Error, so only its text tells it apart.
const SIGN_IN_NEEDED = /not signed in on this node|sign in to .+ on this node/i;

/** Whether a team turn stopped because its harness needs the person to sign in on the host: a warning, not a fault. */
export function teamTurnNeedsSignIn(error: unknown): boolean {
  return error instanceof Error && SIGN_IN_NEEDED.test(error.message);
}

// The host stopping a turn to install an update (StoppedForUpdateError) also arrives as a plain Error over the socket.
// fix: "Team chief turn failed Error: Joint Bob stopped Claude to install an update" (joint-bob-contigos 2.369.2, 2026-12-12).
const STOPPED_FOR_UPDATE = /^Joint Bob stopped .+ to install an update$/;

/** Whether a team turn stopped because its host installed an update: a warning, not a fault. */
export function teamTurnStoppedForUpdate(error: unknown): boolean {
  return error instanceof Error && STOPPED_FOR_UPDATE.test(error.message);
}

export interface TeamTurnFailure { error: string; retryable: boolean }

/**
 * Why a team turn that started at `since` ended without a result, as its model provider reported it.
 * It is retryable only when the provider was busy and the turn called no tool, so running it again repeats nothing.
 */
export async function teamTurnFailure(assignment: TeamAssignment, since: string): Promise<TeamTurnFailure | null> {
  const { destination } = await teamAssignmentDestination(assignment);
  const failure = listTurnFailures(destination.engine, destination.sessionId).filter(item => item.failedAt >= since).at(-1);
  if (!failure) return null;
  const trace = await readAssignmentTrace(assignment.teamId, assignment, destination.sessionId);
  return { error: failure.error, retryable: PROVIDER_BUSY.test(failure.error) && trace?.toolCallCount === 0 };
}
