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
import { UserToken, type UserTokenPurpose } from '../entities/user-token.entity.js';
import { SingleUseTokenRejectedError } from '../identity.types.js';
import { hashOpaqueToken, mintOpaqueToken } from './opaque-token.js';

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
  ) {}

  /** Issue a link for one purpose, invalidating any outstanding one. */
  async issue(
    userId: string,
    purpose: UserTokenPurpose,
    ipHash: string | null,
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
      }),
    );

    return { token: minted.token, expiresAt, ttlMinutes };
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

    return row.userId;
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
    return (await this.config.get('security.email_verification_ttl_hours')) * 60;
  }
}
