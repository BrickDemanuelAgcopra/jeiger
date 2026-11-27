/**
 * The organizer's circuit screens, read from their boxes (TASK-248a · `TRN-3`;
 * PRD §12 q1400, q1401, q1423). Pure, so the unit test holds the readers to
 * the contracts schema the API applies (`TournamentCircuitPointsSchema`).
 *
 * - **Points by place** is one box of numbers in place order ("100, 70, 50"),
 *   commas, spaces or new lines between them; the schedule's other two numbers
 *   are boxes of their own (`bestOf` empty: every stop counts).
 * - **The venue league** is named by one of its weeks' events — the address of
 *   the event page or its id — because a league is a weekly series' and the
 *   organizer reaches it from an event (`GET /events/:id/venue-league`); the
 *   action reads the league as the organizer, so only their own is found.
 */

import {
  IdSchema,
  TOURNAMENT_CIRCUIT_DESCRIPTION_MAX,
  TOURNAMENT_CIRCUIT_NAME_MAX,
  TournamentCircuitPointsSchema,
  TournamentCircuitStopWeekInputSchema,
  type TournamentCircuitPoints,
} from '@jeiger/contracts';

/** The circuit form's box names. */
export const CIRCUIT_FIELDS = {
  name: 'name',
  description: 'description',
  places: 'places',
  participation: 'participation',
  bestOf: 'bestOf',
  leagueEvent: 'leagueEvent',
  noLeague: 'noLeague',
  venueLeagueId: 'venueLeagueId',
} as const;

export type CircuitField = (typeof CIRCUIT_FIELDS)[keyof typeof CIRCUIT_FIELDS];

/** The schedule's places as the box shows them: `100, 70, 50`. */
export function placesText(points: TournamentCircuitPoints): string {
  return points.places.join(', ');
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** A whole number written as digits only; anything else is `NaN` for the schema to name. */
function whole(value: string): number {
  return /^\d+$/u.test(value) ? Number(value) : Number.NaN;
}

export type CircuitFormRead =
  | {
      readonly ok: true;
      readonly name: string;
      readonly description: string | null;
      readonly points: TournamentCircuitPoints;
    }
  | { readonly ok: false; readonly fields: readonly CircuitField[] };

/** The name, description and points schedule, or the boxes that are wrong. */
export function circuitFormOf(form: FormData): CircuitFormRead {
  const fields: CircuitField[] = [];
  const name = text(form, CIRCUIT_FIELDS.name);
  if (name.length === 0 || name.length > TOURNAMENT_CIRCUIT_NAME_MAX) fields.push('name');
  const description = text(form, CIRCUIT_FIELDS.description);
  if (description.length > TOURNAMENT_CIRCUIT_DESCRIPTION_MAX) fields.push('description');
  const places = text(form, CIRCUIT_FIELDS.places)
    .split(/[\s,;]+/u)
    .filter((part) => part.length > 0)
    .map(whole);
  const bestOfText = text(form, CIRCUIT_FIELDS.bestOf);
  const parsed = TournamentCircuitPointsSchema.safeParse({
    places,
    participation: whole(text(form, CIRCUIT_FIELDS.participation)),
    bestOf: bestOfText.length === 0 ? null : whole(bestOfText),
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const head = issue.path[0];
      const box: CircuitField =
        head === 'participation' ? 'participation' : head === 'bestOf' ? 'bestOf' : 'places';
      if (!fields.includes(box)) fields.push(box);
    }
  }
  if (fields.length > 0 || !parsed.success) return { ok: false, fields };
  return {
    ok: true,
    name,
    description: description.length === 0 ? null : description,
    points: parsed.data,
  };
}

/**
 * The event a league box names: a bare id or any address containing
 * `/events/<id>`; `undefined` for an empty box, `null` for one that names none.
 */
export function leagueEventIdOf(value: string): string | null | undefined {
  const typed = value.trim();
  if (typed.length === 0) return undefined;
  const bare = IdSchema.safeParse(typed);
  if (bare.success) return bare.data;
  const match = /\/events\/([0-9a-f-]{36})(?:[/?#]|$)/iu.exec(typed);
  const id = IdSchema.safeParse(match?.[1]?.toLowerCase());
  return id.success ? id.data : null;
}

/*
 * ---------------------------------------------------------------------------
 * TASK-248c (q1426, q1428): the week of the circuit's venue league a stop is
 * played in (`PUT …/stops/:stopId/league-week`).
 * ---------------------------------------------------------------------------
 */

/** The week form's box, and the submit button that clears the week. */
export const LEAGUE_WEEK_FIELDS = { week: 'week', clear: 'clear' } as const;

/**
 * The `league_week_invalid` problems the API names (`details.problem`); one it
 * does not name, or a newer one, is said generically (`other`), never in the
 * API's English.
 */
export const LEAGUE_WEEK_PROBLEMS = [
  'no_league',
  'unavailable',
  'league_invalid',
  'no_week',
  'not_booked',
  'no_courts',
  'not_a_week',
] as const;
export type LeagueWeekProblem = (typeof LEAGUE_WEEK_PROBLEMS)[number] | 'other';

/** The failure code a league-week refusal travels as (`league-week:<problem>`). */
export const LEAGUE_WEEK_CODE_PREFIX = 'league-week:';

/** A refusal's problem, from the API's `details.problem`. */
export function leagueWeekProblemOf(problem: unknown): LeagueWeekProblem {
  return typeof problem === 'string' &&
    (LEAGUE_WEEK_PROBLEMS as readonly string[]).includes(problem)
    ? (problem as LeagueWeekProblem)
    : 'other';
}

/** The problem a failure code names, or `undefined` when it is not a league-week refusal. */
export function leagueWeekProblemOfCode(code: string | undefined): LeagueWeekProblem | undefined {
  if (code === undefined || !code.startsWith(LEAGUE_WEEK_CODE_PREFIX)) return undefined;
  const problem = code.slice(LEAGUE_WEEK_CODE_PREFIX.length);
  return problem === 'other' ? 'other' : leagueWeekProblemOf(problem);
}

export type LeagueWeekFormRead =
  { readonly ok: true; readonly week: number | null } | { readonly ok: false };

/**
 * The week the form names: the clear button sends `null`; otherwise the box,
 * a whole number the contracts schema the API applies accepts
 * (`TournamentCircuitStopWeekInputSchema`), else not a week.
 */
export function leagueWeekFormOf(form: FormData): LeagueWeekFormRead {
  if (form.get(LEAGUE_WEEK_FIELDS.clear) !== null) return { ok: true, week: null };
  const typed = text(form, LEAGUE_WEEK_FIELDS.week);
  if (typed.length === 0) return { ok: false };
  const parsed = TournamentCircuitStopWeekInputSchema.safeParse({ week: whole(typed) });
  return parsed.success && parsed.data.week !== null
    ? { ok: true, week: parsed.data.week }
    : { ok: false };
}
