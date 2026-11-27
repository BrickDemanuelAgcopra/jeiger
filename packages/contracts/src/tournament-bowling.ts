/**
 * Bowling (`TRN-3`, `TRN-10`; TASK-247, PRD §12 q1391–q1394).
 *
 * A bowling division is an **aggregate** division: each entry bowls a series of
 * games per round whose **totals are entered by hand** (0–300 a game; JEIGER
 * never scores frames), ranked highest first, scratch or with handicap. A
 * stepladder final may follow (`stepladderState`).
 *
 * The rules follow the USBC Playing Rules (2025–26 book) as q1391 records them:
 *
 * - Rule 100d(2): handicap is a **percentage of the difference** between a
 *   basis score and the bowler's average — the percentage, the basis and any
 *   limit are the event's (ruleset numbers here) — and "fractions are to be
 *   dropped" (100d(2)(g)). An average above the basis gives no handicap (a
 *   convention: no rule states it, q1391).
 * - Rule 108a: an average is total pins ÷ games, fractions disregarded.
 * - Rule 319a/b: a tournament takes the bowler's entering average (21 games or
 *   more, `minimumAverageGames`); a bowler with no acceptable average bowls
 *   scratch unless the tournament assigns an average (`assignedAverage`).
 * - Baker (USBC High School Guide): a team's players bowl the frames of **one
 *   game** in turn, so a Baker team's card is one total per game.
 * - Rule 320: a game is bowled on a pair of adjoining lanes; a tournament may
 *   move pairs between games (`movePairsEachGame`).
 * - Stepladder (2026 USBC Masters rules): No. 5 bowls No. 4 one game, the winner
 *   bowls No. 3, and so on to No. 1; a tie is broken by a roll-off whose winner
 *   is named with the totals.
 *
 * Written without ES2023 copy methods (Hermes, q856).
 */

import { z } from 'zod';

/** The highest game: twelve strikes. */
export const BOWLING_GAME_MAX = 300;

export const BOWLING_SCORINGS = ['scratch', 'handicap'] as const;
export const BowlingScoringSchema = z.enum(BOWLING_SCORINGS);
export type BowlingScoring = z.infer<typeof BowlingScoringSchema>;

export const BowlingRulesetSchema = z
  .object({
    sport: z.literal('bowling'),
    /** Rounds (blocks) every entry bowls; totals are summed. */
    rounds: z.int().min(1).max(4),
    /** Games in one round's series. */
    gamesPerRound: z.int().min(1).max(12),
    scoring: BowlingScoringSchema,
    /** Rule 100d(2): the basis the average is taken from (e.g. 220). */
    handicapBasis: z.int().min(100).max(BOWLING_GAME_MAX),
    /** Rule 100d(2): the percentage of the difference (e.g. 90). */
    handicapPercent: z.int().min(1).max(100),
    /** The most handicap one game may carry; `null` = no limit (Rule 100d(2)). */
    handicapCap: z.int().min(0).max(BOWLING_GAME_MAX).nullable(),
    /** Rule 319a: an entering average counts only from this many games (21). */
    minimumAverageGames: z.int().min(0).max(200),
    /** Rule 319b: the average given to a bowler without one; `null` = they bowl scratch. */
    assignedAverage: z.int().min(0).max(BOWLING_GAME_MAX).nullable(),
    /** Players on a Baker team (they bowl one game's frames in turn); `null` = no team division. */
    bakerPlayers: z.int().min(2).max(5).nullable(),
    /** Bowlers (or Baker teams) sharing one pair of lanes. */
    perPair: z.int().min(1).max(10),
    /** Pairs an entry moves to the right after each game (0 = stays, Rule 320a). */
    movePairsEachGame: z.int().min(0).max(10),
    /** Finalists of a stepladder after qualifying (2–5); `null` = the leaderboard decides. */
    stepladderFinalists: z.int().min(2).max(5).nullable(),
    formats: z.array(z.literal('aggregate')).min(1),
    entryKinds: z.array(z.enum(['singles', 'team'])).min(1),
    /** Minutes one round's series takes (the workload estimate). */
    matchMinutes: z.int().min(10).max(480),
    /**
     * TASK-247b (q1406, q1411): how a team bowls — `summed`, every member a
     * full series and the team's score their games added (`bowlingTeamSeries`);
     * **absent for Baker** (the only team format before it), so the release
     * before parses every Baker ruleset unchanged. With `summed`,
     * `bakerPlayers` is the members on a team.
     */
    teamFormat: z.literal('summed').optional(),
  })
  .strict()
  .refine((rules) => rules.entryKinds.includes('team') === (rules.bakerPlayers !== null), {
    message: 'a team division is a Baker team of bakerPlayers',
    path: ['bakerPlayers'],
  })
  .refine((rules) => rules.teamFormat === undefined || rules.entryKinds.includes('team'), {
    message: 'a summed team format needs a team division',
    path: ['teamFormat'],
  });
