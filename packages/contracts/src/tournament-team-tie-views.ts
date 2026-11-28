/**
 * A table tennis team tie on the wire (`TRN-3`, `TRN-7`, `TRN-10`; TASK-245b,
 * PRD §12 q1440–q1443).
 *
 * A team division's match is a **tie**: the rubbers of its division's system
 * (`TEAM_TIE_SYSTEMS`), played in order and each recorded on its own
 * (`POST …/matches/:matchId/tie/rubbers`, an append-only row per rubber). The
 * tie's state is `teamTieState` over the recorded winners; once a team holds a
 * majority (or, without `stopOnClinch`, once every rubber is played) the tie's
 * result — the rubbers each team won, one `{a, b}` row the match wire already
 * carries — is reported through the normal match path, so the other team
 * confirms it and the bracket advances as for any match.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import { GameScoreSchema, MatchOutcomeSchema, MatchSideSchema } from './tournament-rulesets.js';
import {
  TEAM_RUBBER_STATUSES,
  TEAM_TIE_RUBBERS_MAX,
  TeamTieSystemSchema,
} from './tournament-team-ties.js';

/**
 * `POST …/matches/:matchId/tie/rubbers`: one rubber's result — its index in the
 * system's order (it must be the next one), and a score read like any table
 * tennis match against the frozen ruleset (`winner` named when it was not played
 * to its end).
 */
export const TournamentTieRubberInputSchema = z
  .object({
    rubber: z
      .int()
      .min(0)
      .max(TEAM_TIE_RUBBERS_MAX - 1),
    outcome: MatchOutcomeSchema,
    games: z.array(GameScoreSchema).max(7),
    winner: MatchSideSchema.nullable(),
  })
  .strict();
export type TournamentTieRubberInput = z.infer<typeof TournamentTieRubberInputSchema>;

const TieEntrySchema = z.object({ id: IdSchema, displayName: z.string() }).strict();

/** One rubber of a tie as the viewer sees it. */
export const TournamentTieRubberViewSchema = z
  .object({
    index: z.int().min(0),
    kind: z.enum(['singles', 'doubles']),
    /** The home team's letter (`A`) or pair (`B&C`, `pair` when nominated at the table). */
    a: z.string(),
    /** The away team's letter (`X`) or pair. */
    b: z.string(),
    status: z.enum(TEAM_RUBBER_STATUSES),
    outcome: MatchOutcomeSchema.nullable(),
    games: z.array(GameScoreSchema),
    winnerSide: MatchSideSchema.nullable(),
    recordedAt: z.string().nullable(),
  })
  .strict();
export type TournamentTieRubberView = z.infer<typeof TournamentTieRubberViewSchema>;

/** `GET …/matches/:matchId/tie`: the tie, its rubbers and how it stands. */
export const TournamentTieViewSchema = z
  .object({
    matchId: IdSchema,
    divisionId: IdSchema,
    system: TeamTieSystemSchema,
    stopOnClinch: z.boolean(),
    sides: z.object({ a: TieEntrySchema.nullable(), b: TieEntrySchema.nullable() }).strict(),
    rubbers: z.array(TournamentTieRubberViewSchema),
    /** Rubbers each team has won. */
    won: z.object({ a: z.int().min(0), b: z.int().min(0) }).strict(),
    /** Rubbers a team needs: a majority of the system's. */
    needed: z.int().min(1),
    winner: MatchSideSchema.nullable(),
    /** No rubber is left to play. */
    complete: z.boolean(),
    /** Whether the viewer may record the next rubber now (staff or a player, before the result). */
    canRecord: z.boolean(),
  })
  .strict();
export type TournamentTieView = z.infer<typeof TournamentTieViewSchema>;
