/**
 * A one-time code to an **email** address (TASK-173 · `RSVP-7`; PRD §12
 * q1262, q1275) — how a Meetup share-link visitor proves an address without
 * an account.
 *
 * **The OTP's shape, not a second implementation** (q1262). The code is
 * `OtpStore`'s (`generateCode`, the keyed `hash`, the constant-time
 * `matches`); the limits are the OTP's config rows — `auth.otp_length`,
 * `auth.otp_expiry_minutes`, `auth.otp_max_attempts`,
 * `auth.otp_resend_limit`, `auth.otp_resend_cooldown_seconds`, and the
 * per-origin `auth.otp_max_per_ip_per_hour` against the **same** origin
 * counter (an email is a message too) — plus one of its own,
 * `auth.otp_max_per_email_per_hour`, counted by the address's blind index;
 * the message is `account.otp`'s email channel. What differs is only where
 * the challenge is addressed and what it is for.
 *
 * - **One live challenge per (purpose, address).** Starting again within the
 *   cooldown is refused; after it, a new code replaces the old (the old one
 *   stops working) and counts as a resend, up to the resend limit.
 * - **Nothing says whether the address is known**: `start` answers the same
 *   shape for any address.
 * - **Redis, with a TTL** — the challenge is gone when it expires, is used, or
 *   runs out of attempts. The address itself is never a key: the blind index is.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter, RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { BlindIndex } from '../crypto/blind-index.js';
import { RequestFingerprint } from '../crypto/request-fingerprint.js';
import { OtpStore } from './otp-store.js';
import { OtpThrottle } from './otp-throttle.js';

/**
 * What a challenge is for; the rsvp module's is `meetup_guest:<eventId>`.
 *
 * An account's own address has two (TASK-306): `verify_email` is the signed-in
 * account's, and `verify_email:signed_out` the one a public route can start and
 * answer for any address. Kept apart so a stranger who knows an address can
 * neither replace nor use up the code its owner is typing.
 */
export type EmailChallengePurpose =
  `meetup_guest:${string}` | 'verify_email' | 'verify_email:signed_out';

export type EmailChallengeStart =
  | { readonly kind: 'sent'; readonly expiresInMinutes: number }
  | { readonly kind: 'throttled'; readonly retryAfterSeconds: number };

export type EmailChallengeVerify = 'ok' | 'wrong' | 'expired' | 'too_many_attempts';

interface StoredChallenge {
  readonly challengeId: string;
  readonly codeHash: string;
  readonly attempts: number;
  readonly resends: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const PREFIX = 'auth:otp:email-challenge:v1';

@Injectable()
export class EmailChallengeService {
  private readonly logger = new Logger(EmailChallengeService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: RedisKeyValue & RedisCounter,
    private readonly codes: OtpStore,
    private readonly throttle: OtpThrottle,
    private readonly index: BlindIndex,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    private readonly fingerprint: RequestFingerprint,
  ) {}

  async start(input: {
    readonly email: string;
    readonly purpose: EmailChallengePurpose;
    readonly displayName?: string | undefined;
    /** The account the address belongs to, when there is one. */
    readonly userId?: string | undefined;
    readonly locale?: string | undefined;
    readonly country?: string | undefined;
    /** The caller's address, raw; hashed here (`RequestFingerprint`) as the OTP's is. */
    readonly ip: string | undefined;
  }): Promise<EmailChallengeStart> {
    const emailIndex = this.index.forEmail(input.email.trim());
    const key = keyOf(input.purpose, emailIndex);
    const [length, expiryMinutes, resendLimit, cooldownSeconds, perEmail, perIp] =
      await Promise.all([
        this.config.get('auth.otp_length'),
        this.config.get('auth.otp_expiry_minutes'),
        this.config.get('auth.otp_resend_limit'),
        this.config.get('auth.otp_resend_cooldown_seconds'),
        this.config.get('auth.otp_max_per_email_per_hour'),
        this.config.get('auth.otp_max_per_ip_per_hour'),
      ]);

    const now = Date.now();
    const existing = await this.read(key);
    if (existing !== undefined) {
      const cooldownEnds = existing.issuedAt + cooldownSeconds * 1_000;
      if (now < cooldownEnds) {
        return { kind: 'throttled', retryAfterSeconds: Math.ceil((cooldownEnds - now) / 1_000) };
      }
      if (existing.resends >= resendLimit) {
        return {
          kind: 'throttled',
          retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1_000)),
        };
      }
    }

    for (const decision of [
      await this.throttle.consumeForEmail(emailIndex, perEmail),
      await this.throttle.consumeForIp(this.fingerprint.hashIp(input.ip), perIp),
    ]) {
      if (!decision.allowed)
        return { kind: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const challengeId = randomUUID();
    const code = this.codes.generateCode(length);
    const record: StoredChallenge = {
      challengeId,
      codeHash: this.codes.hash(challengeId, code),
      attempts: 0,
      resends: existing === undefined ? 0 : existing.resends + 1,
      issuedAt: now,
      expiresAt: now + expiryMinutes * 60_000,
    };
    await this.redis.set(key, JSON.stringify(record), 'EX', expiryMinutes * 60);

    await this.notifications.trigger({
      templateKey: 'account.otp',
      channels: ['email'],
      recipients: [
        {
          email: input.email.trim(),
          ...(input.userId === undefined ? {} : { userId: input.userId }),
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.locale === undefined ? {} : { locale: input.locale }),
          ...(input.country === undefined ? {} : { country: input.country }),
        },
      ],
      variables: { code, expiresInMinutes: expiryMinutes },
      idempotencyKey: `email-challenge:${challengeId}`,
    });
    return { kind: 'sent', expiresInMinutes: expiryMinutes };
  }

  async verify(input: {
    readonly email: string;
    readonly purpose: EmailChallengePurpose;
    readonly code: string;
  }): Promise<EmailChallengeVerify> {
    const key = keyOf(input.purpose, this.index.forEmail(input.email.trim()));
    const record = await this.read(key);
    if (record === undefined || record.expiresAt <= Date.now()) return 'expired';
    const maxAttempts = await this.config.get('auth.otp_max_attempts');
    if (record.attempts >= maxAttempts) {
      await this.redis.del(key);
      return 'too_many_attempts';
    }
    if (this.codes.matches(record.codeHash, this.codes.hash(record.challengeId, input.code))) {
      await this.redis.del(key);
      return 'ok';
    }
    const attempts = record.attempts + 1;
    if (attempts >= maxAttempts) {
      await this.redis.del(key);
      return 'too_many_attempts';
    }
    await this.redis.set(
      key,
      JSON.stringify({ ...record, attempts }),
      'EX',
      Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1_000)),
    );
    return 'wrong';
  }

  private async read(key: string): Promise<StoredChallenge | undefined> {
    try {
      const raw = await this.redis.get(key);
      return raw === null ? undefined : (JSON.parse(raw) as StoredChallenge);
    } catch (error) {
      this.logger.warn(
        `could not read an email challenge: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return undefined;
    }
  }
}

function keyOf(purpose: EmailChallengePurpose, emailIndex: string): string {
  return `${PREFIX}:${purpose}:${emailIndex}`;
}