export type BowlingRuleset = z.infer<typeof BowlingRulesetSchema>;

/** TASK-247b (q1411): the team formats; `baker` is never stored (the field is omitted). */
export const BOWLING_TEAM_FORMATS = ['baker', 'summed'] as const;
export type BowlingTeamFormat = (typeof BOWLING_TEAM_FORMATS)[number];

/** How a bowling ruleset's teams bowl: `summed` when it says so, Baker otherwise. */
export function bowlingTeamFormatOf(rules: Pick<BowlingRuleset, 'teamFormat'>): BowlingTeamFormat {
  return rules.teamFormat ?? 'baker';
}

/**
 * Scores on one card (q1411): a summed team's card holds every member's games,
 * member by member (`gamesPerRound` each); every other card one series.
 */
export function bowlingCardSlots(
  rules: Pick<BowlingRuleset, 'gamesPerRound' | 'teamFormat'>,
  players: number,
): number {
  return bowlingTeamFormatOf(rules) === 'summed' && players > 1
    ? rules.gamesPerRound * players
    : rules.gamesPerRound;
}

/** A summed team's card split per member: `players` series of `gamesPerRound` games. */
export function bowlingMemberGames(
  games: readonly (number | null)[],
  gamesPerRound: number,
  players: number,
): (number | null)[][] {
  const members: (number | null)[][] = [];
  for (let member = 0; member < players; member += 1) {
    const series: (number | null)[] = [];
    for (let game = 0; game < gamesPerRound; game += 1) {
      series.push(games[member * gamesPerRound + game] ?? null);
    }
    members.push(series);
  }
  return members;
}

/**
 * A USBC-style handicap tournament (q1391): one round of three games, 90 % of
 * 220 with no limit, an entering average of 21 games or more, no assigned
 * average (bowlers without one bowl scratch), four bowlers a pair, pairs moving
 * one to the right each game, and a five-player stepladder.
 */
export const BOWLING_USBC_2026_PRESET: BowlingRuleset = {
  sport: 'bowling',
  rounds: 1,
  gamesPerRound: 3,
  scoring: 'handicap',
  handicapBasis: 220,
  handicapPercent: 90,
  handicapCap: null,
  minimumAverageGames: 21,
  assignedAverage: null,
  bakerPlayers: null,
  perPair: 4,
  movePairsEachGame: 1,
  stepladderFinalists: 5,
  formats: ['aggregate'],
  entryKinds: ['singles'],
  matchMinutes: 90,
};

/** A five-player Baker team event, scratch, three games, no stepladder. */
export const BOWLING_BAKER_2026_PRESET: BowlingRuleset = {
  ...BOWLING_USBC_2026_PRESET,
  scoring: 'scratch',
  bakerPlayers: 5,
  perPair: 2,
  stepladderFinalists: null,
  entryKinds: ['team'],
};

