/**
 * `EVENT_GAME_CANCEL` — "Cancel the date" from the loser's pop-up (TASK-211 ·
 * `RPS-5`, PRD §12 q1338 amendment d).
 *
 * The loser of a Date Event's game may end the date instead of paying, whether
 * they are the organizer or the invitee. That is the event module's own cancel
 * — status `cancelled`, the cancel cutoff, an audit row naming the account, and
 * `event.cancelled`, which cost share already answers with the existing
 * `organizer_cancel` transition (`PartiallyAccepted → Cancelled`). No new event
 * state, and a sibling of `EVENT_NEGOTIATION` rather than one more method on
 * it, as `EVENT_SEND_PUBLICATION` is.
 *
 * There is no edit check: the invitee cannot edit the event. **The caller has
 * proved, against its own rows, that this account is the one the result
 * asked.**
 */

export type GameCancelOutcome = 'cancelled' | 'not_cancellable' | 'not_found';

export interface EventGameCancelPort {
  /**
   * `not_cancellable` — the cutoff has passed, or the event is no longer
   * published; `not_found` — no such event. Never throws for those.
   */
  cancelAsGameLoser(eventId: string, userId: string, reason: string): Promise<GameCancelOutcome>;
}

export const EVENT_GAME_CANCEL = Symbol.for('jeiger:event:game-cancel');
