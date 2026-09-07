/**
 * TOTP enrolment and verification (`AUTH-4`, RFC 6238).
 *
 * Enrolment is deliberately **two steps**. `begin()` generates a secret and
 * stores it *unconfirmed*; `confirm()` accepts a code produced from it and only
 * then does the account have a second factor. Doing it in one step would mean
 * an account protected by a secret its owner may never have successfully
 * scanned — a lockout with no way back except a support ticket.
 *
 * **The secret is encrypted, not hashed**, and it is the only credential in
 * this module that is. Every other one — a password, a refresh token, a
 * recovery code — is only ever *checked*, so a one-way digest suffices. A TOTP
 * verifier has to recompute the code, so it needs the secret back; it therefore
 * goes through `PiiCipher` under its own AAD (`user_totp.secret`), which is
 * the same AES-256-GCM envelope the phone column uses and is unreadable without
 * the mounted key file.
 *
 * **A code works exactly once.** RFC 6238 §5.2 requires it, and the reason is
 * concrete: a code is valid for a whole 30-second step, so the digits somebody
 * read over a shoulder — or phished thirty seconds ago — still work. Every
 * acceptance records the step it was accepted at, and anything at or below that
 * is refused. `otpauth`'s `validate` returns the *delta* from the current step,
 * which is exactly what turns "is this code valid" into "which step was it".
 *
 * The parameters are `TOTP_PARAMETERS` and are not configurable: they are what
 * every authenticator app implements, both ends must agree exactly, and
 * changing one breaks every enrolled device at once. See the constant.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import { Secret, TOTP } from 'otpauth';

import { PiiCipher } from '../crypto/pii-cipher.js';
import { UserTotp } from '../entities/user-totp.entity.js';
import {
  TOTP_ENROLMENT_TTL_MINUTES,
  TOTP_PARAMETERS,
  TOTP_SECRET_BYTES,
} from '../identity.constants.js';

/** What `begin()` hands back: everything the enrolment screen needs, once. */
export interface TotpEnrolment {
  readonly secret: string;
  readonly otpauthUri: string;
  readonly label: string;
  readonly issuer: string;
  readonly digits: number;
  readonly period: number;
  readonly expiresAt: Date;
}

@Injectable()
export class TotpService {
  private readonly logger = new Logger(TotpService.name);

  constructor(
    @InjectRepository(UserTotp) private readonly secrets: Repository<UserTotp>,
    private readonly cipher: PiiCipher,
  ) {}

  /** The confirmed row, or null. `null` means "this account has no TOTP". */
  async confirmedFor(userId: string): Promise<UserTotp | null> {
    const row = await this.secrets.findOne({ where: { userId } });
    return row === null || row.confirmedAt === null ? null : row;
  }

  async isEnabled(userId: string): Promise<boolean> {
    return (await this.confirmedFor(userId)) !== null;
  }

  /**
   * Start an enrolment.
   *
   * Overwrites any *unconfirmed* row: an abandoned enrolment is not a
   * credential and re-scanning is the normal way out of "I closed the tab". A
   * confirmed row is left alone — `MfaService` refuses the request before
   * reaching here, because silently replacing a working authenticator would be
   * a takeover primitive for whoever has a live session.
   *
   * @param label What the authenticator app shows: the account's address or
   * number, so a person with several accounts can tell the entries apart.
   */
  async begin(userId: string, label: string, issuer: string): Promise<TotpEnrolment> {
    // `{ size }` rather than `{ buffer }`: otpauth's own generator is
    // `node:crypto.randomBytes` on this runtime (it falls back to
    // `crypto.getRandomValues` in a browser), so handing it a length is the
    // same CSPRNG with none of the ceremony of slicing a pooled `Buffer`'s
    // backing `ArrayBuffer` — which is a real hazard: `buffer.buffer` on a
    // pooled allocation is not the twenty bytes that were generated.
    const secret = new Secret({ size: TOTP_SECRET_BYTES });
    const expiresAt = new Date(Date.now() + TOTP_ENROLMENT_TTL_MINUTES * 60 * 1000);

    // `save` on a row whose primary key is `user_id`: an upsert by construction,
    // which is what makes restarting an enrolment idempotent.
    await this.secrets.save(
      this.secrets.create({
        userId,
        secretEncrypted: this.cipher.encrypt('user_totp.secret', secret.base32),
        confirmedAt: null,
        expiresAt,
        lastUsedCounter: null,
      }),
    );

    return {
      secret: secret.base32,
      otpauthUri: this.totpFor(secret, label, issuer).toString(),
      label,
      issuer,
      digits: TOTP_PARAMETERS.digits,
      period: TOTP_PARAMETERS.period,
      expiresAt,
    };
  }

