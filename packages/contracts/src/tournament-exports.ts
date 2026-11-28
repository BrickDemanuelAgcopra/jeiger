/**
 * A tournament's results in a governing body's import layout (`TRN-12`;
 * TASK-248d, PRD §12 q1451, q1452): files a director downloads and hands on by
 * hand — no partner API is called (submission waits for partner access, q1360).
 *
 * - **DUPR** ({@link duprMatchesCsv}): the 27 columns of DUPR's club "Import
 *   Matches via CSV" template, one row per match. DUPR's own help article
 *   (dupr.zendesk.com, "Adding Matches via CSV") names the path to the template
 *   but its header row could not be read from a DUPR source; the columns are the
 *   template as copied into a public tool (github.com/johnpathe/dupr-match-entry,
 *   `dupr-csv-import-template.csv`), and they agree with DUPR's RaaS match API
 *   (dupr.gitbook.io: team A/B, games 1–5 per team, `yyyy-MM-dd`, sideout or
 *   rally). q1451 records what is unconfirmed (`matchType` `S` for singles).
 * - **USATT** ({@link usattResultsCsv}): the `Match Results` sheet of USATT's
 *   Results Template (usatt.org, "Tournament Resources",
 *   `USATT_tournament_results_template_2026.xls`): `Winner Name`,
 *   `Winner Membership#`, `Loser Name`, `Loser Membership#`, `Scores`, `Event` —
 *   read from the file itself. Singles only: USATT's Tournament Guide (2016,
 *   ch. 13 §4.b) says draw sheets of doubles and other non-rated events are not
 *   sent. How `Scores` is written is not stated in the template (q1452).
 *
 * Both share the q1360 rules: only a **final, played** result (never a forfeit,
 * walkover or retirement — neither layout has a field that would flag one, so
 * flagging is leaving it out and counting it), never a bye (a bye is no match,
 * and a match missing a side is left out), each match **once, in match-id
 * order**. A governing body's ID is filled only where JEIGER stores one — it
 * stores none, so those cells are blank for the director to fill. Every cell
 * goes through {@link toCsv}, so a typed name is inert in a spreadsheet.
 */

import { toCsv } from './broadcasts.js';
import type { GameScore, MatchOutcome, TournamentEntryKind } from './tournament-rulesets.js';

/** One player of a side as the files name them. */
export interface ExportPlayer {
  readonly name: string;
  /** The governing body's ID, where JEIGER stores one (it stores none yet). */
  readonly federationId: string | null;
}

/** One match as both exports read it. */
export interface ExportMatch {
  readonly matchId: string;
  /** The day the accepted result was recorded, in the tournament's zone (`yyyy-MM-dd`). */
  readonly date: string;
  readonly tournamentTitle: string;
  readonly divisionName: string;
  readonly entryKind: TournamentEntryKind;
  readonly status: string;
  readonly rulingRequired: boolean;
  readonly outcome: MatchOutcome | null;
  readonly winnerSide: 'a' | 'b' | null;
  readonly games: readonly GameScore[];
  /** Each side's players (empty for a side the draw never filled). */
  readonly sideA: readonly ExportPlayer[];
  readonly sideB: readonly ExportPlayer[];
}

/** Why a match is not a row of an export. */
export const EXPORT_EXCLUSIONS = [
  'not_final',
  'not_played',
  'no_opponent',
  'team',
  'doubles',
  'too_many_games',
] as const;
export type ExportExclusion = (typeof EXPORT_EXCLUSIONS)[number];

/** A file and what it left out (by match id, in match-id order). */
export interface ExportFile {
  readonly csv: string;
  readonly rows: number;
  readonly excluded: readonly { readonly matchId: string; readonly reason: ExportExclusion }[];
}

/** The exclusions both formats share. */
function commonExclusion(match: ExportMatch): ExportExclusion | null {
  if (match.status !== 'final' || match.rulingRequired || match.winnerSide === null) {
    return 'not_final';
  }
  if (match.sideA.length === 0 || match.sideB.length === 0) return 'no_opponent';
  if (match.outcome !== 'played') return 'not_played';
  if (match.entryKind === 'team') return 'team';
  return null;
}

function build(
  matches: readonly ExportMatch[],
  header: readonly string[],
  exclusion: (match: ExportMatch) => ExportExclusion | null,
  row: (match: ExportMatch) => readonly string[],
): ExportFile {
  const seen = new Set<string>();
  const rows: (readonly string[])[] = [];
  const excluded: { matchId: string; reason: ExportExclusion }[] = [];
  for (const match of [...matches].toSorted((x, y) => x.matchId.localeCompare(y.matchId))) {
    if (seen.has(match.matchId)) continue;
    seen.add(match.matchId);
    const reason = commonExclusion(match) ?? exclusion(match);
    if (reason === null) rows.push(row(match));
    else excluded.push({ matchId: match.matchId, reason });
  }
  return { csv: toCsv(header, rows), rows: rows.length, excluded };
}

