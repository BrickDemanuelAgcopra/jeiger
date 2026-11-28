/**
 * The JEIGER rating (`TRN-12`; TASK-248d, PRD §12 q1450, q1453): JEIGER's own
 * per-sport rating of an account, computed with **Glicko-2** — Mark E.
 * Glickman, "Example of the Glicko-2 system" (Boston University, 2013), the
 * public algorithm, implemented here step by step as the paper numbers them.
 * It is **not** a DUPR, UTR or USATT rating and is never presented as one.
 *
 * Everything here is pure, so the engine is tested against the paper's worked
 * example and by properties, and the API only loads rows and stores answers:
 *
 * - {@link glicko2Period} — one player's rating period (steps 1–8), with the
 *   RD held inside the platform's bounds;
 * - {@link glicko2Idle} — step 6 alone for periods a player did not play;
 * - {@link ratingPeriodOf} — which fixed UTC period an instant falls in
 *   (`tournament.rating_period_hours`);
 * - {@link rateRatingPeriod} — a whole period's matches at once, every player
 *   rated against the **pre-period** ratings of their opponents (Glicko-2's
 *   batch), a doubles side as one composite opponent;
 * - {@link ratingExclusion} — what a match must be to be rated: final, played
 *   (never a forfeit, walkover or retirement), singles or doubles (never a
 *   team), with an account on every place.
 *
 * Every number the algorithm takes (initial rating, initial and minimum RD,
 * initial volatility, τ, the period's length) is a config row
 * (`tournament.rating_*`), never a constant here.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  TournamentSportSchema,
  type MatchOutcome,
  type TournamentEntryKind,
} from './tournament-rulesets.js';

/** Glicko-2's scale factor between the Glicko scale and its own (step 2). */
export const GLICKO2_SCALE = 173.7178;
/** The Glicko scale's centre; μ = 0 there. */
export const GLICKO2_CENTRE = 1500;
/** The convergence tolerance of step 5's iteration (the paper's ε). */
export const GLICKO2_EPSILON = 0.000_001;

/** A rating on the Glicko scale: rating, rating deviation, volatility. */
export interface Glicko2Rating {
  readonly rating: number;
  readonly rd: number;
  readonly volatility: number;
}

/** The system constant and the bounds an RD is held inside (config rows). */
export interface Glicko2Settings {
  /** τ, which constrains how fast volatility moves (the paper suggests 0.3–1.2). */
  readonly tau: number;
  /** The RD a rating never falls below, so a long record still moves. */
  readonly rdMin: number;
  /** The RD a rating never rises above — an unrated player's RD. */
  readonly rdMax: number;
}

/** One game of a period, from the rated player's side. */
export interface Glicko2Game {
  readonly opponent: Pick<Glicko2Rating, 'rating' | 'rd'>;
  /** 1 a win, 0 a loss, ½ a draw (a tournament match is never drawn). */
  readonly score: 0 | 0.5 | 1;
}

const g = (phi: number): number => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
const expected = (mu: number, muJ: number, phiJ: number): number =>
  1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

function clampRd(rd: number, settings: Glicko2Settings): number {
  return Math.min(settings.rdMax, Math.max(settings.rdMin, rd));
}

/**
 * Step 5: the new volatility σ′, by the Illinois algorithm exactly as the paper
 * writes it (`a = ln σ²`, the bracket `A`, `B`, halving `f(A)` on a same-side
 * step).
 */
function newVolatility(sigma: number, phi: number, v: number, delta: number, tau: number): number {
  const a = Math.log(sigma * sigma);
  const f = (x: number): number => {
    const ex = Math.exp(x);
    const d = phi * phi + v + ex;
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * d * d) - (x - a) / (tau * tau);
  };
  let A = a;
  let B: number;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * tau) < 0) k += 1;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  while (Math.abs(B - A) > GLICKO2_EPSILON) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA /= 2;
    }
    B = C;
    fB = fC;
  }
  return Math.exp(A / 2);
}

/**
 * One player's rating period (Glickman 2013, steps 1–8). With no games only
 * step 6 applies: the RD grows by the volatility. The answer's RD is held in
 * `[rdMin, rdMax]`.
 */
