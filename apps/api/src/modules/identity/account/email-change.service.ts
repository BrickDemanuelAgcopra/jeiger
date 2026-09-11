/**
 * Moving an account to a different email address — `AUTH-3` (P30 · TASK-030).
 *
 * Feature map §1's "Email verification | Verify" row applies to an account that
 * already has an address as much as to one being created. P10 attached a
 * *first* address at registration; P12 attached one to an account created by
 * phone. Neither is this: changing an address that already works.
 *
 * ## The address is a recovery credential, and everything here follows from it
 *
 * Whoever receives mail at the account's address can reset its password. So
 * moving it is the single change that most resembles handing the account over,
 * and it is guarded like one:
 *
 * - **The password is re-entered** — `assertOwnerPresent`, the rule
 *   `DeletionService` already applies to the other irreversible thing an
 *   account can do. A social-only account has no password and is not blocked by
 *   one, because demanding a credential that does not exist would lock somebody
 *   out of their own settings screen.
 * - **Nothing changes until the new address is proved reachable.** The request
 *   writes no column. A typo'd address adopted straight away would lock
 *   somebody out permanently, with no way back in, because the way back in
 *   *is* the address.
 * - **The new address is decided when the link is issued**, sealed onto the
 *   token row, and read back from there. A confirm call that carried its own
 *   address would mean a link issued for one address could move the account to
 *   another — which is the whole attack this flow exists to prevent.
 * - **The old address is told.** `account.security_alert`, sent to where the
 *   account's mail goes *today*, which is the one place an attacker who has the
 *   session but not the inbox cannot reach. That mail is the thing that makes
 *   the takeover visible.
 * - **Confirming signs every other device out.** The credential moved; the
 *   sessions that were created under the old one should not outlive it.
 *
 * ## Asking never says whether the address is taken
 *
 * A taken address gets the same answer as a free one and simply no mail. The
 * alternative turns a settings screen into an account-existence oracle for any
 * address somebody cares to type — `RegistrationAvailability` takes the same
 * posture on the same reasoning, and this route is cheaper to script against
 * because it needs only one session rather than one per guess.
 *
 * Pending changes are checked as well as live accounts (`payloadIsClaimed`), so
 * two people cannot both be halfway through moving to the same address and find
 * out at confirm time — where one of them would get a constraint violation
 * instead of an explanation.
 *
 * ## What is *not* here
 *
 * No removal of an address. `users_identifier_check` requires an account to
 * hold an address, a number, or both, and the route that would have to reason
 * about "is there still an identifier left?" is `AUTH-4`'s last-credential rule
 * in `me-mfa`. Nothing in the documents asks for address removal.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { EmailChangeConfirmed, EmailChangeResponse } from '@jeiger/contracts';

import { BlindIndex } from '../crypto/blind-index.js';
import { PasswordHasher } from '../crypto/password-hasher.js';
import { RequestFingerprint } from '../crypto/request-fingerprint.js';
import { UserCredential } from '../entities/user-credential.entity.js';
import { User } from '../entities/user.entity.js';
import { IdentityNotifications } from '../identity-notifications.service.js';
import { InvalidCredentialsError, type RequestContext } from '../identity.types.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { SessionService } from '../session/session.service.js';
import { SingleUseTokenService } from '../tokens/single-use-token.service.js';
import { UserStore } from '../user-store.service.js';

@Injectable()
export class EmailChangeService {
  private readonly logger = new Logger(EmailChangeService.name);

  constructor(
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    private readonly blindIndex: BlindIndex,
    private readonly tokens: SingleUseTokenService,
    private readonly notifications: IdentityNotifications,
    private readonly sessions: SessionService,
    private readonly activity: ActivityTrailService,
    private readonly fingerprint: RequestFingerprint,
  ) {}

  /**
   * Ask to move to a new address.
   *
   * Answers `expiresAt` whatever happens — see the header on why a taken
   * address is indistinguishable from a free one.
   */
  async request(
    user: User,
    newEmail: string,
    password: string | undefined,
    context: RequestContext,
  ): Promise<EmailChangeResponse> {
    await this.assertOwnerPresent(user, password);

    const index = this.blindIndex.forEmail(newEmail);
    const current = this.users.emailOf(user);

    // Asking to move to the address you already have. Not an error — somebody
    // correcting a capitalisation means exactly this — but there is nothing to
    // do and no mail worth sending.
    const unchanged = current !== null && this.blindIndex.forEmail(current) === index;
    const taken = unchanged || (await this.isClaimed(index));

    const ipHash = this.fingerprint.hashIp(context.ip);
    const issued = await this.tokens.issue(user.id, 'email_change', ipHash, {
      value: newEmail,
      index,
    });

    await this.activity.record({
      userId: user.id,
      action: 'email_change_requested',
      outcome: taken ? 'failure' : 'success',
      context,
      // Never either address: this trail is exportable under `AUTH-6` and
      // would outlive the erasure of the column the old one came from.
      detail: taken ? 'address_unavailable' : null,
    });

    if (taken) {
      // The row was still written, so the attempt is on the record and the
      // rate limiter sees it — but no mail goes anywhere. A silent no-op with
      // no token row would make the two outcomes distinguishable by timing.
      this.logger.log(`user ${user.id} asked to move to an unavailable address`);
      return { expiresAt: issued.expiresAt.toISOString() };
    }

    await this.notifications.sendEmailChange(user, newEmail, issued.token, issued.ttlMinutes);
    await this.notifications.sendSecurityAlert(
      user,
      'Someone asked to change the email address on your account. ' +
        'If that was not you, change your password now.',
      new Date(),
    );

    this.logger.log(`user ${user.id} asked to change their email address`);
    return { expiresAt: issued.expiresAt.toISOString() };
  }

  /**
   * Redeem the link.
   *
   * Throws `SingleUseTokenRejectedError` for unknown, expired and spent — the
   * controller answers all three identically, because telling them apart is a
   * probe for live tokens.
   */
  async confirm(token: string, context: RequestContext): Promise<EmailChangeConfirmed> {
    const consumed = await this.tokens.consumeWithPayload('email_change', token);
    const newEmail = consumed.payload;

    // A row of this purpose always carries one — the CHECK constraint and
    // `request` above both see to it — so this is a corrupt row rather than an
    // ordinary refusal, and it must not fall through to "success".
    if (newEmail === null) {
      throw new Error(`email_change token for user ${consumed.userId} carried no address`);
    }

    // Checked again: somebody else may have registered it in the meantime, and
    // the unique index on `email_index` is the real arbiter either way.
    if (await this.isClaimed(this.blindIndex.forEmail(newEmail))) {
      await this.activity.record({
        userId: consumed.userId,
        action: 'email_changed',
        outcome: 'failure',
        context,
        detail: 'address_unavailable',
      });
      throw new EmailChangeUnavailableError();
    }

    await this.users.setVerifiedEmail(consumed.userId, newEmail);

    // Every session, this one included: the credential that can reset the
    // password has moved, so nothing created under the old one survives.
    const sessionsRevoked = await this.sessions.revokeAll(consumed.userId, 'email_changed');

    const changedAt = new Date();
    await this.activity.record({
      userId: consumed.userId,
      action: 'email_changed',
      outcome: 'success',
      context,
    });

    this.logger.log(
      `user ${consumed.userId} changed their email address; ${sessionsRevoked} sessions revoked`,
    );
    return { email: newEmail, changedAt: changedAt.toISOString(), sessionsRevoked };
  }

  /** Whether a live account or an outstanding change already holds the address. */
  private async isClaimed(index: string): Promise<boolean> {
    const [existing, pending] = await Promise.all([
      this.users.findByEmailIndex(index),
      this.tokens.payloadIsClaimed('email_change', index),
    ]);
    return existing !== null || pending;
  }

  /** Whether the caller is who the password says. Skipped when there is none. */
  private async assertOwnerPresent(user: User, password: string | undefined): Promise<void> {
    const credential = await this.credentials.findOne({ where: { userId: user.id } });
    if (credential === null) return;

    if (
      password === undefined ||
      !(await this.passwords.verify(credential.passwordHash, password))
    ) {
      throw new InvalidCredentialsError();
    }
  }
}

/**
 * The address was taken between asking and confirming.
 *
 * Distinct from the token rejections because it is the one failure the holder
 * of the link can do something about — and because by this point they have
 * already proved they receive mail there, so "that address is in use" tells
 * them nothing they could not learn by trying to register it.
 */
export class EmailChangeUnavailableError extends Error {
  constructor() {
    super('That email address is no longer available.');
    this.name = 'EmailChangeUnavailableError';
  }
}
