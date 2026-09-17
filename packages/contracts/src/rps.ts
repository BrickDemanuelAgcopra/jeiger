/**
 * The Rock-Paper-Scissors **rules** — PDD §9.1 and §9.2 as pure functions
 * (`RPS-3`, `RPS-5`, `RPS-6`).
 *
 * `rps-view-state.ts` (P12b) is what a *screen* is handed: viewer-relative, with
 * `myPick` and `opponentPick` and an outcome from one side. This is the other
 * half — what the **server** decides, absolute and seat-named, before anybody
 * has a point of view. The two meet in one place, `cycleResultFor()` at the
 * bottom, which projects a decided cycle onto a viewer.
 *
 * Everything here is pure, for the reason `apportion.ts` is pure: three
 * processes have to agree about who won. `apps/api` writes the row, `apps/game`
 * (P59) runs the room the picks arrive at, and the clients draw the hands. A
 * rule implemented twice is a rule that can disagree with itself, and the
 * disagreement would be about money — the loser pays the whole date (`RPS-5`).
 *
 * **What is deliberately not here:** anything needing a clock, a row or a
 * config read. `closes_at`, the best-of value and the double-no-pick policy are
 * *inputs* to these functions, never lookups inside them, so a test can sweep
 * every combination without a database and `apps/game` can call them without
 * a `ConfigStore`.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import {
  RpsCommitHashSchema,
  RpsHandSchema,
  RpsNonceSchema,
  type RpsCycleReason,
  type RpsCycleResult,
  type RpsGameState,
  type RpsHandKind,
} from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * Seats
 * ---------------------------------------------------------------------------
 */

/**
 * The two seats, named by role rather than by position.
 *
 * `rps_cycles` (PDD §5.2) calls its columns `p1_*` and `p2_*`; the mapping is
 * fixed and documented once, in the migration: **p1 is the challenger, p2 is
 * the challengee**. The domain uses the roles because one of the three
 * double-no-pick policies is literally named after a role
 * (`challengee_wins`), and a rule that reads "p2 wins" would need a comment
 * every time it appeared.
 */
export const RPS_SEATS = ['challenger', 'challengee'] as const;
export const RpsSeatSchema = z.enum(RPS_SEATS);
export type RpsSeat = z.infer<typeof RpsSeatSchema>;

export function otherSeat(seat: RpsSeat): RpsSeat {
  return seat === 'challenger' ? 'challengee' : 'challenger';
}

/*
 * ---------------------------------------------------------------------------
 * PDD §9.1 — the game machine, as triggers
 * ---------------------------------------------------------------------------
 */

/**
 * Every way a game changes state.
 *
 * Deliberately the same shape as `EVENT_STATE_TRIGGERS` (`cost-share.ts`): a
 * closed list of triggers, a table saying where each may fire from and where it
 * lands, and one function that refuses anything else. Two state machines that
 * read alike are two state machines somebody can hold in their head at once.
 */
export const RPS_GAME_TRIGGERS = [
  /** The first cycle opened — the challenge is now a game being played. */
  'start',
  /** A player reached the win threshold, or took the match by forfeit. */
  'decide',
  /** No result: a rejected challenge, or `rps.double_no_pick = 'cancel'`. */
  'cancel',
  /** PDD §9.2: the game server was unavailable for `rps.outage_grace_minutes`. */
  'fall_back',
] as const;
export const RpsGameTriggerSchema = z.enum(RPS_GAME_TRIGGERS);
export type RpsGameTrigger = z.infer<typeof RpsGameTriggerSchema>;

/**
 * Where each trigger may fire from, and where it lands.
 *
 * - `decide` only from `InProgress`: a game nobody has started cannot be won,
 *   and a decided one cannot be decided twice.
 * - `cancel` and `fall_back` both reach back to `Created`, because a challenge
 *   that has been accepted but whose first cycle never opened is exactly the
 *   game an outage or an organizer's cancellation catches.
 * - Nothing leaves `Finished`, `Cancelled` or `Fallback`. In particular a
 *   fallback cannot later "un-fall-back": the cost share has already been set
 *   to `FIFTY_FIFTY` and the event confirmed on it, and a second answer would
 *   be a second bill.
 */
export const RPS_GAME_TRIGGER_RULES: Readonly<
  Record<RpsGameTrigger, { readonly from: readonly RpsGameState[]; readonly to: RpsGameState }>
> = {
  start: { from: ['Created'], to: 'InProgress' },
  decide: { from: ['InProgress'], to: 'Finished' },
  cancel: { from: ['Created', 'InProgress'], to: 'Cancelled' },
  fall_back: { from: ['Created', 'InProgress'], to: 'Fallback' },
};