export function glicko2Period(
  player: Glicko2Rating,
  games: readonly Glicko2Game[],
  settings: Glicko2Settings,
): Glicko2Rating {
  if (games.length === 0) return glicko2Idle(player, 1, settings);
  // Step 2: onto the Glicko-2 scale.
  const mu = (player.rating - GLICKO2_CENTRE) / GLICKO2_SCALE;
  const phi = player.rd / GLICKO2_SCALE;
  // Steps 3 and 4: the estimated variance v and the improvement Δ.
  let vInverse = 0;
  let sum = 0;
  for (const game of games) {
    const muJ = (game.opponent.rating - GLICKO2_CENTRE) / GLICKO2_SCALE;
    const phiJ = game.opponent.rd / GLICKO2_SCALE;
    const gJ = g(phiJ);
    const e = expected(mu, muJ, phiJ);
    vInverse += gJ * gJ * e * (1 - e);
    sum += gJ * (game.score - e);
  }
  const v = 1 / vInverse;
  const delta = v * sum;
  // Step 5: the volatility.
  const sigma = newVolatility(player.volatility, phi, v, delta, settings.tau);
  // Steps 6 and 7: the pre-period RD, then the new RD and rating.
  const phiStar = Math.sqrt(phi * phi + sigma * sigma);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * sum;
  // Step 8: back onto the Glicko scale.
  return {
    rating: GLICKO2_SCALE * muNew + GLICKO2_CENTRE,
    rd: clampRd(GLICKO2_SCALE * phiNew, settings),
    volatility: sigma,
  };
}

/**
 * Step 6 alone, `periods` times: a player who did not compete keeps rating and
 * volatility, and the RD grows to `√(φ² + n·σ²)`, never past `rdMax`.
 */
export function glicko2Idle(
  player: Glicko2Rating,
  periods: number,
  settings: Glicko2Settings,
): Glicko2Rating {
  if (periods <= 0) return player;
  const phi = player.rd / GLICKO2_SCALE;
  const grown = Math.sqrt(phi * phi + periods * player.volatility * player.volatility);
  return { ...player, rd: clampRd(GLICKO2_SCALE * grown, settings) };
}

/* ------------------------------------------------------------ rating periods */

/** The fixed UTC period an instant falls in: periods of `hours` counted from the epoch. */
export function ratingPeriodOf(at: Date, hours: number): number {
  return Math.floor(at.getTime() / (hours * 3_600_000));
}

/** When period `index` ends (exclusive), for periods of `hours`. */
export function ratingPeriodEnd(index: number, hours: number): Date {
  return new Date((index + 1) * hours * 3_600_000);
}

/**
 * A stored rating as it stands at the start of `period`: the initial rating
 * when there is none, otherwise grown for every whole period it sat out
 * between the one it was last rated in and this one.
 */
export function ratingBefore(
  stored: { readonly rating: Glicko2Rating; readonly period: number } | null,
  period: number,
  initial: Glicko2Rating,
  settings: Glicko2Settings,
): Glicko2Rating {
  if (stored === null) return initial;
  return glicko2Idle(stored.rating, period - stored.period - 1, settings);
}

/** One match of a period: each side's accounts and who won. */
export interface RatingPeriodMatch {
  readonly matchId: string;
  readonly sideA: readonly string[];
  readonly sideB: readonly string[];
  readonly winner: 'a' | 'b';
}

/** A player's answer for the period: the new rating and how many matches it counted. */
export interface RatedPlayer {
  readonly rating: Glicko2Rating;
  readonly matches: number;
}

/**
 * A side as one opponent: the mean of its players' ratings, and the RD whose
 * square is the mean of their squared RDs. One player is themself.
 */
export function compositeOpponent(
  players: readonly Glicko2Rating[],
): Pick<Glicko2Rating, 'rating' | 'rd'> {
  const n = players.length;
  const rating = players.reduce((total, player) => total + player.rating, 0) / n;
  const rdSquared = players.reduce((total, player) => total + player.rd * player.rd, 0) / n;
  return { rating, rd: Math.sqrt(rdSquared) };
}

