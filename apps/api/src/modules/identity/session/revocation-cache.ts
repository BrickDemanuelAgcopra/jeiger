/**
 * The revocation marker — what makes "log out all devices" immediate.
 *
 * An access token is a signed statement that cannot be recalled; the honest
 * consequence of PDD §15's "short-lived access tokens" is that a revoked
 * session keeps working until its current token lapses. For a refresh token
 * that is fine — it is a database read either way — but `AUTH-3` promises
 * "revoke all sessions" and a user who has just discovered someone else in
 * their account does not want a fifteen-minute answer.
 *
 * So the guard does one `GET` per authenticated request against a marker keyed
 * by session id, written whenever a session is revoked, with a TTL equal to the
 * longest an access token can outlive it. Not a denylist of *tokens*: the
 * session is the unit that gets revoked, there is one marker per revocation
 * rather than one per issued token, and the entry disappears on its own once no
 * token signed for that session can still be valid.
 *
 * **It fails open, and that is a considered choice.** If Redis is unreachable
 * the guard proceeds on the token's own signature and expiry. Failing closed
 * would turn a Redis blip into a total authentication outage for every user;
 * failing open costs, at worst, up to `security.access_token_ttl_minutes` of
 * continued access for a session that was revoked during the outage, while
 * refresh — which is a PostgreSQL read — is already dead. The exposure is
 * bounded and visible; the alternative is not. Every miss is logged at `error`.
 *
 * This is the opposite of `FlagsService`'s fail-closed and the same as the
 * notification throttle's fail-open, for the same reason in both cases: fail in
 * the direction where a store outage does not become a product outage, unless
 * the thing being protected is a capability that must never leak.
 */

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { REVOCATION_PREFIX } from '../identity.constants.js';

/** The marker's value carries nothing; presence is the whole message. */
const MARKER = '1';

export const revocationKey = (sessionId: string): string => `${REVOCATION_PREFIX}:${sessionId}`;

@Injectable()
export class RevocationCache {
  private readonly logger = new Logger(RevocationCache.name);

  constructor(@InjectRedis('cache') private readonly cache: RedisKeyValue) {}

  /**
   * Mark a session revoked for `ttlSeconds` — the access-token lifetime, so the
   * entry outlives every token that could still name this session and no longer.
   */
  async revoke(sessionId: string, ttlSeconds: number): Promise<void> {
    try {
      await this.cache.set(revocationKey(sessionId), MARKER, 'EX', Math.max(ttlSeconds, 1));
    } catch (error) {
      // Logged, not thrown: the session row in PostgreSQL is already revoked,
      // so refresh is dead regardless. Failing the request here would turn a
      // cache outage into "you cannot log out", which is the worse outcome.
      this.logger.error(
        `could not write the revocation marker for session ${sessionId}; ` +
          `access tokens already issued stay valid until they expire: ${reason(error)}`,
      );
    }
  }

  /** True when the session is known to be revoked. Unreachable Redis answers false. */
  async isRevoked(sessionId: string): Promise<boolean> {
    try {
      return (await this.cache.get(revocationKey(sessionId))) !== null;
    } catch (error) {
      this.logger.error(`revocation check for session ${sessionId} failed open: ${reason(error)}`);
      return false;
    }
  }

  /**
   * Drop a marker.
   *
   * Only used when a session is *created* — a fresh session id is a new uuid so
   * a stale marker is impossible in practice, but a revoked session's id being
   * reused by anything (a restored dump, a test fixture) would otherwise make
   * the new session unusable in a way nothing explains.
   */
  async clear(sessionId: string): Promise<void> {
    try {
      await this.cache.del(revocationKey(sessionId));
    } catch (error) {
      this.logger.error(`could not clear the revocation marker: ${reason(error)}`);
    }
  }
}

const reason = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';
