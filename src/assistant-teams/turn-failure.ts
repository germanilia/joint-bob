import { listTurnFailures } from '../turn-failures.js';
import { readAssignmentTrace } from './proposals.js';
import { teamAssignmentDestination } from './runtime.js';
import type { TeamAssignment } from './store.js';

/** How long to wait before each automatic retry of a turn the model provider was too busy to answer. */
export const TURN_RETRY_DELAYS_MS = [30_000, 120_000, 300_000];
const PROVIDER_BUSY = /overloaded|too many requests|rate.?limit|service unavailable|temporarily unavailable|\b(502|503|529)\b/i;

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
