/**
 * The room's absolute state, projected for one viewer (P62 · TASK-062).
 *
 * The room syncs one seat-named state to both players (`rps-state.ts`); the
 * design layer draws a viewer-relative `RpsViewState` (P12b). This is the one
 * projection between them, and it is pure so every phase is a table test.
 *
 * ## It decides nothing
 *
 * Every outcome here is read, never computed. A cycle's winner is the room's
 * `winner` column projected through the contracts' `cycleResultFor`, which
 * never compares two picks; a match's outcome is the room's `winner` against
 * the viewer's seat; and the 0 % / 100 % of `RPS-5` are the contracts'
 * `RPS_WINNER_PERCENT` / `RPS_LOSER_PERCENT`, the same constants the binding
 * writes. There is no beats-table in this app, and `test/unit/rps-purity.test.ts`
 * fails the build if one is ever imported.
 *
 * ## Two sources, one shape
 *
 * Before the socket is up, and while it is down, the page still has P58's
 * `GET /games/:gameId` — enough to draw the window, the score and the viewer's
 * own progress, so a player can still commit through the API while the room
 * is being rebuilt (ADR-067: the room moves nothing). Once a snapshot arrives
 * it takes over, because it also knows the opponent's progress and connection.
 *
 * ## What is announced is not what is stored
 *
 * A resolved cycle stays in `cycles`; the sheet announces one only while the
 * `cycle_resolved` message that carried it is being shown (`announced`). A
 * room rebuilt after a restart announces nothing (ADR-067 §2), and neither
 * does this: history is drawn from the record, the sheet from the message.
 */

import {
  cycleResultFor,
  RPS_LOSER_PERCENT,
  RPS_WINNER_PERCENT,
  type GameView,
  type RpsCycleResolution,
  type RpsCycleResult,
  type RpsHandKind,
  type RpsPhase,
  type RpsPlayer,
  type RpsRenderMode,
  type RpsRoomCycleSnapshot,
  type RpsRoomMatchDecided,
  type RpsRoomResolvedCycle,
  type RpsRoomStateSnapshot,
  type RpsSeat,
  type RpsViewState,
} from '@jeiger/contracts';

import { arenaSkinOf } from '@/lib/game/virtual-goods-stub';

/** What the page knows about the two people and the event; presentation only. */
export interface ArenaPresentation {
  readonly seat: RpsSeat;
  readonly me: RpsPlayer;
  readonly opponent: RpsPlayer;
  readonly eventTitle: string;
  readonly stake?: RpsViewState['stake'];
}

export interface ProjectionInput {
  readonly game: GameView;
  readonly snapshot: RpsRoomStateSnapshot | null;
  readonly presentation: ArenaPresentation;
  /** The scene actually drawn, after the device and reduced-motion fallbacks. */
  readonly renderMode: RpsRenderMode;
  /** The cycle the sheet is announcing right now, from `cycle_resolved`. */
  readonly announced: RpsRoomResolvedCycle | null;
  /** A `match_decided` message the snapshot has not caught up with yet. */
  readonly decided: RpsRoomMatchDecided | null;
  /** The viewer's own sealed pick for the open cycle, if this tab holds one. */
  readonly localPick: RpsHandKind | null;
}

const other = (seat: RpsSeat): RpsSeat => (seat === 'challenger' ? 'challengee' : 'challenger');

/** The row's three columns back into the contracts' discriminated shape. */
export function toResolution(
  cycle: Pick<RpsRoomCycleSnapshot, 'kind' | 'winner' | 'reason'>,
): RpsCycleResolution {
  switch (cycle.kind) {
    case 'played':
      return { kind: 'played', winner: cycle.winner, reason: 'played' };
    case 'forfeit':
      return { kind: 'forfeit', winner: cycle.winner ?? 'challenger', reason: 'forfeit' };
    case 'match_forfeit':
      return {
        kind: 'match_forfeit',
        winner: cycle.winner ?? 'challenger',
        reason: 'double_no_pick',
      };
    case 'cancel':
      return { kind: 'cancel', reason: 'double_no_pick' };
    default:
      return { kind: 'replay', reason: cycle.reason ?? 'double_no_pick' };
  }
}

