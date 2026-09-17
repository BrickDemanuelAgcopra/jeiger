/**
 * Is the Colyseus server alive? (PDD §9.2's fallback trigger.)
 *
 * The game server posts a heartbeat to `POST /internal/game/heartbeat` on a
 * schedule; this records when. Everything else — what the grace is, which games
 * it affects — is `GameService`'s.
 *
 * ## Redis, with a TTL, and no fallback to "probably fine"
 *
 * The key expires a good deal *after* the longest grace anybody would
 * configure, so a missing key is unambiguous: either nothing has ever beaten,
 * or it stopped long enough ago that the answer is the same. And when Redis
 * itself cannot be read, `lastSeenAt()` answers `null` — "we cannot tell you
 * the server is up" — which resolves as an outage.
 *
 * That is the opposite of the fail-open posture `SessionRevocation` takes, and
 * deliberately: failing open there logs everybody out on a Redis blip, which is
 * catastrophic and reversible; failing "open" here would hold events unconfirmed
 * behind a game nobody can play, which is exactly what PDD §9.2's availability
 * rule exists to prevent. Falling back is the safe direction — the event still
 * confirms, on a scheme anybody can check.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';

import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';

/** One key: there is one game server fleet, not one per game. */
const HEARTBEAT_KEY = 'rps:heartbeat';

/**
 * How long a heartbeat stays readable.
 *
 * Twenty-four hours — far longer than any plausible
 * `rps.outage_grace_minutes`, so the TTL never *becomes* the grace by accident.
 * The grace is a config row; this is only about not keeping a key forever.
 */
const HEARTBEAT_TTL_SECONDS = 24 * 60 * 60;

@Injectable()
export class GameHeartbeatService {
  private readonly logger = new Logger(GameHeartbeatService.name);

  constructor(@InjectRedis('cache') private readonly redis: RedisKeyValue) {}

  /** The game server says it is up. Called by the internal endpoint. */
  async beat(at = new Date()): Promise<void> {
    try {
      await this.redis.set(HEARTBEAT_KEY, at.toISOString(), 'EX', HEARTBEAT_TTL_SECONDS);
    } catch (error) {
      this.logger.error(
        `heartbeat not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * When the game server was last heard from, or `null`.
   *
   * `null` means "we cannot say it is up", which the caller treats as an
   * outage. A malformed value is also `null` rather than a throw: a corrupted
   * key should not take the API down.
   */
  async lastSeenAt(): Promise<Date | null> {
    try {
      const raw = await this.redis.get(HEARTBEAT_KEY);
      if (raw === null) return null;
      const at = new Date(raw);
      return Number.isNaN(at.getTime()) ? null : at;
    } catch (error) {
      this.logger.warn(
        `heartbeat unreadable, treating the game server as unavailable: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
