/**
 * What the Colyseus room is told about a game (`RPS-2`, `RPS-6`; P59, ADR-067).
 *
 * A pure projection of the two rows onto `RpsRoomView`, and deliberately a
 * narrow one. The room is a *different deployable*, and on a bad day it is a
 * process somebody is debugging with a proxy attached, so what crosses to it is
 * what both players may see at the same instant and nothing more:
 *
 * - **Whether** each seat has committed or revealed in the open cycle — never
 *   the hash, never the pick. One player can have revealed while the other has
 *   not, and a room that knew that pick could leak it.
 * - Both picks of a cycle **once it is resolved**, which the players are shown
 *   anyway.
 *
 * Nothing here decides anything: the resolution is copied off `result_json`,
 * which `GameService.decideCycle` wrote under the game's lock.
 */

import {
  RpsCycleResolutionKindSchema,
  RpsCycleReasonSchema,
  RpsSeatSchema,
  type RpsRoomResolvedCycle,
  type RpsRoomView,
  type RpsSeat,
} from '@jeiger/contracts';

import type { RpsCycleRow, RpsGameRow } from './entities/rps-game.entity.js';
import { RpsGameStore } from './rps-game.store.js';

export function toRoomView(game: RpsGameRow, cycles: readonly RpsCycleRow[]): RpsRoomView {
  const seatOfUser = (userId: string | null): RpsSeat | null =>
    userId === null ? null : (RpsGameStore.seatOf(game, userId) ?? null);

  const open =
    game.currentCycle === 0
      ? undefined
      : cycles.find((cycle) => cycle.cycleNo === game.currentCycle && cycle.resolvedAt === null);

  return {
    gameId: game.id,
    eventId: game.eventId,
    state: game.state,
    bestOf: game.bestOf,
    score: { challenger: game.score.challenger, challengee: game.score.challengee },
    openCycle:
      open === undefined
        ? null
        : {
            cycleNo: open.cycleNo,
            opensAt: open.opensAt.toISOString(),
            closesAt: open.closesAt.toISOString(),
            challenger: { committed: open.p1Commit !== null, revealed: open.p1Reveal !== null },
            challengee: { committed: open.p2Commit !== null, revealed: open.p2Reveal !== null },
          },
    cycles: cycles
      .filter((cycle) => cycle.resolvedAt !== null)
      .toSorted((a, b) => a.cycleNo - b.cycleNo)
      .map(resolvedCycle),
    winner: seatOfUser(game.winnerId),
    forfeitedBy: seatOfUser(game.forfeitedBy),
    fallbackReason: game.fallbackReason,
    decidedAt: game.decidedAt?.toISOString() ?? null,
  };
}

function resolvedCycle(cycle: RpsCycleRow): RpsRoomResolvedCycle {
  const result = (cycle.result ?? {}) as Record<string, unknown>;
  const picks = RpsGameStore.picksOf(cycle);
  const winner = RpsSeatSchema.safeParse(result['winner']);
  return {
    cycleNo: cycle.cycleNo,
    challengerPick: picks.challenger,
    challengeePick: picks.challengee,
    // Parsed rather than cast: a row written by an older build that the schema
    // no longer describes should fail loudly here, not in a player's arena.
    kind: RpsCycleResolutionKindSchema.parse(result['kind']),
    reason: RpsCycleReasonSchema.parse(result['reason']),
    winner: winner.success ? winner.data : null,
    // `resolvedAt` is non-null — the caller filtered on it.
    resolvedAt: (cycle.resolvedAt as Date).toISOString(),
  };
}
