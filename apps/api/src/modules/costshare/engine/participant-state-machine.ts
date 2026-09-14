/**
 * PDD §8.2's participant machine as a pure function (`CS-5`, `CS-6`, `CS-7`).
 *
 * ```
 * Invited ──approve──▶ Accepted
 *    │──reject───────▶ Rejected
 *    └──counter──────▶ CounterProposed ──organizer approve──▶ Accepted
 *                                      └─organizer reject──▶ Invited (round_no++) until max_rounds → Rejected
 * ```
 *
 * A round is one invitation the participant may answer. Round 1 is the one
 * sent; each organizer rejection of a counter-proposal opens the next, and a
 * rejection in round `maxRounds` ends the negotiation with `Rejected`. So the
 * round number never exceeds `maxRounds` — the property the tests hold.
 * P47 persists rounds in `proposal_rounds` and adds two moves §8.2 does not
 * draw: `terms_changed` (Accepted → Invited, when an approved counter-proposal
 * moved this participant's share) and `round_expired` (CounterProposed →
 * Rejected, when the organizer let the round lapse) — ADR-055, q250, q251.
 */

import {
  PARTICIPANT_TRIGGER_RULES,
  type EventParticipantStatus,
  type ParticipantTrigger,
} from '@jeiger/contracts';

export interface ParticipantMove {
  readonly to: EventParticipantStatus;
  readonly round: number;
}

export function nextParticipantState(
  from: EventParticipantStatus,
  trigger: ParticipantTrigger,
  rounds: { readonly round: number; readonly maxRounds: number },
): ParticipantMove | null {
  if (!Number.isInteger(rounds.maxRounds) || rounds.maxRounds < 1) {
    throw new RangeError(`maxRounds must be a positive integer, not ${rounds.maxRounds}`);
  }
  if (!Number.isInteger(rounds.round) || rounds.round < 1 || rounds.round > rounds.maxRounds) {
    throw new RangeError(`round ${rounds.round} is outside 1..${rounds.maxRounds}`);
  }
  if (!PARTICIPANT_TRIGGER_RULES[trigger].from.includes(from)) return null;

  switch (trigger) {
    case 'approve':
    case 'organizer_approve': {
      return { to: 'Accepted', round: rounds.round };
    }
    case 'reject':
    case 'round_expired': {
      return { to: 'Rejected', round: rounds.round };
    }
    case 'terms_changed': {
      // A re-invitation for a changed share is not a new round (ADR-055 §2).
      return { to: 'Invited', round: rounds.round };
    }
    case 'counter': {
      return { to: 'CounterProposed', round: rounds.round };
    }
    case 'organizer_reject': {
      return rounds.round >= rounds.maxRounds
        ? { to: 'Rejected', round: rounds.round }
        : { to: 'Invited', round: rounds.round + 1 };
    }
  }
}
