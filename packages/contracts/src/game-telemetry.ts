/**
 * The instruments `apps/game` emits — PDD §17's Game row, the room's half
 * (P59 named them, P60 moved the declarations here).
 *
 * ## Why this is in contracts
 *
 * Two deployables read these names: the game server creates the instruments,
 * and `apps/api`'s `test/infra/observability.test.ts` checks that every
 * `jeiger_game_*` series the Grafana Game dashboard plots is one something
 * emits. A panel that names a metric nobody emits draws an empty graph, and an
 * empty graph reads as "quiet". The API test cannot import another app's source
 * (each app's `rootDir` is its own), so the one list both need lives in the
 * package both already depend on.
 *
 * Each declaration carries its **kind and unit** because that is what decides
 * the Prometheus name the collector exports — an up-down counter has no
 * `_total`, a millisecond histogram gains `_milliseconds_bucket` — and the API
 * test derives the name through the same translation it uses for its own
 * metrics.
 */

/** The meter the game server records under (`otel_scope_name`). */
export const GAME_SERVER_METER = 'jeiger-game';

export interface GameServerMetricDeclaration {
  readonly name: string;
  /** `gauge` for an up-down counter: Prometheus sees a non-monotonic sum as a gauge. */
  readonly kind: 'counter' | 'gauge' | 'histogram';
  readonly unit: '' | 'ms';
  readonly attributes: readonly string[];
}

export const GAME_SERVER_METRICS = {
  /** Rooms open in this process. An up-down counter, summed across pods. */
  roomsActive: { name: 'jeiger.game.rooms.active', kind: 'gauge', unit: '', attributes: [] },
  /** Seats that dropped and either came back (`resumed`) or did not (`expired`). */
  reconnects: {
    name: 'jeiger.game.reconnects',
    kind: 'counter',
    unit: '',
    attributes: ['outcome'],
  },
  /** Cycles the room saw decided by a missing pick — `forfeit` or `match_forfeit`. */
  forfeits: { name: 'jeiger.game.forfeits', kind: 'counter', unit: '', attributes: ['kind'] },
  /**
   * Milliseconds, two stages: `deadline` — a window's `closes_at` to the
   * resolution the forfeit job wrote; `observe` — that resolution to the room
   * showing it.
   */
  resolutionLatency: {
    name: 'jeiger.game.resolution.latency',
    kind: 'histogram',
    unit: 'ms',
    attributes: ['stage'],
  },
  /** Internal API calls that failed, by operation. */
  apiErrors: {
    name: 'jeiger.game.api.errors',
    kind: 'counter',
    unit: '',
    attributes: ['operation'],
  },
  heartbeatFailures: {
    name: 'jeiger.game.heartbeat.failures',
    kind: 'counter',
    unit: '',
    attributes: [],
  },
} as const satisfies Record<string, GameServerMetricDeclaration>;
