/**
 * Tournament, admission and match state machines (`TRN-1`, `TRN-4`, `TRN-7`;
 * TASK-244a, PDD §8.14).
 *
 * One transition table per machine, read by the API before every write and by
 * the clients to draw only the actions a state allows. Payment is its own
 * machine (`TOURNAMENT_PAYMENT_STATES`): a refund never changes admission by
 * itself, and a confirmed entry is never "paid" by a redirect.
 */

import { z } from 'zod';

export const TOURNAMENT_STATUSES = [
  'draft',
  'published',
  'registration_open',
  'registration_closed',
  'draw_locked',
  'live',
  'completed',
  'cancelled',
  'archived',
] as const;
export const TournamentStatusSchema = z.enum(TOURNAMENT_STATUSES);
export type TournamentStatus = z.infer<typeof TournamentStatusSchema>;

export const TOURNAMENT_TRANSITIONS: Readonly<
  Record<TournamentStatus, readonly TournamentStatus[]>
> = {
  draft: ['published', 'cancelled'],
  published: ['registration_open', 'cancelled'],
  registration_open: ['registration_closed', 'cancelled'],
  registration_closed: ['registration_open', 'draw_locked', 'cancelled'],
  draw_locked: ['live', 'cancelled'],
  live: ['completed', 'cancelled'],
  completed: ['archived'],
  cancelled: ['archived'],
  archived: [],
};

export const ADMISSION_STATES = [
  'pending_partner',
  'pending_payment',
  'waitlisted',
  'offered',
  'confirmed',
  'withdrawn',
  'disqualified',
] as const;
export const AdmissionStateSchema = z.enum(ADMISSION_STATES);
export type AdmissionState = z.infer<typeof AdmissionStateSchema>;

export const ADMISSION_TRANSITIONS: Readonly<Record<AdmissionState, readonly AdmissionState[]>> = {
  pending_partner: ['pending_payment', 'confirmed', 'waitlisted', 'withdrawn'],
  pending_payment: ['confirmed', 'withdrawn'],
  waitlisted: ['offered', 'withdrawn'],
  offered: ['pending_payment', 'confirmed', 'waitlisted', 'withdrawn'],
  confirmed: ['withdrawn', 'disqualified'],
  withdrawn: [],
  disqualified: [],
};

/** Admission states that hold a place in the division's capacity. */
export const ADMISSION_HOLDS_PLACE: ReadonlySet<AdmissionState> = new Set([
  'pending_partner',
  'pending_payment',
  'offered',
  'confirmed',
]);

export const TOURNAMENT_PAYMENT_STATES = [
  'not_required',
  'pending',
  'paid',
  'refund_pending',
  'refunded',
  'failed',
] as const;
export const TournamentPaymentStateSchema = z.enum(TOURNAMENT_PAYMENT_STATES);
export type TournamentPaymentState = z.infer<typeof TournamentPaymentStateSchema>;

export const TOURNAMENT_PAYMENT_TRANSITIONS: Readonly<
  Record<TournamentPaymentState, readonly TournamentPaymentState[]>
> = {
  not_required: [],
  pending: ['paid', 'failed'],
  paid: ['refund_pending', 'refunded'],
  refund_pending: ['refunded', 'paid'],
  refunded: [],
  failed: ['pending'],
};

export const TOURNAMENT_MATCH_STATUSES = [
  'unassigned',
  'scheduled',
  'called',
  'in_progress',
  'awaiting_confirmation',
  'disputed',
  'final',
  'void',
] as const;
export const TournamentMatchStatusSchema = z.enum(TOURNAMENT_MATCH_STATUSES);
export type TournamentMatchStatus = z.infer<typeof TournamentMatchStatusSchema>;

export const TOURNAMENT_MATCH_TRANSITIONS: Readonly<
  Record<TournamentMatchStatus, readonly TournamentMatchStatus[]>
> = {
  unassigned: ['scheduled', 'awaiting_confirmation', 'final', 'void'],
  scheduled: ['unassigned', 'called', 'awaiting_confirmation', 'final', 'void'],
  called: ['scheduled', 'in_progress', 'awaiting_confirmation', 'final', 'void'],
  in_progress: ['awaiting_confirmation', 'final', 'void'],
  awaiting_confirmation: ['final', 'disputed'],
  disputed: ['final', 'void'],
  final: [],
  // TASK-245a (q1375): only a double elimination's conditional reset leaves `void` — re-opened
  // by the seat planner when a correction to the first grand final makes it needed again.
  void: ['unassigned', 'scheduled'],
};

/** Whether a machine allows `from → to`. */
export function canTransition<S extends string>(
  table: Readonly<Record<S, readonly S[]>>,
  from: S,
  to: S,
): boolean {
  return table[from].includes(to);
}
