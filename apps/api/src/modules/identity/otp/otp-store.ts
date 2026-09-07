/**
 * Where a one-time code lives, and what shape it has (`AUTH-2`).
 *
 * PDD §5.1 assigns `otp_codes` to Redis, and it is the right store for
 * exactly the reasons this file is short: a code is written once, read at most
 * `auth.otp_max_attempts` times, must stop existing after
 * `auth.otp_expiry_minutes` whether or not anyone comes back for it, and is
 * worthless the moment it is spent. A PostgreSQL table would need a sweeper,
 * an index and a migration to hold something with a ten-minute life.
 *
 * Four decisions carry the security of this file.
 *
 * **The code is stored as a keyed hash, never as digits.** A six-digit code has
 * a million possible values, so an unkeyed digest is reversed instantly and a
 * Redis snapshot would otherwise hand over every live code on the platform.
 * `KeyMaterial.otpHash` is a subkey that can do nothing else — it cannot
 * decrypt a column and it cannot compute the blind index that finds an account.
 *
 * **Comparison is constant-time.** The hash is compared with `timingSafeEqual`,
 * for the same reason `BlindIndex.equals` exists: `===` on a hex string leaks
 * its matching prefix through timing, and a code is short enough for that to
 * matter.
 *
 * **The attempt and resend counters are `INCR`, not fields of the JSON.** A
 * read-modify-write on the record would let two concurrent guesses both read
 * "4 used" and both write "5", which is how a limit of five becomes a limit of
 * however many requests fit in a round trip. `INCR` is the only counter Redis
 * offers that two callers cannot disagree about.
 *
 * **The phone number is neither a key nor a readable value.** Keys carry the
 * challenge id and the blind index; the number itself — which the challenge has
 * to keep, because a resend has to send somewhere — is stored as the same
 * AES-256-GCM envelope `users.phone` holds, base64-encoded. Redis has no column
 * encryption and its snapshots are not the database's, so a plaintext number
 * here would be a second, unprotected copy of the column PDD §15 requires be
 * encrypted.
 */

import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import type { OtpPurpose } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter, RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { KeyMaterial } from '../crypto/key-material.js';
import { PiiCipher } from '../crypto/pii-cipher.js';
import { OTP_PREFIX } from '../identity.constants.js';

/**
 * Everything a challenge remembers between its two requests, as this module
 * uses it — the number decrypted.
 */
export interface OtpChallengeRecord {
  readonly purpose: OtpPurpose;
  /** Blind index of the number; what the per-phone throttle counts against. */
  readonly phoneIndex: string;
  /** The number, needed to send to it. Encrypted at rest — see the header. */
  readonly phone: string;
  readonly codeHash: string;
  /** Set for `verify_phone`: whose account this number is being attached to. */
  readonly userId?: string;
  readonly locale?: string;
  readonly country?: string;
  /** For the audit line and the response; the last channel used. */
  readonly channel: 'sms' | 'voice';
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** A newly minted code and the challenge that holds it. */
export interface MintedChallenge {
  readonly challengeId: string;
  readonly code: string;
  readonly record: OtpChallengeRecord;
}

/** Both counters, read together because every caller needs both. */
export interface OtpCounters {
  readonly attempts: number;
  readonly resends: number;
}

/** The Redis surface this store uses: string values plus atomic counters. */
export type OtpRedis = RedisKeyValue & RedisCounter;

const challengeKey = (id: string): string => `${OTP_PREFIX.challenge}:${id}`;
const attemptsKey = (id: string): string => `${OTP_PREFIX.challenge}:${id}:attempts`;
const resendsKey = (id: string): string => `${OTP_PREFIX.challenge}:${id}:resends`;
const cooldownKey = (id: string): string => `${OTP_PREFIX.cooldown}:${id}`;

@Injectable()
export class OtpStore {
  private readonly logger = new Logger(OtpStore.name);

  constructor(
    @InjectRedis('cache') private readonly redis: OtpRedis,
    private readonly keys: KeyMaterial,
    private readonly cipher: PiiCipher,
  ) {}

  /**
   * Generate a code of `length` digits.
   *
   * `randomInt` rather than `Math.random`: the second is a PRNG whose state can
   * be recovered from a handful of outputs, and "predict the next OTP" is the
   * whole attack. Leading zeros are kept — a code is a string of digits, not a
   * number, and dropping them would quietly shrink the keyspace by a tenth.
   */
  generateCode(length: number): string {
    let code = '';
    for (let index = 0; index < length; index += 1) code += String(randomInt(0, 10));
    return code;
  }

  /** Hash a code for storage and comparison. Keyed; see the header. */
  hash(challengeId: string, code: string): string {
    // The challenge id is mixed in so that one code's hash is meaningless
    // against another challenge — otherwise an attacker who learns any hash
    // learns the hash of that code everywhere.
    return createHmac('sha256', this.keys.otpHash)
      .update(`${challengeId}:${code}`, 'utf8')
      .digest('hex');
  }

  /** Constant-time comparison of two hex digests. */
  matches(expected: string, actual: string): boolean {
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(actual, 'utf8'));
  }

