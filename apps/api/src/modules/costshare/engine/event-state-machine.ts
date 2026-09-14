/**
 * PDD §8.1's machine as two pure functions (`CS-7`). The table is
 * `EVENT_STATE_TRIGGER_RULES` in `@jeiger/contracts`; this file only reads it,
 * and decides which trigger a set of participant answers amounts to.
 */

import {
  EVENT_STATE_TRIGGER_RULES,
  type EventParticipantStatus,
  type EventState,
  type EventStateTrigger,
} from '@jeiger/contracts';

/** Where `trigger` takes an event in `from`, or `null` when it may not fire there. */
export function nextEventState(from: EventState, trigger: EventStateTrigger): EventState | null {
  const rule = EVENT_STATE_TRIGGER_RULES[trigger];
  return rule.from.includes(from) ? rule.to : null;
}

/**
 * What the participants' answers mean for the event, after one of them changed.
 *
 * - Everyone rejected → `all_rejected`.
 * - Everyone accepted → `all_accepted`, **unless the apportionment is deferred**
 *   (`RPS_CHALLENGE`): an accepted challenge is not a confirmed date until the
 *   game binds the shares (RPS-5), so it only reaches `PartiallyAccepted` and
 *   waits for `rps_resolved` (PRD §12 q236).
 * - Somebody accepted while the event is still `Sent` → `first_accept`.
 * - Otherwise nothing. A mix of acceptances and rejections with nobody left to
 *   answer stays `PartiallyAccepted` until the organizer cancels or the
 *   invitations expire — §8.1 confirms on "all accepted" (q237).
 *
 * The caller still passes the result through `nextEventState`, which refuses a
 * trigger the current state cannot take.
 */
export function triggerForAnswers(
  state: EventState,
  statuses: readonly EventParticipantStatus[],
  deferred: boolean,
): EventStateTrigger | null {
  if (statuses.length === 0) return null;
  if (statuses.every((status) => status === 'Rejected')) return 'all_rejected';
  if (!deferred && statuses.every((status) => status === 'Accepted')) return 'all_accepted';
  if (state === 'Sent' && statuses.includes('Accepted')) return 'first_accept';
  return null;
}
