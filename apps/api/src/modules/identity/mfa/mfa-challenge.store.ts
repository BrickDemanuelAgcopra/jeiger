/**
 * The two short-lived things a second-factor flow needs, both in Redis
 * (`AUTH-4`).
 *
 * **A pending login.** A password has been verified and no session exists yet.
 * That state has to be *single-use and revocable*, which is exactly what a
 * self-contained token cannot be: a signed JWT the client replays is a JWT that
 * works twice, and there would be nothing to delete when the challenge is
 * spent. So the whole record lives here under `sha256(mfaToken)`, the token is
 * 256 bits of `randomBytes`, and completing or abandoning the login removes it.
 * The same argument `opaque-token.ts` makes about refresh tokens.
 *
 * **A WebAuthn challenge.** The random bytes an authenticator must sign back.
 * Server-side and single-use, so a captured assertion cannot be replayed: the
 * verification consumes the challenge, and a second presentation finds nothing.
 * `@simplewebauthn/server` will happily verify a challenge a caller supplies —
 * this store is what makes sure the caller is not the one supplying it.
 *
 * Neither record holds anything worth reading out of a Redis snapshot: a user
 * id and a challenge, no address, no code, no key. The attempt counter is a
 * separate `INCR` key rather than a field of the record, for the reason
 * `OtpStore`'s counters are — a read-modify-write turns a limit of five into
 * however many requests fit in a round trip.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import type { ClientPlatform } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter, RedisKeyValue } from '../../../infra/redis/redis.types.js';
import {
  MFA_PENDING_TTL_SECONDS,
  MFA_PREFIX,
  WEBAUTHN_CHALLENGE_TTL_SECONDS,
} from '../identity.constants.js';
import { hashOpaqueToken, mintOpaqueToken } from '../tokens/opaque-token.js';

/** The Redis surface this store uses. */
export type MfaRedis = RedisKeyValue & RedisCounter;

/**
 * What a pending login remembers between the password and the factor.
 *
 * The request context is carried across so that the session, when it is
 * finally opened, records the device the *login* came from rather than the
 * device that happened to submit the code. They are the same client in every
 * normal flow, and keeping them the same is what makes the device list honest.
 */
export interface PendingLogin {
  readonly userId: string;
  readonly ip: string | undefined;
  readonly userAgent: string | undefined;
  readonly deviceId: string | undefined;
  readonly platform: ClientPlatform | undefined;
  readonly country: string | undefined;
  readonly locale: string | undefined;
  /**
   * TASK-107b · the brand the password step was asked on (`RequestContext.brand`),
   * so the session the second factor opens is held to the same storefront. A
   * record written before this field existed has none, and binds nothing.
   */
  readonly brand?: string | null | undefined;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** A minted pending login: the handle for the client, and the record. */
export interface IssuedPendingLogin {
  readonly mfaToken: string;
  readonly record: PendingLogin;
}

/** A WebAuthn challenge in flight. */
export interface WebAuthnChallenge {
  /** base64url, as `generate*Options` produced it. */
  readonly challenge: string;
  /** Null for a discoverable-credential sign-in, which names no account. */
  readonly userId: string | null;
  readonly purpose: 'register' | 'authenticate';
  readonly expiresAt: number;
}

const pendingKey = (tokenHash: string): string => `${MFA_PREFIX.pending}:${tokenHash}`;
const attemptsKey = (tokenHash: string): string => `${MFA_PREFIX.attempts}:${tokenHash}`;
const challengeKey = (id: string): string => `${MFA_PREFIX.webauthn}:${id}`;

@Injectable()
export class MfaChallengeStore {
  private readonly logger = new Logger(MfaChallengeStore.name);

  constructor(@InjectRedis('cache') private readonly redis: MfaRedis) {}

  /* ---------------------------------------------------------------- pending */

  async openPendingLogin(
    login: Omit<PendingLogin, 'issuedAt' | 'expiresAt'>,
  ): Promise<IssuedPendingLogin> {
    const minted = mintOpaqueToken();
    const now = Date.now();
    const record: PendingLogin = {
      ...login,
      issuedAt: now,
      expiresAt: now + MFA_PENDING_TTL_SECONDS * 1000,
    };

    await this.redis.set(
      pendingKey(minted.hash),
      JSON.stringify(record),
      'EX',
      MFA_PENDING_TTL_SECONDS,
    );
    return { mfaToken: minted.token, record };
  }

  /** Read a pending login without spending it — a wrong code must not end it. */
  async readPendingLogin(mfaToken: string): Promise<PendingLogin | null> {
    const raw = await this.redis.get(pendingKey(hashOpaqueToken(mfaToken)));
    if (raw === null) return null;

    try {
      return JSON.parse(raw) as PendingLogin;
    } catch (error) {
      // A record this process wrote and cannot read is corruption, not user
      // input. Treated as absent so the caller answers "sign in again".
      this.logger.error(
        `unreadable pending-login record: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  /** Spend it. Called on success, and on the attempt that exhausts the budget. */
  async closePendingLogin(mfaToken: string): Promise<void> {
    const hash = hashOpaqueToken(mfaToken);
    await this.redis.del(pendingKey(hash));
    await this.redis.del(attemptsKey(hash));
  }

  /**
   * Count one wrong answer and report how many are left.
   *
   * `INCR` first, `EXPIRE` after — the same shape as `OtpThrottle`. A counter
   * whose key outlives its pending login is harmless: the login is gone, so
   * nothing can consume the budget anyway.
   */
  async countFailure(mfaToken: string, maxAttempts: number): Promise<number> {
    const key = attemptsKey(hashOpaqueToken(mfaToken));
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, MFA_PENDING_TTL_SECONDS);
    return Math.max(0, maxAttempts - used);
  }

  /* --------------------------------------------------------------- webauthn */

  async openChallenge(
    challenge: string,
    purpose: WebAuthnChallenge['purpose'],
    userId: string | null,
  ): Promise<{ challengeId: string; expiresAt: Date }> {
    const challengeId = randomUUID();
    const expiresAt = new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_SECONDS * 1000);
    const record: WebAuthnChallenge = {
      challenge,
      userId,
      purpose,
      expiresAt: expiresAt.getTime(),
    };

    await this.redis.set(
      challengeKey(challengeId),
      JSON.stringify(record),
      'EX',
      WEBAUTHN_CHALLENGE_TTL_SECONDS,
    );
    return { challengeId, expiresAt };
  }

  /**
   * Read and delete in one call.
   *
   * Deleting *before* the assertion is verified is deliberate: a challenge is
   * spent by being answered, right or wrong. Keeping it alive for a retry would
   * let an attacker grind assertions against one challenge, which is the replay
   * this store exists to prevent — and the honest cost is that a user whose
   * fingerprint scan fails presses the button again.
   */
  async consumeChallenge(challengeId: string): Promise<WebAuthnChallenge | null> {
    const key = challengeKey(challengeId);
    const raw = await this.redis.get(key);
    if (raw === null) return null;
    await this.redis.del(key);

    try {
      const record = JSON.parse(raw) as WebAuthnChallenge;
      return record.expiresAt > Date.now() ? record : null;
    } catch (error) {
      this.logger.error(
        `unreadable WebAuthn challenge: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }
}
