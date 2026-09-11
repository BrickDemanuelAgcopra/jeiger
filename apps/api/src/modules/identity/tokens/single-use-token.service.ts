/**
 * Verification and reset links: issue, consume, and nothing else.
 *
 * PDD §15's rule for invitation links is the rule for both of these — "single-use
 * signed tokens, hashed at rest, expiring" — so they share one table
 * (`user_tokens`) and this one service, differing only in `purpose` and in
 * which config key sets the TTL.
 *
 * **Issuing invalidates the outstanding ones.** Asking for a second reset link
 * kills the first. Otherwise every "I didn't get the email, send it again"
 * leaves a growing set of live account-takeover credentials in an inbox, and
 * the one the user finally clicks is rarely the newest.
 *
 * **Consumption is a conditional update, not a read followed by a write.**
 * `UPDATE … WHERE id = $1 AND consumed_at IS NULL` returning one row is what
 * makes "single-use" hold under two concurrent clicks; checking the column and
 * then writing it would let both through.
 *
 * **The purpose is part of the lookup.** `consume('password_reset', token)`
 * will not accept a verification token, which matters more than it looks: a
 * verification link is sent to an address that may not yet belong to the person
 * asking, so accepting one as a reset would be a takeover primitive.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Repository } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { PiiCipher, type PiiField } from '../crypto/pii-cipher.js';
import { UserToken, type UserTokenPurpose } from '../entities/user-token.entity.js';
import { SingleUseTokenRejectedError } from '../identity.types.js';
import { hashOpaqueToken, mintOpaqueToken } from './opaque-token.js';

/** The AAD every token payload is sealed under. See `PiiField`. */
const PAYLOAD_FIELD: PiiField = 'user_tokens.payload';

/**
 * What a link carries, for the one purpose that carries anything.
 *
 * The blind index is supplied by the caller rather than computed here, because
 * `BlindIndex.forEmail` normalises an address the way the `users` lookup does
 * and this service has no business deciding what "the same address" means.
 */
export interface TokenPayload {
  readonly value: string;
  readonly index: string;
}

/** A link's token and when it stops working. */
export interface IssuedSingleUseToken {
  /** Handed to the holder once, inside a URL. Never stored. */
  readonly token: string;
  readonly expiresAt: Date;
  /** The same lifetime as the template's `expiresIn*` variable renders. */
  readonly ttlMinutes: number;
}

@Injectable()
export class SingleUseTokenService {
  constructor(
    @InjectRepository(UserToken) private readonly tokens: Repository<UserToken>,
    private readonly config: ConfigStore,
    private readonly cipher: PiiCipher,
  ) {}

  /**
   * Issue a link for one purpose, invalidating any outstanding one.
   *
   * `payload` is what the link will act on when it is clicked, and only
   * `email_change` has one (`AUTH-3`). It is stored encrypted with its blind
   * index beside it, and the two are written together or not at all — a
   * ciphertext nothing can look up is a row findable only by decrypting every
   * candidate.
   */
  async issue(
    userId: string,
    purpose: UserTokenPurpose,
    ipHash: string | null,
    payload?: TokenPayload,
  ): Promise<IssuedSingleUseToken> {
    const ttlMinutes = await this.ttlMinutesFor(purpose);
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
    const minted = mintOpaqueToken();

    // Marked consumed rather than deleted: the row is the evidence that a link
    // was issued, which is what answers "who asked for this reset and when".
    await this.tokens.update({ userId, purpose, consumedAt: IsNull() }, { consumedAt: new Date() });

    await this.tokens.save(
      this.tokens.create({
        userId,
        purpose,
        tokenHash: minted.hash,
        expiresAt,
        requestedIpHash: ipHash,
        payloadEncrypted:
          payload === undefined ? null : this.cipher.encrypt(PAYLOAD_FIELD, payload.value),
        payloadIndex: payload?.index ?? null,
      }),
    );

    return { token: minted.token, expiresAt, ttlMinutes };
  }

  /**
   * Whether an outstanding, unexpired token of one purpose already claims a
   * payload — "is somebody already moving to this address?".
   *
   * Consumed and expired rows are deliberately not counted: a link that was
   * used or has lapsed claims nothing, and treating it as a claim would make
   * an address unusable forever after one abandoned attempt.
   */
  async payloadIsClaimed(purpose: UserTokenPurpose, index: string): Promise<boolean> {
    const count = await this.tokens.count({
      where: {
        purpose,
        payloadIndex: index,
        consumedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
    });
    return count > 0;
  }

  /**
   * Consume a link, returning the user it belongs to.
   *
   * Throws {@link SingleUseTokenRejectedError} for unknown, expired and
   * already-consumed. The three reasons are distinguished for the log line;
   * the controller answers all of them identically, because "expired" and
   * "never existed" told apart is a probe for valid tokens.
   */
  async consume(purpose: UserTokenPurpose, token: string): Promise<string> {
    return (await this.consumeWithPayload(purpose, token)).userId;
  }

  /**
   * Consume a link and return what it was carrying.
   *
   * The payload comes from the **row**, never from the request: the whole
   * reason `email_change` stores one is that a confirm call could otherwise
   * name any address it liked and the link would authorise it.
   */
  async consumeWithPayload(
    purpose: UserTokenPurpose,
    token: string,
  ): Promise<{ userId: string; payload: string | null }> {
    const row = await this.tokens.findOne({
      where: { purpose, tokenHash: hashOpaqueToken(token) },
    });
    if (row === null) throw new SingleUseTokenRejectedError('unknown');
    if (row.consumedAt !== null) throw new SingleUseTokenRejectedError('consumed');
    if (row.expiresAt.getTime() <= Date.now()) throw new SingleUseTokenRejectedError('expired');

    const consumed = await this.tokens.update(
      { id: row.id, consumedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      { consumedAt: new Date() },
    );
    // Lost the race with a concurrent click. The other one wins; this one is
    // told the link is spent, which is exactly what happened.
    if (consumed.affected !== 1) throw new SingleUseTokenRejectedError('consumed');

    return {
      userId: row.userId,
      payload:
        row.payloadEncrypted === null
          ? null
          : this.cipher.decrypt(PAYLOAD_FIELD, row.payloadEncrypted),
    };
  }

  /**
   * The configured lifetime, in minutes.
   *
   * A key per purpose rather than one shared TTL, because the three links are
   * not equally dangerous and do not have the same useful life: a reset link is
   * a full account takeover if intercepted, a verification link only confirms
   * an address its holder already receives, and a restore link has to stay
   * usable for as long as the restore window itself — a link that expires on
   * day two of twenty-eight is a promise the deletion email does not keep. See
   * the catalogue entries in `@jeiger/contracts`.
   */
  async ttlMinutesFor(purpose: UserTokenPurpose): Promise<number> {
    if (purpose === 'password_reset') {
      return this.config.get('security.password_reset_ttl_minutes');
    }
    if (purpose === 'account_restore') {
      return (await this.config.get('privacy.deletion_restore_window_days')) * 24 * 60;
    }
    // `email_verification` and `email_change` share the key deliberately: both
    // prove somebody receives mail at an address, and a deployment that
    // shortens one has the same reason to shorten the other.
    return (await this.config.get('security.email_verification_ttl_hours')) * 60;
  }
}