/**
 * A whole rating period. `before(userId)` answers each player's rating at the
 * start of the period ({@link ratingBefore}); every player of every match is
 * rated once, against the **pre-period** composite of the other side, so the
 * order of the matches never matters. A match is counted once however often it
 * is listed (by `matchId`). Players with no match are not in the answer.
 */
export function rateRatingPeriod(
  matches: readonly RatingPeriodMatch[],
  before: (userId: string) => Glicko2Rating,
  settings: Glicko2Settings,
): Map<string, RatedPlayer> {
  const seen = new Set<string>();
  const games = new Map<string, Glicko2Game[]>();
  const add = (userId: string, game: Glicko2Game): void => {
    const list = games.get(userId);
    if (list === undefined) games.set(userId, [game]);
    else list.push(game);
  };
  for (const match of [...matches].toSorted((x, y) => x.matchId.localeCompare(y.matchId))) {
    if (seen.has(match.matchId)) continue;
    seen.add(match.matchId);
    const opponentOfA = compositeOpponent(match.sideB.map(before));
    const opponentOfB = compositeOpponent(match.sideA.map(before));
    for (const userId of match.sideA) {
      add(userId, { opponent: opponentOfA, score: match.winner === 'a' ? 1 : 0 });
    }
    for (const userId of match.sideB) {
      add(userId, { opponent: opponentOfB, score: match.winner === 'b' ? 1 : 0 });
    }
  }
  const rated = new Map<string, RatedPlayer>();
  for (const [userId, list] of games) {
    rated.set(userId, {
      rating: glicko2Period(before(userId), list, settings),
      matches: list.length,
    });
  }
  return rated;
}

/* --------------------------------------------------------- what is rated */

/** Why a recorded match is not rated. */
export const RATING_EXCLUSIONS = [
  /** Not final (yet), or held for a ruling. */
  'not_final',
  /** A forfeit, walkover or retirement: no complete match was played. */
  'not_played',
  /** A team entry's match: who played for the team is not known. */
  'team',
  /** A place on a side has no account (an erased player, an empty side). */
  'no_account',
  /** Both sides name the same account. */
  'same_player',
] as const;
export type RatingExclusion = (typeof RATING_EXCLUSIONS)[number];

/** What {@link ratingExclusion} reads of a match. */
export interface RatableMatch {
  readonly status: string;
  readonly rulingRequired: boolean;
  readonly outcome: MatchOutcome | null;
  readonly winnerSide: 'a' | 'b' | null;
  readonly entryKind: TournamentEntryKind;
  /** Each side's places: an account id, or `null` for a place with none. */
  readonly sideA: readonly (string | null)[];
  readonly sideB: readonly (string | null)[];
}

/** `null` when the match is rated; otherwise why not. */
export function ratingExclusion(match: RatableMatch): RatingExclusion | null {
  if (match.status !== 'final' || match.rulingRequired || match.winnerSide === null) {
    return 'not_final';
  }
  if (match.outcome !== 'played') return 'not_played';
  if (match.entryKind === 'team') return 'team';
  const places = [...match.sideA, ...match.sideB];
  if (match.sideA.length === 0 || match.sideB.length === 0 || places.includes(null)) {
    return 'no_account';
  }
  if (new Set(places).size !== places.length) return 'same_player';
  return null;
}

/* ------------------------------------------------------------------ the wire */

/**
 * One sport's JEIGER rating as a client draws it: the rating and RD rounded,
 * the RD grown for the periods sat out since, how many matches it counts and
 * when it last moved.
 */
export const TournamentRatingViewSchema = z.strictObject({
  sport: TournamentSportSchema,
  rating: z.int(),
  rd: z.int().nonnegative(),
  matches: z.int().nonnegative(),
  ratedAt: IsoDateTimeSchema,
});
export type TournamentRatingView = z.infer<typeof TournamentRatingViewSchema>;

/** `GET /me/tournament-ratings`, `GET /tournament-ratings/:userId`. */
export const TournamentRatingsResponseSchema = z.strictObject({
  userId: IdSchema,
  ratings: z.array(TournamentRatingViewSchema),
});
export type TournamentRatingsResponse = z.infer<typeof TournamentRatingsResponseSchema>;