/**
 * TASK-247c (q1414): a four-member team whose members each bowl their own
 * three-game series, the team's score their games summed with the members'
 * handicaps (90 % of 220, q1406, q1411) — two teams to a pair, no stepladder.
 * It names only TASK-247b's `teamFormat`, so it is seeded one release after
 * that schema (q1377).
 */
export const BOWLING_SUMMED_TEAM_2026_PRESET: BowlingRuleset = {
  ...BOWLING_USBC_2026_PRESET,
  bakerPlayers: 4,
  perPair: 2,
  stepladderFinalists: null,
  entryKinds: ['team'],
  matchMinutes: 150,
  teamFormat: 'summed',
};

/*
 * ---------------------------------------------------------------------------
 * Averages and handicap
 * ---------------------------------------------------------------------------
 */

/** An entered average: pins per game as the bowler's book shows it, over `games` games. */
export interface BowlingAverage {
  readonly average: number | null;
  readonly games: number;
}

/**
 * The average a bowler is handicapped from (Rule 319): their entering average
 * when it rests on `minimumAverageGames` or more, else the assigned average,
 * else none (`null`: the bowler bowls scratch). Fractions are dropped.
 */
export function bowlingAverageOf(
  rules: Pick<BowlingRuleset, 'minimumAverageGames' | 'assignedAverage'>,
  entered: BowlingAverage,
): number | null {
  if (entered.average !== null && entered.games >= rules.minimumAverageGames) {
    return Math.floor(entered.average);
  }
  return rules.assignedAverage;
}

/**
 * One game's handicap (Rule 100d(2)): `percent` % of (basis − average),
 * fractions dropped, never below 0, at most the cap; 0 in a scratch event or
 * for a bowler without an average. Integer arithmetic: `⌊(basis − avg) × pct ÷ 100⌋`.
 */
export function bowlingHandicap(
  rules: Pick<BowlingRuleset, 'scoring' | 'handicapBasis' | 'handicapPercent' | 'handicapCap'>,
  average: number | null,
): number {
  if (rules.scoring === 'scratch' || average === null) return 0;
  const difference = Math.max(0, rules.handicapBasis - average);
  const handicap = Math.floor((difference * rules.handicapPercent) / 100);
  return rules.handicapCap === null ? handicap : Math.min(handicap, rules.handicapCap);
}

/**
 * A card's handicap per game: one bowler's, or a Baker team's from the mean of
 * its players' averages (fractions dropped) taken as one bowler — the players
 * share one game (q1392, a working default: USBC leaves Baker handicap to the
 * League Operations Handbook). A team member without an average makes the
 * team scratch unless an average is assigned.
 */
export function bowlingCardHandicap(
  rules: Pick<
    BowlingRuleset,
    | 'scoring'
    | 'handicapBasis'
    | 'handicapPercent'
    | 'handicapCap'
    | 'minimumAverageGames'
    | 'assignedAverage'
  >,
  averages: readonly BowlingAverage[],
): number {
  if (averages.length === 0) return 0;
  const used = averages.map((entered) => bowlingAverageOf(rules, entered));
  if (used.some((average) => average === null)) return 0;
  const sum = used.reduce<number>((total, average) => total + (average ?? 0), 0);
  return bowlingHandicap(rules, Math.floor(sum / used.length));
}

export type BowlingCardProblem = 'games_mismatch' | 'game_range' | 'averages_mismatch';

/**
 * Whether a card fits its rules: `gamesPerRound` slots (TASK-247b: every
 * member's, for a summed team — `bowlingCardSlots`), each 0–300 or not entered yet.
 */
