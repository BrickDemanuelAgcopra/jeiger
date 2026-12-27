/**
 * An authorization request in flight (`AUTH-1`).
 *
 * Holds the PKCE verifier, the nonce and what the request was *for*, keyed by
 * the `state` handed to the browser.
 *
 * **In Redis rather than in a signed cookie**, for two reasons. The mobile
 * clients complete this flow without a cookie jar, so a cookie would need a
 * second mechanism beside it. And a server-side record is what makes `state`
 * genuinely single-use: the callback deletes it, so a replayed authorization
 * response finds nothing — whereas a cookie survives until it expires and a
 * stateless signed value cannot be revoked at all.
 *
 * **The record says whether this flow was started by a signed-in user.**
 * `linkToUserId` is what separates "sign me in with Google" from "connect
 * Google to the account I am already in", and it is recorded at *start* rather
 * than read from the callback — because the callback arrives from a browser
 * redirect that may carry no session at all, and trusting a claim in it would
 * let anyone attach their provider account to somebody else's JEIGER account.
 */

import { Injectable } from '@nestjs/common';
import type { OauthProvider } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { OAUTH_STATE_PREFIX, OAUTH_STATE_TTL_SECONDS } from '../identity.constants.js';

export interface OauthFlowRecord {
  readonly provider: OauthProvider;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly redirectUri: string;
  /** Set when a signed-in user started the flow to *link* rather than sign in. */
  readonly linkToUserId?: string;
  /** The hash the phone app started with; only its secret finishes the flow (TASK-306). */
  readonly appChallenge?: string;
  readonly startedAt: number;
}

const key = (state: string): string => `${OAUTH_STATE_PREFIX}:${state}`;

@Injectable()
export class OauthStateStore {
  constructor(@InjectRedis('cache') private readonly redis: RedisKeyValue) {}

  async save(state: string, record: OauthFlowRecord): Promise<Date> {
    await this.redis.set(key(state), JSON.stringify(record), 'EX', OAUTH_STATE_TTL_SECONDS);
    return new Date(Date.now() + OAUTH_STATE_TTL_SECONDS * 1_000);
  }

  /**
   * Read the record **and delete it**, so a `state` works exactly once.
   *
   * Not atomic — Redis's `GETDEL` would be, and `RedisKeyValue` deliberately
   * does not expose it — so two simultaneous callbacks with one `state` could
   * both read before either deletes. That is not a hole worth a wider port:
   * both would then present the same authorization code to the provider, and
   * the provider refuses the second. The delete is what stops a *later* replay,
   * which is the case that matters.
   */
  async consume(state: string): Promise<OauthFlowRecord | null> {
    const raw = await this.redis.get(key(state));
    if (raw === null) return null;
    await this.redis.del(key(state));

    try {
      return JSON.parse(raw) as OauthFlowRecord;
    } catch {
      return null;
    }
  }
}