  /**
   * Finish an enrolment: accept a code, and mark the secret confirmed.
   *
   * Returns false for an expired enrolment as well as a wrong code, because to
   * the person typing they are the same situation — start again — and the
   * caller's message says so.
   */
  async confirm(userId: string, code: string, at: Date = new Date()): Promise<boolean> {
    const row = await this.secrets.findOne({ where: { userId } });
    if (row === null || row.confirmedAt !== null) return false;
    if (row.expiresAt.getTime() <= at.getTime()) return false;

    const delta = this.deltaFor(row, code, at);
    if (delta === null) return false;

    await this.secrets.update(
      { userId },
      { confirmedAt: at, lastUsedCounter: String(this.counterFor(at) + delta) },
    );
    return true;
  }

  /**
   * Verify a code against a confirmed secret, and burn the step it used.
   *
   * The burn is a **conditional update** — `WHERE last_used_counter IS NULL OR
   * last_used_counter < $counter` — so two requests carrying the same code in
   * the same 30-second window produce one success and one refusal. A read of
   * `last_used_counter` followed by a write would let both through, which is
   * exactly the replay this exists to stop.
   */
  async verify(userId: string, code: string, at: Date = new Date()): Promise<boolean> {
    const row = await this.secrets.findOne({ where: { userId } });
    if (row === null || row.confirmedAt === null) return false;

    const delta = this.deltaFor(row, code, at);
    if (delta === null) return false;

    const counter = this.counterFor(at) + delta;
    const result = await this.secrets
      .createQueryBuilder()
      .update(UserTotp)
      .set({ lastUsedCounter: String(counter) })
      .where(
        'user_id = :userId AND (last_used_counter IS NULL OR last_used_counter < :counter)',
        { userId, counter: String(counter) },
      )
      .execute();

    if (result.affected === 0) {
      this.logger.warn(`refused a replayed TOTP code for user ${userId}`);
      return false;
    }
    return true;
  }

  /** Remove the secret. Idempotent; returns whether a row was there. */
  async remove(userId: string, manager?: EntityManager): Promise<boolean> {
    const repository = manager?.getRepository(UserTotp) ?? this.secrets;
    const result = await repository.delete({ userId });
    return (result.affected ?? 0) > 0;
  }

  /**
   * The RFC 6238 step delta a code matches, or null.
   *
   * `null` covers three cases that are one situation to the caller: the digits
   * are wrong, the drift is outside `TOTP_PARAMETERS.window`, or the stored
   * ciphertext could not be decrypted (a key file that changed). The last is
   * logged, because it is an operational failure rather than a user error.
   */
  private deltaFor(row: UserTotp, code: string, at: Date): number | null {
    let base32: string;
    try {
      base32 = this.cipher.decrypt('user_totp.secret', row.secretEncrypted);
    } catch (error) {
      this.logger.error(
        `could not decrypt the TOTP secret of user ${row.userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }

    return TOTP.validate({
      token: code.trim(),
      secret: Secret.fromBase32(base32),
      algorithm: TOTP_PARAMETERS.algorithm,
      digits: TOTP_PARAMETERS.digits,
      period: TOTP_PARAMETERS.period,
      window: TOTP_PARAMETERS.window,
      timestamp: at.getTime(),
    });
  }

  /** The current time step. `floor(unix seconds / period)`, per RFC 6238 §4.2. */
  private counterFor(at: Date): number {
    return Math.floor(at.getTime() / 1000 / TOTP_PARAMETERS.period);
  }

  private totpFor(secret: Secret, label: string, issuer: string): TOTP {
    return new TOTP({
      issuer,
      label,
      secret,
      algorithm: TOTP_PARAMETERS.algorithm,
      digits: TOTP_PARAMETERS.digits,
      period: TOTP_PARAMETERS.period,
    });
  }
}