export function bowlingCardProblem(
  rules: Pick<BowlingRuleset, 'gamesPerRound' | 'teamFormat'>,
  card: { readonly games: readonly (number | null)[]; readonly averages: readonly unknown[] },
  players: number,
): BowlingCardProblem | null {
  if (card.games.length !== bowlingCardSlots(rules, players)) return 'games_mismatch';
  for (const game of card.games) {
    if (game === null) continue;
    if (!Number.isInteger(game) || game < 0 || game > BOWLING_GAME_MAX) return 'game_range';
  }
  if (card.averages.length !== players) return 'averages_mismatch';
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * The leaderboard
 * ---------------------------------------------------------------------------
 */

export interface BowlingCard {
  readonly entryId: string;
  readonly round: number;
  readonly games: readonly (number | null)[];
  readonly averages: readonly BowlingAverage[];
}

export interface BowlingLeaderboardRow {
  readonly entryId: string;
  /** 1-based; equal totals share it (Rule 326: ties stand unless a playoff is held). */
  readonly position: number | null;
  readonly scratch: number;
  readonly handicap: number;
  /** Scratch plus handicap × games bowled. */
  readonly total: number;
  readonly gamesBowled: number;
  /** The handicap one game carries. */
  readonly handicapPerGame: number;
}

/**
 * Highest total first. Every round's games must be entered for a position;
 * entries still bowling follow, unranked, with what they have so far.
 */
export function bowlingLeaderboard(input: {
  readonly rules: BowlingRuleset;
  readonly entryIds: readonly string[];
  readonly cards: readonly BowlingCard[];
}): BowlingLeaderboardRow[] {
  const { rules } = input;
  const needed = rules.rounds * rules.gamesPerRound;
  const summed = bowlingTeamFormatOf(rules) === 'summed';
  const lines = input.entryIds.map((entryId) => {
    let scratch = 0;
    let handicap = 0;
    let bowled = 0;
    let perGame = 0;
    for (const card of input.cards) {
      if (card.entryId !== entryId) continue;
      // TASK-247b (q1411): a summed team's card is every member's series.
      if (summed && card.averages.length > 1) {
        const members = bowlingMemberGames(card.games, rules.gamesPerRound, card.averages.length);
        const series = bowlingTeamSeries(
          rules,
          members.map((games, index) => ({
            games,
            average: card.averages[index] ?? { average: null, games: 0 },
          })),
        );
        if (card.round === 1) perGame = series.handicapPerGame;
        scratch += series.scratch;
        handicap += series.handicap;
        bowled += series.gamesComplete;
        continue;
      }
      const each = bowlingCardHandicap(rules, card.averages);
      if (card.round === 1) perGame = each;
      for (const game of card.games) {
        if (game === null) continue;
        scratch += game;
        handicap += each;
        bowled += 1;
      }
    }
    return { entryId, scratch, handicap, total: scratch + handicap, bowled, perGame };
  });
  const complete = lines.filter((line) => line.bowled === needed);
  const open = lines.filter((line) => line.bowled !== needed);
  complete.sort((x, y) => y.total - x.total || (x.entryId < y.entryId ? -1 : 1));
  open.sort((x, y) => y.total - x.total || (x.entryId < y.entryId ? -1 : 1));
  const rows: BowlingLeaderboardRow[] = [];
  for (const [index, line] of complete.entries()) {
    const previous = rows[index - 1];
    const shares = previous !== undefined && previous.total === line.total;
    rows.push({
      entryId: line.entryId,
      position: shares ? previous.position : index + 1,
      scratch: line.scratch,
      handicap: line.handicap,
      total: line.total,
      gamesBowled: line.bowled,
      handicapPerGame: line.perGame,
    });
  }
  for (const line of open) {
    rows.push({
      entryId: line.entryId,
      position: null,
      scratch: line.scratch,
      handicap: line.handicap,
      total: line.total,
      gamesBowled: line.bowled,
      handicapPerGame: line.perGame,
    });
  }
  return rows;
}

/*
 * ---------------------------------------------------------------------------
 * Squads and lane pairs (q1393)
 * ---------------------------------------------------------------------------
 */

export interface BowlingLaneSlot {
  readonly entryId: string;
  /** 1-based squad (a session; squads bowl one after another). */
  readonly squad: number;
  readonly startsAt: Date;
  /** The odd lane of the pair the entry starts game 1 on (1 → lanes 1–2). */
  readonly lane: number;
}

export interface BowlingLaneRequest {
  /** The first squad's start; each later squad starts `squadMinutes` after the one before. */
  readonly firstSquadAt: Date;
  readonly squadMinutes: number;
  /** The odd lane the house assigns first (1, 3, …). */
  readonly firstLane: number;
  /** Lane pairs the house gives one squad. */
  readonly pairs: number;
}

/**
 * Fills squads in entry order, `perPair` entries to a pair and `pairs` pairs to
 * a squad, the next squad starting when the last is due to finish.
 */
export function bowlingLaneList(
  entryIds: readonly string[],
  perPair: number,
  request: BowlingLaneRequest,
): BowlingLaneSlot[] {
  const size = Math.max(1, perPair);
  const pairs = Math.max(1, request.pairs);
  const perSquad = size * pairs;
  return entryIds.map((entryId, index) => {
    const squad = Math.floor(index / perSquad);
    const pair = Math.floor((index % perSquad) / size);
    return {
      entryId,
      squad: squad + 1,
      startsAt: new Date(request.firstSquadAt.getTime() + squad * request.squadMinutes * 60_000),
      lane: request.firstLane + 2 * pair,
    };
  });
}

/**
 * TASK-247c (q1416): the lanes a round's start list uses — from the lowest
 * pair's odd lane to the highest pair's even lane (a pair is two lanes, and
 * entries move within the squad's pairs, Rule 320a). `null` when no card has a
 * lane yet.
 */
export function bowlingRoundLanes(
  slots: readonly { readonly lane: number | null }[],
): { readonly first: number; readonly last: number } | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const slot of slots) {
    if (slot.lane === null) continue;
    first = first === null ? slot.lane : Math.min(first, slot.lane);
    last = last === null ? slot.lane + 1 : Math.max(last, slot.lane + 1);
  }
  return first === null || last === null ? null : { first, last };
}

