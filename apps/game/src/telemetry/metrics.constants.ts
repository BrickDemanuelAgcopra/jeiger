/**
 * Every instrument `apps/game` emits — PDD §17's Game row (P59).
 *
 * The declarations (name, kind, unit, attributes) live in
 * `@jeiger/contracts` (`game-telemetry.ts`) since P60, because `apps/api`'s
 * dashboard test must derive the same Prometheus names and cannot import this
 * app's source. This file keeps the short names the instruments are created
 * from.
 *
 * Prometheus sees these through the collector as `jeiger_game_rooms_active`,
 * `jeiger_game_reconnects_total` and so on.
 */

import { GAME_SERVER_METER, GAME_SERVER_METRICS } from '@jeiger/contracts';

export const GAME_METER = GAME_SERVER_METER;

export const GAME_METRICS = {
  roomsActive: GAME_SERVER_METRICS.roomsActive.name,
  reconnects: GAME_SERVER_METRICS.reconnects.name,
  forfeits: GAME_SERVER_METRICS.forfeits.name,
  resolutionLatency: GAME_SERVER_METRICS.resolutionLatency.name,
  apiErrors: GAME_SERVER_METRICS.apiErrors.name,
  heartbeatFailures: GAME_SERVER_METRICS.heartbeatFailures.name,
} as const;