/* --------------------------------------------------------------------- DUPR */

/** DUPR's club "Import Matches via CSV" header row, column for column (q1451). */
export const DUPR_MATCH_CSV_HEADER = [
  'matchType',
  'event',
  'date',
  'playerA1',
  'playerA1DuprId',
  'playerA1ExternalId',
  'playerA2',
  'playerA2DuprId',
  'playerA2ExternalId',
  'playerB1',
  'playerB1DuprId',
  'playerB1ExternalId',
  'playerB2',
  'playerB2DuprId',
  'playerB2ExternalId',
  'teamAGame1',
  'teamBGame1',
  'teamAGame2',
  'teamBGame2',
  'teamAGame3',
  'teamBGame3',
  'teamAGame4',
  'teamBGame4',
  'teamAGame5',
  'teamBGame5',
  'location',
  'scoreType',
] as const;

/** The most games a DUPR row holds. */
export const DUPR_MAX_GAMES = 5;

/** A pickleball ruleset's `scoring` as DUPR's `scoreType` names it. */
export function duprScoreType(scoring: 'side_out' | 'rally'): 'SIDEOUT' | 'RALLY' {
  return scoring === 'rally' ? 'RALLY' : 'SIDEOUT';
}

function duprPlayer(player: ExportPlayer | undefined): string[] {
  // The external ID is the club's own reference; JEIGER gives none (no account id leaves).
  return player === undefined ? ['', '', ''] : [player.name, player.federationId ?? '', ''];
}

/**
 * A pickleball tournament's matches as DUPR's import file. Singles is `S` and
 * doubles `D`; games past what the match played stay blank, as the template
 * asks; `location` is left blank (JEIGER keeps no address on the tournament).
 */
export function duprMatchesCsv(
  matches: readonly ExportMatch[],
  scoreType: 'SIDEOUT' | 'RALLY',
): ExportFile {
  return build(
    matches,
    DUPR_MATCH_CSV_HEADER,
    (match) => (match.games.length > DUPR_MAX_GAMES ? 'too_many_games' : null),
    (match) => {
      const games: string[] = [];
      for (let index = 0; index < DUPR_MAX_GAMES; index += 1) {
        const game = match.games[index];
        games.push(
          game === undefined ? '' : String(game.a),
          game === undefined ? '' : String(game.b),
        );
      }
      return [
        // A rotating-partner game is a singles entry playing in pairs: count the side.
        match.sideA.length === 1 && match.sideB.length === 1 ? 'S' : 'D',
        `${match.tournamentTitle} — ${match.divisionName}`,
        match.date,
        ...duprPlayer(match.sideA[0]),
        ...duprPlayer(match.sideA[1]),
        ...duprPlayer(match.sideB[0]),
        ...duprPlayer(match.sideB[1]),
        ...games,
        '',
        scoreType,
      ];
    },
  );
}

/* -------------------------------------------------------------------- USATT */

/** The `Match Results` sheet of USATT's Results Template, column for column (q1452). */
export const USATT_RESULTS_HEADER = [
  'Winner Name',
  'Winner Membership#',
  'Loser Name',
  'Loser Membership#',
  'Scores',
  'Event',
] as const;

/**
 * A match's games from the winner's side, `11-5, 9-11, 11-8` — every cell
 * starts with a digit, so it is never read as a formula (q1452 records that the
 * template does not say how USATT writes scores).
 */
export function usattScores(games: readonly GameScore[], winnerSide: 'a' | 'b'): string {
  return games
    .map((game) =>
      winnerSide === 'a'
        ? `${String(game.a)}-${String(game.b)}`
        : `${String(game.b)}-${String(game.a)}`,
    )
    .join(', ');
}

/** A table tennis tournament's singles results as USATT's Results Template rows. */
export function usattResultsCsv(matches: readonly ExportMatch[]): ExportFile {
  return build(
    matches,
    USATT_RESULTS_HEADER,
    (match) =>
      match.entryKind === 'singles' && match.sideA.length === 1 && match.sideB.length === 1
        ? null
        : 'doubles',
    (match) => {
      const winnerSide = match.winnerSide === 'b' ? 'b' : 'a';
      const winner = (winnerSide === 'a' ? match.sideA : match.sideB)[0];
      const loser = (winnerSide === 'a' ? match.sideB : match.sideA)[0];
      return [
        winner?.name ?? '',
        winner?.federationId ?? '',
        loser?.name ?? '',
        loser?.federationId ?? '',
        usattScores(match.games, winnerSide),
        match.divisionName,
      ];
    },
  );
}