/**
 * The odd lane of the pair an entry bowls game `game` (1-based) on, moving
 * `movePairsEachGame` pairs to the right after each game and wrapping within
 * the squad's `pairs` pairs from `firstLane` (Rule 320a).
 */
export function bowlingLaneForGame(
  slot: Pick<BowlingLaneSlot, 'lane'>,
  game: number,
  movePairsEachGame: number,
  request: Pick<BowlingLaneRequest, 'firstLane' | 'pairs'>,
): number {
  const pairs = Math.max(1, request.pairs);
  const start = Math.floor((slot.lane - request.firstLane) / 2);
  const pair = (((start + (game - 1) * movePairsEachGame) % pairs) + pairs) % pairs;
  return request.firstLane + 2 * pair;
}

/*
 * ---------------------------------------------------------------------------
 * The stepladder final (q1394)
 * ---------------------------------------------------------------------------
 */

/** One stepladder game as entered: the challenger (`a`) and the higher seed (`b`). */
export const StepladderGameSchema = z
  .object({
    a: z.int().min(0).max(BOWLING_GAME_MAX),
    b: z.int().min(0).max(BOWLING_GAME_MAX),
    /** The roll-off's winner when the totals (with handicap) are equal; derived otherwise. */
    winner: z.enum(['a', 'b']).nullable(),
  })
  .strict();
export type StepladderGame = z.infer<typeof StepladderGameSchema>;

export interface StepladderState {
  /** The match to bowl next, as finalist seeds (1 = top qualifier), or `null` when done. */
  readonly next: { readonly step: number; readonly a: number; readonly b: number } | null;
  /** Seeds in their final places (index 0 = champion) once done; places decided so far otherwise. */
  readonly placings: readonly (number | null)[];
  readonly champion: number | null;
}

