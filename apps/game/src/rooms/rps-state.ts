/**
 * The Colyseus state both players' clients receive (PDD §9.2; P59, ADR-067).
 *
 * Seat-named and absolute, like the view it is copied from — P12b's
 * `RpsViewState` is viewer-relative, and turning "challenger" into "me" is the
 * client's single projection (`cycleResultFor`), not the room's. Colyseus sends
 * one state to every client in a room, so anything here is seen by **both**
 * players, which is exactly why nothing secret is: no commit hash, no pick of
 * an open cycle, no user id.
 *
 * A missing value is the empty string rather than `undefined`, because a schema
 * field a client reads before its first patch should read as "nothing", not as
 * a runtime type error in a 3D scene.
 *
 * `applyView` is the one writer. It is pure over the state instance, so the
 * test that the state never carries a secret runs without a server.
 */

import { schema, t, type SchemaType } from '@colyseus/schema';
import { rpsRoomPhase, type RpsRoomView, type RpsSeat } from '@jeiger/contracts';

/**
 * The arena skin a seat shows until the virtual-goods inventory exists.
 *
 * PDD §9.4's catalogue is P102; until then every player has the default arena
 * (PRD §12 q336). Written once so P102 replaces a constant, not a guess.
 */
export const DEFAULT_ARENA_SKIN = 'default';

export const RpsSeatState = schema(
  {
    /** A client holds this seat's socket right now. False during `allowReconnection`. */
    connected: t.boolean().default(false),
    /** The seat has sealed a pick in the open cycle. Never what. */
    committed: t.boolean().default(false),
    /** The seat has revealed in the open cycle. Never what. */
    revealed: t.boolean().default(false),
    arenaSkin: t.string().default(DEFAULT_ARENA_SKIN),
  },
  'RpsSeatState',
);
export type RpsSeatState = SchemaType<typeof RpsSeatState>;

export const RpsCycleState = schema(
  {
    cycleNo: t.uint16().default(0),
    /** `''` for a seat that did not pick. */
    challengerPick: t.string().default(''),
    challengeePick: t.string().default(''),
    /** `played`, `forfeit`, `replay`, `cancel` or `match_forfeit`. */
    kind: t.string().default(''),
    reason: t.string().default(''),
    /** `challenger`, `challengee`, or `''` for none. */
    winner: t.string().default(''),
    resolvedAt: t.string().default(''),
  },
  'RpsCycleState',
);
export type RpsCycleState = SchemaType<typeof RpsCycleState>;

export const RpsRoomState = schema(
  {
    gameId: t.string().default(''),
    /** PDD §9.1: `Created`, `InProgress`, `Finished`, `Cancelled`, `Fallback`. */
    gameState: t.string().default(''),
    /** PDD §9.2: `commit`, `reveal` or `resolved`. */
    phase: t.string().default('commit'),
    /** `0` until the first window opens. */
    cycleNo: t.uint16().default(0),
    bestOf: t.uint8().default(0),
    /** The open window, as instants the server decided. `''` when none is open. */
    opensAt: t.string().default(''),
    closesAt: t.string().default(''),
    challengerScore: t.uint8().default(0),
    challengeeScore: t.uint8().default(0),
    challenger: t.ref(RpsSeatState).default(() => new RpsSeatState()),
    challengee: t.ref(RpsSeatState).default(() => new RpsSeatState()),
    /** Every decided cycle, ascending. */
    cycles: t.array(RpsCycleState),
    winner: t.string().default(''),
    forfeitedBy: t.string().default(''),
    fallbackReason: t.string().default(''),
    /** When the room last read the API successfully (ISO). `''` before the first read. */
    syncedAt: t.string().default(''),
  },
  'RpsRoomState',
);
export type RpsRoomState = SchemaType<typeof RpsRoomState>;

export function seatStateOf(state: RpsRoomState, seat: RpsSeat): RpsSeatState {
  return seat === 'challenger' ? state.challenger : state.challengee;
}

/**
 * Copy the authoritative view onto the synced state.
 *
 * Connection flags are the room's own knowledge and are left alone; everything
 * else is overwritten from the view, so a room that missed an update is
 * corrected by the next read rather than by reasoning about what it missed.
 * Cycles are appended, never rewritten — a resolved cycle does not change.
 */
export function applyView(state: RpsRoomState, view: RpsRoomView, syncedAt: Date): void {
  state.gameId = view.gameId;
  state.gameState = view.state;
  state.phase = rpsRoomPhase(view);
  state.bestOf = view.bestOf;
  state.challengerScore = view.score.challenger;
  state.challengeeScore = view.score.challengee;

  const open = view.openCycle;
  const last = view.cycles.at(-1)?.cycleNo ?? 0;
  state.cycleNo = open?.cycleNo ?? last;
  state.opensAt = open?.opensAt ?? '';
  state.closesAt = open?.closesAt ?? '';
  state.challenger.committed = open?.challenger.committed ?? false;
  state.challenger.revealed = open?.challenger.revealed ?? false;
  state.challengee.committed = open?.challengee.committed ?? false;
  state.challengee.revealed = open?.challengee.revealed ?? false;

  const known = new Set(state.cycles.map((cycle) => cycle.cycleNo));
  for (const cycle of view.cycles) {
    if (known.has(cycle.cycleNo)) continue;
    const row = new RpsCycleState();
    row.cycleNo = cycle.cycleNo;
    row.challengerPick = cycle.challengerPick ?? '';
    row.challengeePick = cycle.challengeePick ?? '';
    row.kind = cycle.kind;
    row.reason = cycle.reason;
    row.winner = cycle.winner ?? '';
    row.resolvedAt = cycle.resolvedAt;
    state.cycles.push(row);
  }

  state.winner = view.winner ?? '';
  state.forfeitedBy = view.forfeitedBy ?? '';
  state.fallbackReason = view.fallbackReason ?? '';
  state.syncedAt = syncedAt.toISOString();
}
