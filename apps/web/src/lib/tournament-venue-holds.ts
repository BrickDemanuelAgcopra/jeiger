/**
 * A tournament's requests to keep a round at a venue (TASK-247c · `TRN-6`,
 * `RST-7`; PRD §12 q1412, q1416, q1417): reading the organizer's request form,
 * and what the console may draw for a request it already made.
 *
 * A tournament names no venue, so the organizer picks the course or bowling
 * centre and the offer to hold (a venue type it offers) from the public venue
 * search, as one radio value `<businessId>:<venueTypeId>`; the API decides
 * whether that offer has a tee sheet or lanes to hold (`venue_hold_invalid`
 * with its `problem`). What may be withdrawn is the venue booking machine's
 * own answer (`canTransitionVenueBooking(status, 'cancelled')`), never a list
 * written here.
 */

import {
  IdSchema,
  TournamentVenueHoldInputSchema,
  canTransitionVenueBooking,
  type TournamentVenueHoldInput,
  type TournamentVenueHoldView,
} from '@jeiger/contracts';

/** The control names of the request form. */
export const VENUE_HOLD_FIELDS = {
  division: 'divisionId',
  round: 'round',
  offer: 'venueOffer',
} as const;

/** The query parameter of the venue search (a GET form over the public search). */
export const VENUE_SEARCH_PARAM = 'venueQ';

/** The most characters a venue search sends (the API's `q` bound). */
export const VENUE_SEARCH_MAX = 200;

/** The radio value naming a venue and one of its offers. */
export function venueOfferValue(businessId: string, venueTypeId: string): string {
  return `${businessId}:${venueTypeId}`;
}

/** The venue and offer a radio value names, or `null` when it names neither. */
export function venueOfferOf(value: unknown): TournamentVenueHoldInput | null {
  if (typeof value !== 'string') return null;
  const [businessId, venueTypeId, ...rest] = value.split(':');
  if (rest.length > 0) return null;
  const parsed = TournamentVenueHoldInputSchema.safeParse({ businessId, venueTypeId });
  return parsed.success ? parsed.data : null;
}

/** The venue search typed in the address bar, or `undefined` when there is none to run. */
export function venueSearchOf(raw: string | readonly string[] | undefined): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : undefined;
  if (value === undefined || value.length === 0) return undefined;
  return value.slice(0, VENUE_SEARCH_MAX);
}

export type VenueHoldRequestRead =
  | {
      readonly ok: true;
      readonly divisionId: string;
      readonly round: number;
      readonly input: TournamentVenueHoldInput;
    }
  | { readonly ok: false; readonly paths: readonly string[] };

/** The division, round and venue offer a request form names, or the boxes that are wrong. */
export function venueHoldRequestOf(form: FormData, rounds: number): VenueHoldRequestRead {
  const paths: string[] = [];
  const division = IdSchema.safeParse(form.get(VENUE_HOLD_FIELDS.division));
  if (!division.success) paths.push(VENUE_HOLD_FIELDS.division);
  const typed = form.get(VENUE_HOLD_FIELDS.round);
  const round = typeof typed === 'string' && /^\d+$/u.test(typed) ? Number(typed) : Number.NaN;
  if (!Number.isInteger(round) || round < 1 || round > rounds) {
    paths.push(VENUE_HOLD_FIELDS.round);
  }
  const offer = venueOfferOf(form.get(VENUE_HOLD_FIELDS.offer));
  if (offer === null) paths.push(VENUE_HOLD_FIELDS.offer);
  if (!division.success || offer === null || paths.length > 0) return { ok: false, paths };
  return { ok: true, divisionId: division.data, round, input: offer };
}

/** Whether the organizer may still withdraw a request (or an accepted hold). */
export function canWithdrawVenueHold(hold: Pick<TournamentVenueHoldView, 'status'>): boolean {
  return canTransitionVenueBooking(hold.status, 'cancelled');
}

/**
 * The `venue_hold_invalid` problems this app words; anything else is said
 * generically (`other`), never as the API's English.
 */
export const VENUE_HOLD_PROBLEMS = [
  'unavailable',
  'no_tee_sheet',
  'no_lanes',
  'no_start_list',
  'not_a_tee_sheet_round',
  'lanes_taken',
] as const;
export type VenueHoldProblem = (typeof VENUE_HOLD_PROBLEMS)[number] | 'exists' | 'other';

/** The failure code a venue-hold refusal travels as (`venue:<problem>`). */
export const VENUE_HOLD_CODE_PREFIX = 'venue:';

/** A refusal's problem, from the API's reason and `details.problem`. */
export function venueHoldProblemOf(reason: string | undefined, problem: unknown): VenueHoldProblem {
  if (reason === 'venue_hold_exists') return 'exists';
  if (typeof problem === 'string' && (VENUE_HOLD_PROBLEMS as readonly string[]).includes(problem)) {
    return problem as VenueHoldProblem;
  }
  return 'other';
}

/** The problem a failure code names, or `undefined` when it is not a venue-hold refusal. */
export function venueHoldProblemOfCode(code: string | undefined): VenueHoldProblem | undefined {
  if (code === undefined || !code.startsWith(VENUE_HOLD_CODE_PREFIX)) return undefined;
  const problem = code.slice(VENUE_HOLD_CODE_PREFIX.length);
  if (problem === 'exists' || problem === 'other') return problem;
  return (VENUE_HOLD_PROBLEMS as readonly string[]).includes(problem)
    ? (problem as VenueHoldProblem)
    : 'other';
}

/** A request's holds sorted for the console: by round, then by window. */
export function sortVenueHolds(
  holds: readonly TournamentVenueHoldView[],
): TournamentVenueHoldView[] {
  const sorted = holds.filter(() => true);
  sorted.sort(
    (a, b) =>
      a.round - b.round ||
      Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
      (a.bookingId < b.bookingId ? -1 : 1),
  );
  return sorted;
}