/** The move this trigger makes from this state, or `null` if it may not fire. */
export function nextRpsGameState(from: RpsGameState, trigger: RpsGameTrigger): RpsGameState | null {
  const rule = RPS_GAME_TRIGGER_RULES[trigger];
  return rule.from.includes(from) ? rule.to : null;
}

/** States after which nothing further happens to the game. */
export const TERMINAL_RPS_GAME_STATES = [
  'Finished',
  'Cancelled',
  'Fallback',
] as const satisfies readonly RpsGameState[];

export function isTerminalRpsGameState(state: RpsGameState): boolean {
  return (TERMINAL_RPS_GAME_STATES as readonly RpsGameState[]).includes(state);
}

/*
 * ---------------------------------------------------------------------------
 * PDD §9.2 — commit-reveal
 * ---------------------------------------------------------------------------
 */

/**
 * How many random bytes to generate a nonce from.
 *
 * `RpsNonceSchema` (P12b) accepts 32 to 128 hex characters, because it
 * validates what a *client* sends and this codebase does not write every
 * client. This is what **we** generate: 32 bytes, 64 hex characters, comfortably
 * inside that range. There are only three picks, so a commit over a short nonce
 * is three hashes away from being read, and an opponent who could read it could
 * answer it.
 */
export const RPS_NONCE_BYTES = 32;

/**
 * `sha256(pick || nonce)` — PDD §9.2, and the one definition of it.
 *
 * Concatenated with no separator because the PDD writes it that way, and it is
 * unambiguous here for a reason worth stating: `pick` comes from a three-member
 * closed set none of which is a prefix of another, and `nonce` is fixed-length
 * hex. There is exactly one way to split any input, so no two (pick, nonce)
 * pairs can produce the same preimage.
 */
export function rpsCommitHash(pick: RpsHandKind, nonce: string): string {
  return createHash('sha256').update(`${pick}${nonce}`, 'utf8').digest('hex');
}

/**
 * Does this reveal match the commit that was made?
 *
 * Constant-time, because the comparison is against a value the revealing player
 * chose and can vary at will. A byte-at-a-time comparison would leak how much
 * of a forged hash is right, and three picks times a known nonce is a small
 * enough space to walk with that.
 *
 * A malformed commit or nonce is `false` rather than a throw: a forged reveal
 * and a nonsensical one are the same refusal to the caller, and a throw here
 * would make the difference observable.
 */