  /**
   * Create a challenge and store it, returning the code exactly once.
   *
   * The code is in the return value and nowhere else: it goes straight to the
   * SMS trigger and is never logged, never returned to a caller and never
   * written anywhere but this hash.
   */
  async create(
    input: Omit<OtpChallengeRecord, 'codeHash' | 'issuedAt' | 'expiresAt' | 'channel'> & {
      readonly channel: 'sms' | 'voice';
    },
    codeLength: number,
    ttlSeconds: number,
  ): Promise<MintedChallenge> {
    const challengeId = randomUUID();
    const code = this.generateCode(codeLength);
    const now = Date.now();

    const record: OtpChallengeRecord = {
      ...input,
      codeHash: this.hash(challengeId, code),
      issuedAt: now,
      expiresAt: now + ttlSeconds * 1_000,
    };

    await this.redis.set(challengeKey(challengeId), this.encode(record), 'EX', ttlSeconds);
    return { challengeId, code, record };
  }

  /** Read a challenge, or `null` when it expired or never existed. */
  async find(challengeId: string): Promise<OtpChallengeRecord | null> {
    const raw = await this.redis.get(challengeKey(challengeId));
    if (raw === null) return null;

    try {
      return this.decode(raw);
    } catch {
      // A record this process cannot read is a record from an older format.
      // Treated as absent rather than as an error: the caller asks for a new
      // code, which is the correct outcome either way.
      this.logger.warn(`discarded an unreadable OTP record for challenge ${challengeId}`);
      return null;
    }
  }

  /**
   * Replace the code on an existing challenge — a resend.
   *
   * The **expiry does not move**. A resend is a second copy of the same
   * challenge, not a new one; letting it extend the window would make
   * `auth.otp_expiry_minutes` mean "ten minutes after the last of however many
   * resends", which is not a limit. The attempt counter is not reset either, for
   * the same reason.
   */
  async replaceCode(
    challengeId: string,
    record: OtpChallengeRecord,
    codeLength: number,
    channel: 'sms' | 'voice',
  ): Promise<string | null> {
    const remainingSeconds = Math.floor((record.expiresAt - Date.now()) / 1_000);
    if (remainingSeconds <= 0) return null;

    const code = this.generateCode(codeLength);
    const updated: OtpChallengeRecord = {
      ...record,
      codeHash: this.hash(challengeId, code),
      channel,
    };
    await this.redis.set(challengeKey(challengeId), this.encode(updated), 'EX', remainingSeconds);
    return code;
  }

  /**
   * Spend the challenge.
   *
   * Deleting all four keys rather than marking the record used: there is
   * nothing left to answer once a code is accepted, and a record that lingers
   * is a record a replay can find.
   */
  async consume(challengeId: string): Promise<void> {
    await this.redis.del(challengeKey(challengeId));
    await this.redis.del(attemptsKey(challengeId));
    await this.redis.del(resendsKey(challengeId));
    await this.redis.del(cooldownKey(challengeId));
  }

  /** Count one wrong guess and answer how many have now been made. */
  async countAttempt(challengeId: string, ttlSeconds: number): Promise<number> {
    return this.bump(attemptsKey(challengeId), ttlSeconds);
  }

  /** Count one resend and answer how many have now been made. */
  async countResend(challengeId: string, ttlSeconds: number): Promise<number> {
    return this.bump(resendsKey(challengeId), ttlSeconds);
  }

  /** Both counters as they stand, for building a response. */
  async counters(challengeId: string): Promise<OtpCounters> {
    const [attempts, resends] = await Promise.all([
      this.readCount(attemptsKey(challengeId)),
      this.readCount(resendsKey(challengeId)),
    ]);
    return { attempts, resends };
  }

  /**
   * Claim the cooldown window, or say how long is left of it.
   *
   * `SET … NX` is the claim, and it is atomic — two clients pressing "resend"
   * at once produce one send and one refusal, which a read-then-write would
   * not. Returns `0` when the window was claimed and the remaining seconds when
   * it was not.
   */
  async claimCooldown(challengeId: string, seconds: number): Promise<number> {
    const claimed = await this.redis.set(cooldownKey(challengeId), '1', 'EX', seconds, 'NX');
    if (claimed !== null) return 0;

    const remainingMs = await this.redis.pttl(cooldownKey(challengeId));
    // `-1` (no TTL) and `-2` (key gone between the two commands) both mean
    // "nothing is actually holding the window", so the caller may proceed.
    return remainingMs > 0 ? Math.ceil(remainingMs / 1_000) : 0;
  }

  /** The stored form: the record with its number replaced by a ciphertext. */
  private encode(record: OtpChallengeRecord): string {
    const { phone, ...rest } = record;
    return JSON.stringify({
      ...rest,
      phoneEncrypted: this.cipher.encrypt('users.phone', phone).toString('base64'),
    });
  }

  private decode(raw: string): OtpChallengeRecord {
    const { phoneEncrypted, ...rest } = JSON.parse(raw) as Omit<OtpChallengeRecord, 'phone'> & {
      phoneEncrypted: string;
    };
    return {
      ...rest,
      phone: this.cipher.decrypt('users.phone', Buffer.from(phoneEncrypted, 'base64')),
    };
  }

  private async bump(key: string, ttlSeconds: number): Promise<number> {
    const value = await this.redis.incr(key);
    // Only on the first increment: re-expiring on every attempt would let a
    // steady trickle of guesses keep the counter alive past the code itself.
    if (value === 1) await this.redis.expire(key, Math.max(ttlSeconds, 1));
    return value;
  }

  private async readCount(key: string): Promise<number> {
    const raw = await this.redis.get(key);
    const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
}