function resultFor(
  seat: RpsSeat,
  cycle: Pick<
    RpsRoomCycleSnapshot,
    'cycleNo' | 'challengerPick' | 'challengeePick' | 'kind' | 'winner' | 'reason'
  >,
): RpsCycleResult {
  return cycleResultFor(seat, {
    cycleNo: cycle.cycleNo,
    challengerPick: cycle.challengerPick,
    challengeePick: cycle.challengeePick,
    resolution: toResolution(cycle),
  });
}

function finalResultFor(
  seat: RpsSeat,
  winner: RpsSeat | null,
): RpsViewState['finalResult'] | undefined {
  if (winner === null) return undefined;
  const won = winner === seat;
  return {
    outcome: won ? 'win' : 'loss',
    myPercent: won ? RPS_WINNER_PERCENT : RPS_LOSER_PERCENT,
    opponentPercent: won ? RPS_LOSER_PERCENT : RPS_WINNER_PERCENT,
  };
}

export function toViewState(input: ProjectionInput): RpsViewState {
  const { game, snapshot, presentation, announced, decided } = input;
  const { seat } = presentation;
  const opponentSeat = other(seat);

  const live = snapshot !== null && snapshot.gameState !== null;
  const state = decided !== null ? 'Finished' : live ? snapshot.gameState! : game.state;
  const bestOf = live && snapshot.bestOf > 0 ? snapshot.bestOf : game.bestOf;

  const mine = live ? snapshot[seat] : null;
  const theirs = live ? snapshot[opponentSeat] : null;
  const myCommitted = mine?.committed ?? game.currentCycle?.committed ?? false;
  const myRevealed = mine?.revealed ?? game.currentCycle?.revealed ?? false;

  const cycles: readonly RpsCycleResult[] = live
    ? snapshot.cycles.map((cycle) => resultFor(seat, cycle))
    : [];

  const scores = live
    ? {
        me: seat === 'challenger' ? snapshot.challengerScore : snapshot.challengeeScore,
        opponent: seat === 'challenger' ? snapshot.challengeeScore : snapshot.challengerScore,
      }
    : { me: game.myScore, opponent: game.opponentScore };

  const winner = decided?.winner ?? (live ? snapshot.winner : null);
  const outcomeFromApi =
    game.outcome === undefined ? null : game.outcome === 'win' ? seat : opponentSeat;

  let phase: RpsPhase;
  let closesAt: string | null = null;
  let lastCycleResult: RpsCycleResult | undefined;

  switch (state) {
    case 'Created':
      phase = 'waiting';
      break;
    case 'Finished':
      phase = 'match_result';
      lastCycleResult = cycles.at(-1);
      break;
    case 'Cancelled':
      phase = 'cancelled';
      break;
    case 'Fallback':
      // The grace period is run by the API's outage clock, which this page
      // cannot see; by the time the room says `Fallback` it has been applied.
      phase = 'fallback';
      break;
    default: {
      if (announced !== null) {
        phase = 'cycle_result';
        lastCycleResult = resultFor(seat, announced);
        break;
      }
      const roomPhase = live ? snapshot.phase : undefined;
      const bothCommitted = roomPhase === 'reveal' || (myCommitted && (theirs?.committed ?? false));
      phase = bothCommitted ? 'reveal' : 'commit';
      closesAt = live ? snapshot.closesAt : (game.currentCycle?.closesAt ?? null);
    }
  }

  const cycleNo = live ? snapshot.cycleNo : (game.currentCycle?.cycleNo ?? 0);

  return {
    gameId: game.id,
    eventId: game.eventId,
    eventTitle: presentation.eventTitle,
    phase,
    cycleNo,
    bestOf,
    closesAt,
    scores,
    myCommit: myRevealed ? 'revealed' : myCommitted ? 'committed' : 'none',
    opponentConnected: theirs?.connected ?? false,
    opponentCommitted: theirs?.committed ?? false,
    me: presentation.me,
    opponent: presentation.opponent,
    ...(presentation.stake === undefined ? {} : { stake: presentation.stake }),
    ...(lastCycleResult === undefined ? {} : { lastCycleResult }),
    cycles,
    ...(phase === 'match_result'
      ? { finalResult: finalResultFor(seat, winner ?? outcomeFromApi) }
      : {}),
    ...(state === 'Fallback' && live && snapshot.fallbackReason !== null
      ? { fallbackReason: snapshot.fallbackReason }
      : {}),
    renderMode: input.renderMode,
    skins: { arena: arenaSkinOf(mine?.arenaSkin).id },
  };
}
