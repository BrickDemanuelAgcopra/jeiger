/**
 * The game server's instruments, behind a narrow interface (P59).
 *
 * Rooms and the heartbeat depend on `GameMetrics`, not on OpenTelemetry, so a
 * test hands them a recorder and asserts what was counted.
 *
 * Attributes are closed lists. A game id is **never** an attribute: a thousand
 * rooms would be a thousand series, and cardinality is what takes a Prometheus
 * down. Per-game detail belongs in logs and traces.
 */

import { GAME_SERVER_METRICS } from '@jeiger/contracts';
import { metrics, type Meter } from '@opentelemetry/api';

import { GAME_METER, GAME_METRICS } from './metrics.constants.js';

export type ApiOperation = 'join' | 'start' | 'state' | 'cosmetics' | 'heartbeat';
export type ResolutionStage = 'deadline' | 'observe';
export type ForfeitKind = 'forfeit' | 'match_forfeit';

export interface GameMetrics {
  roomOpened(): void;
  roomClosed(): void;
  reconnect(outcome: 'resumed' | 'expired'): void;
  forfeit(kind: ForfeitKind): void;
  resolutionLatency(stage: ResolutionStage, milliseconds: number): void;
  apiError(operation: ApiOperation): void;
  heartbeatFailed(): void;
}

export function createGameMetrics(meter: Meter = metrics.getMeter(GAME_METER)): GameMetrics {
  const rooms = meter.createUpDownCounter(GAME_METRICS.roomsActive, {
    description: 'Colyseus RPS rooms open in this process.',
  });
  const reconnects = meter.createCounter(GAME_METRICS.reconnects, {
    description: 'Dropped seats, by whether they came back inside the window.',
  });
  const forfeits = meter.createCounter(GAME_METRICS.forfeits, {
    description: 'Cycles decided by a missing pick.',
  });
  const latency = meter.createHistogram(GAME_METRICS.resolutionLatency, {
    description: 'Cycle resolution latency.',
    unit: GAME_SERVER_METRICS.resolutionLatency.unit,
  });
  const apiErrors = meter.createCounter(GAME_METRICS.apiErrors, {
    description: 'Internal API calls from the game server that failed.',
  });
  const heartbeatFailures = meter.createCounter(GAME_METRICS.heartbeatFailures, {
    description: 'Heartbeats the API did not accept.',
  });

  return {
    roomOpened: () => rooms.add(1),
    roomClosed: () => rooms.add(-1),
    reconnect: (outcome) => reconnects.add(1, { outcome }),
    forfeit: (kind) => forfeits.add(1, { kind }),
    resolutionLatency: (stage, milliseconds) =>
      latency.record(Math.max(0, milliseconds), { stage }),
    apiError: (operation) => apiErrors.add(1, { operation }),
    heartbeatFailed: () => heartbeatFailures.add(1),
  };
}