/**
 * Where a stepladder of `finalists` stands after `winners` (each game's winner
 * side, in order): step 1 is seed `finalists` against `finalists − 1`, each
 * later step the last winner against the next seed up, the last against seed 1.
 * The loser of step k places `finalists − k + 1`.
 */
export function stepladderState(
  finalists: number,
  winners: readonly ('a' | 'b')[],
): StepladderState {
  const placings: (number | null)[] = Array.from({ length: finalists }, () => null);
  let holder = finalists;
  const steps = finalists - 1;
  for (let step = 1; step <= Math.min(winners.length, steps); step += 1) {
    const higher = finalists - step;
    const winner = winners[step - 1] === 'a' ? holder : higher;
    const loser = winner === holder ? higher : holder;
    placings[finalists - step] = loser;
    holder = winner;
  }
  if (winners.length >= steps) {
    placings[0] = holder;
    return { next: null, placings, champion: holder };
  }
  const step = winners.length + 1;
  return { next: { step, a: holder, b: finalists - step }, placings, champion: null };
}

/**
 * The winner side of a stepladder game: the higher total with each side's
 * handicap added; on equal totals the roll-off winner the entry names
 * (`null` when none was named — the game is refused).
 */
export function stepladderWinner(
  game: StepladderGame,
  handicap: { readonly a: number; readonly b: number },
): 'a' | 'b' | null {
  const a = game.a + handicap.a;
  const b = game.b + handicap.b;
  if (a !== b) {
    const derived = a > b ? 'a' : 'b';
    return game.winner === null || game.winner === derived ? derived : null;
  }
  return game.winner;
}

/*
 * ---------------------------------------------------------------------------
 * A summed team (q1406)
 * ---------------------------------------------------------------------------
 *
 * Beside Baker (one game bowled in turn), the common team event has each member
 * bowl **their own games** and the team's score is the members' games summed.
 * Its handicap is the **sum of the individual handicaps** (each Rule 100d(2) on
 * the member's own average, fractions dropped per bowler, a member without an
 * acceptable average carrying none unless one is assigned) — the "sum of
 * individual handicap" basis USBC leaves to the event, a working default
 * recorded in q1406. A pure engine first (the TASK-245 rule): the ruleset field
 * and the per-member card are TASK-247b's.
 */

/** One member of a summed team: their games of one round (`null` = not entered) and average. */
export interface BowlingTeamMember {
  readonly games: readonly (number | null)[];
  readonly average: BowlingAverage;
}

export interface BowlingTeamSeries {
  /** Pins bowled by every member, summed. */
  readonly scratch: number;
  /** The team's handicap per game: the members' handicaps summed. */
  readonly handicapPerGame: number;
  /** Handicap × the team games complete (a game counts once every member has bowled it). */
  readonly handicap: number;
  readonly total: number;
  /** Team games every member has entered. */
  readonly gamesComplete: number;
}

/**
 * A summed team's series in one round: the members' pins added, and the
 * members' handicaps added once per team game that every member has bowled.
 */
export function bowlingTeamSeries(
  rules: Pick<
    BowlingRuleset,
    | 'scoring'
    | 'handicapBasis'
    | 'handicapPercent'
    | 'handicapCap'
    | 'minimumAverageGames'
    | 'assignedAverage'
  >,
  members: readonly BowlingTeamMember[],
): BowlingTeamSeries {
  let scratch = 0;
  let handicapPerGame = 0;
  let games = Number.POSITIVE_INFINITY;
  for (const member of members) {
    handicapPerGame += bowlingHandicap(rules, bowlingAverageOf(rules, member.average));
    let entered = 0;
    for (const game of member.games) {
      if (game === null) continue;
      scratch += game;
      entered += 1;
    }
    games = Math.min(games, entered);
  }
  const gamesComplete = members.length === 0 ? 0 : games;
  const handicap = handicapPerGame * gamesComplete;
  return { scratch, handicapPerGame, handicap, total: scratch + handicap, gamesComplete };
}
