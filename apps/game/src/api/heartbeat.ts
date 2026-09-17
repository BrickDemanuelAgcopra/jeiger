/**
 * "A game server is running" — PDD §9.2's outage clock (P58, ADR-066 §6).
 *
 * The API's `GameHeartbeatService` writes the Redis key the fallback reads; this
 * posts to it on a fixed interval. The whole fleet shares one key, so every
 * replica beating is redundancy, not noise.
 *
 * The interval must stay far below `rps.outage_grace_minutes` (60 by default):
 * a missed beat or two is a blip, and only a silence as long as the grace makes
 * an event fall back to 50-50.
 */

import { messageOf, type Logger } from '../logger.js';
import type { GameMetrics } from '../telemetry/metrics.js';
import type { GameApi } from './game-api.client.js';

export class Heartbeat {
  private timer: NodeJS.Timeout | undefined;
  private lastOk: number | undefined;

  constructor(
    private readonly api: Pick<GameApi, 'heartbeat'>,
    private readonly options: {
      readonly intervalMs: number;
      readonly logger: Logger;
      readonly metrics: Pick<GameMetrics, 'heartbeatFailed'>;
      readonly now?: () => number;
    },
  ) {}

  /** Beat now, then on every interval until `stop()`. */
  start(): void {
    if (this.timer !== undefined) return;
    void this.beat();
    this.timer = setInterval(() => void this.beat(), this.options.intervalMs);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Has the API accepted a beat recently? Readiness asks this: a pod that
   * cannot reach the API can resolve no seat, so it should take no traffic.
   */
  healthy(): boolean {
    if (this.lastOk === undefined) return false;
    return this.now() - this.lastOk <= this.options.intervalMs * 3;
  }

  async beat(): Promise<void> {
    try {
      await this.api.heartbeat();
      this.lastOk = this.now();
    } catch (error) {
      this.options.metrics.heartbeatFailed();
      this.options.logger.warn('heartbeat not accepted', { error: messageOf(error) });
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