export function verifyRpsReveal(input: {
  readonly commit: string;
  readonly pick: RpsHandKind;
  readonly nonce: string;
}): boolean {
  if (!RpsCommitHashSchema.safeParse(input.commit).success) return false;
  if (!RpsNonceSchema.safeParse(input.nonce).success) return false;
  if (!RpsHandSchema.safeParse(input.pick).success) return false;

  const expected = Buffer.from(rpsCommitHash(input.pick, input.nonce), 'hex');
  const actual = Buffer.from(input.commit, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/*
 * ---------------------------------------------------------------------------
 * The hands
 * ---------------------------------------------------------------------------
 */

/** What each hand beats. One row per hand; the table *is* the rule. */
const BEATS: Readonly<Record<RpsHandKind, RpsHandKind>> = {
  rock: 'scissors',
  paper: 'rock',
  scissors: 'paper',
};

/** Does `a` beat `b`? Equal hands draw, so this is false both ways. */
export function beats(a: RpsHandKind, b: RpsHandKind): boolean {
  return BEATS[a] === b;
}

/*
 * ---------------------------------------------------------------------------
 * PDD §9.1 — resolving one cycle
 * ---------------------------------------------------------------------------
 */

/** `rps.double_no_pick` (PDD §21). */
export const RPS_DOUBLE_NO_PICK_POLICIES = ['cancel', 'replay', 'challengee_wins'] as const;
export const RpsDoubleNoPickPolicySchema = z.enum(RPS_DOUBLE_NO_PICK_POLICIES);
export type RpsDoubleNoPickPolicy = z.infer<typeof RpsDoubleNoPickPolicySchema>;

/**
 * What resolving a cycle did.
 *
 * Five kinds rather than a winner and a nullable reason, because three of them
 * say something about the **match** and not about the cycle — and a caller that
 * had to infer "does this end the game?" from a combination of fields would
 * eventually infer it differently in two places.
 *
 * - `played` — both picked. `winner` is `null` on a draw, which replays.
 * - `forfeit` — one picked; the cycle goes to the picker (`RPS-3`).
 * - `replay` — neither picked and the policy allows another go.
 * - `cancel` — neither picked and there is no go left: the game ends undecided.
 * - `match_forfeit` — neither picked and `challengee_wins`: PDD §9.1's
 *   "forfeit match to challengee" ends the whole match, not the cycle.
 */
export type RpsCycleResolution =
  | { readonly kind: 'played'; readonly winner: RpsSeat | null; readonly reason: 'played' }
  | { readonly kind: 'forfeit'; readonly winner: RpsSeat; readonly reason: 'forfeit' }
  | { readonly kind: 'replay'; readonly reason: RpsCycleReason }
  | { readonly kind: 'cancel'; readonly reason: 'double_no_pick' }
  | { readonly kind: 'match_forfeit'; readonly winner: RpsSeat; readonly reason: 'double_no_pick' };

export interface ResolveCycleInput {
  /** `null` means the window closed with no pick from that seat. */
  readonly challenger: RpsHandKind | null;
  readonly challengee: RpsHandKind | null;
  readonly policy: RpsDoubleNoPickPolicy;
  /**
   * How many cycles on this game have already ended `double_no_pick`.
   *
   * PDD §21's default is `replay`, and §9.1 spells out what that means in full:
   * *"'replay' once, then 'cancel'"*. So the budget is one, and it is counted
   * from the rows rather than held in a column — the cycles already record the
   * reason, and a counter beside them would be a second copy of the same fact
   * that could disagree.
   */
  readonly doubleNoPicksSoFar: number;
}

/** How many replays `rps.double_no_pick = 'replay'` allows before cancelling (PDD §9.1). */
export const RPS_DOUBLE_NO_PICK_REPLAY_BUDGET = 1;

export function resolveCycle(input: ResolveCycleInput): RpsCycleResolution {
  const { challenger, challengee } = input;

  if (challenger !== null && challengee !== null) {
    if (beats(challenger, challengee))
      return { kind: 'played', winner: 'challenger', reason: 'played' };
    if (beats(challengee, challenger))
      return { kind: 'played', winner: 'challengee', reason: 'played' };
    // A draw. `RPS_CYCLE_OUTCOMES`' own comment fixes this: "Draws replay".
    return { kind: 'played', winner: null, reason: 'played' };
  }

  if (challenger !== null) return { kind: 'forfeit', winner: 'challenger', reason: 'forfeit' };
  if (challengee !== null) return { kind: 'forfeit', winner: 'challengee', reason: 'forfeit' };

  switch (input.policy) {
    case 'challengee_wins':
      return { kind: 'match_forfeit', winner: 'challengee', reason: 'double_no_pick' };
    case 'replay':
      return input.doubleNoPicksSoFar < RPS_DOUBLE_NO_PICK_REPLAY_BUDGET
        ? { kind: 'replay', reason: 'double_no_pick' }
        : { kind: 'cancel', reason: 'double_no_pick' };
    case 'cancel':
      return { kind: 'cancel', reason: 'double_no_pick' };
  }
}

/** Does this resolution consume a cycle of the match, or is it played again? */
export function isReplayed(resolution: RpsCycleResolution): boolean {
  return (
    resolution.kind === 'replay' || (resolution.kind === 'played' && resolution.winner === null)
  );
}

/*
 * ---------------------------------------------------------------------------
 * The score, and when the match is over
 * ---------------------------------------------------------------------------
 */

export const RpsScoreSchema = z
  .object({ challenger: z.int().nonnegative(), challengee: z.int().nonnegative() })
  .strict();
export type RpsScore = z.infer<typeof RpsScoreSchema>;

export const EMPTY_RPS_SCORE: RpsScore = Object.freeze({ challenger: 0, challengee: 0 });

/** The score after this resolution. A replayed cycle scores nothing. */
export function scoreAfter(score: RpsScore, resolution: RpsCycleResolution): RpsScore {
  if (!('winner' in resolution) || resolution.winner === null) return score;
  return resolution.winner === 'challenger'
    ? { challenger: score.challenger + 1, challengee: score.challengee }
    : { challenger: score.challenger, challengee: score.challengee + 1 };
}

/**
 * Wins needed to take the match — `⌈bestOf / 2⌉`.
 *
 * `rps.best_of`'s schema already refuses an even number ("best_of must be odd
 * so a match cannot draw"), so this is always a strict majority and a match
 * cannot end level.
 */
export function winsNeeded(bestOf: number): number {
  return Math.ceil(bestOf / 2);
}

/** Who has taken the match, or `null` if it is still running. */
export function matchWinner(score: RpsScore, bestOf: number): RpsSeat | null {
  const needed = winsNeeded(bestOf);
  if (score.challenger >= needed) return 'challenger';
  if (score.challengee >= needed) return 'challengee';
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * `RPS-5` — the cost-share binding
 * ---------------------------------------------------------------------------
 */

/**
 * The loser's share of the event cost, and the winner's.
 *
 * `RPS-5` states it outright — "winner 0%, loser 100%" — and it is here rather
 * than inline in the game module so that the one test asserting the requirement
 * has a name to point at. Cost share still performs the apportionment; this is
 * only what the game *asks* for.
 */
export const RPS_WINNER_PERCENT = 0;
export const RPS_LOSER_PERCENT = 100;

/*
 * ---------------------------------------------------------------------------
 * Projecting onto a viewer
 * ---------------------------------------------------------------------------
 */

/**
 * A decided cycle, as the screen that P12b designed expects it.
 *
 * The one bridge between this file and `rps-view-state.ts`: the server decides
 * in seats, the client draws in "me" and "them", and this is where the two are
 * reconciled — once, rather than in each of the three clients.
 */
export function cycleResultFor(
  viewer: RpsSeat,
  cycle: {
    readonly cycleNo: number;
    readonly challengerPick: RpsHandKind | null;
    readonly challengeePick: RpsHandKind | null;
    readonly resolution: RpsCycleResolution;
  },
): RpsCycleResult {
  const mine = viewer === 'challenger' ? cycle.challengerPick : cycle.challengeePick;
  const theirs = viewer === 'challenger' ? cycle.challengeePick : cycle.challengerPick;
  const winner = 'winner' in cycle.resolution ? cycle.resolution.winner : null;

  return {
    cycleNo: cycle.cycleNo,
    myPick: mine,
    opponentPick: theirs,
    outcome: winner === null ? 'draw' : winner === viewer ? 'win' : 'loss',
    reason: cycle.resolution.reason,
  };
}

/*
 * ---------------------------------------------------------------- reminders
 */

/**
 * The upper bound on one `rps.reminders` offset, in minutes — a day.
 *
 * Not a product rule (the offsets themselves are config), but a sanity bound:
 * an offset larger than any window can never fire, and `rpsReminderSchedule`
 * drops it anyway. The bound only keeps a job's delay arithmetic honest.
 */
export const RPS_REMINDER_MAX_OFFSET_MINUTES = 24 * 60;

/** One countdown reminder: how long before the close, and the instant it fires. */
export interface RpsReminderSlot {
  readonly offsetMinutes: number;
  readonly fireAt: Date;
}

/**
 * When a cycle's countdown reminders go out (`RPS-4`; PDD §9.2, §21
 * `rps.reminders = [10, 1]`).
 *
 * A pure function, because three things must agree about it: the service that
 * schedules the jobs at cycle open, the commit that cancels them, and a test
 * that sweeps windows and offsets. The rules:
 *
 * - an offset fires at `closesAt − offset`;
 * - an offset whose instant is **not strictly after the window opened** is
 *   dropped — a T-45 reminder in a 30-minute window would arrive at the same
 *   moment as the "a window opened" message, saying less;
 * - an offset whose instant is not strictly after `now` is dropped, so a
 *   window opened late (a slow transaction, a replayed job) never produces a
 *   reminder that is already overdue;
 * - duplicates collapse, non-integers and non-positive values are ignored, and
 *   the result is ordered earliest first.
 */
export function rpsReminderSchedule(input: {
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly offsetsMinutes: readonly number[];
  readonly now: Date;
}): readonly RpsReminderSlot[] {
  const opens = input.opensAt.getTime();
  const closes = input.closesAt.getTime();
  const now = input.now.getTime();

  const offsets = [
    ...new Set(
      input.offsetsMinutes.filter(
        (offset) =>
          Number.isInteger(offset) && offset > 0 && offset <= RPS_REMINDER_MAX_OFFSET_MINUTES,
      ),
    ),
  ];

  return offsets
    .map((offsetMinutes) => ({ offsetMinutes, fireAt: closes - offsetMinutes * 60_000 }))
    .filter((slot) => slot.fireAt > opens && slot.fireAt > now)
    .toSorted((a, b) => a.fireAt - b.fireAt)
    .map((slot) => ({ offsetMinutes: slot.offsetMinutes, fireAt: new Date(slot.fireAt) }));
}

/**
 * The path a **Play** button opens (PDD §12: `jeiger://play/{gameId}` and
 * `https://jeiger.app/play/{gameId}`), as a notification `deep_link_tpl`.
 *
 * One constant, so the six RPS templates, the web route (P62) and the mobile
 * router (P63) name the same place.
 */
export const RPS_PLAY_DEEP_LINK_TEMPLATE = '/play/{{gameId}}';
