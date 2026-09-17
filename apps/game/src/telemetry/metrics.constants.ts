/**
 * Every instrument `apps/game` emits — PDD §17's Game row (P59).
 *
 * One file, so the Grafana Game dashboard P60 fills in has one place to read
 * names from, and a test that fails when a panel names something the code does
 * not emit (the arrangement `apps/api/src/telemetry/metrics.constants.ts` has).
 *
 * Prometheus sees these through the collector as `jeiger_game_rooms_active`,
 * `jeiger_game_reconnects_total` and so on.
 */

export const GAME_METER = 'jeiger-game';

export const GAME_METRICS = {
  /** Rooms open in this process. An up-down counter, summed across pods. */
  roomsActive: 'jeiger.game.rooms.active',
  /** Seats that dropped and either came back (`resumed`) or did not (`expired`). */
  reconnects: 'jeiger.game.reconnects',
  /** Cycles the room saw decided by a missing pick — `forfeit` or `match_forfeit`. */
  forfeits: 'jeiger.game.forfeits',
  /**
   * Milliseconds, two stages: `deadline` — a window's `closes_at` to the
   * resolution the forfeit job wrote; `observe` — that resolution to the room
   * showing it. The first is the authoritative timer's lag, the second the
   * room's.
   */
  resolutionLatency: 'jeiger.game.resolution.latency',
  /** Internal API calls that failed, by operation. */
  apiErrors: 'jeiger.game.api.errors',
  heartbeatFailures: 'jeiger.game.heartbeat.failures',
} as const;
