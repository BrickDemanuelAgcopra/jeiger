/**
 * Email verification (`AUTH-3`, feature map §1).
 *
 * Three small behaviours carry the whole design.
 *
 * **Resend never says whether the address exists.** `/auth/verify-email/resend`
 * answers 202 either way, and so does this service: an address with no account,
 * or with an account that is already verified, produces the same acknowledgement
 * and no email. A 404 or a different message would turn a public, unauthenticated
 * endpoint into an account-existence oracle, which on a platform with a dating
 * product is a disclosure in its own right.
 *
 * **Verifying twice is not an error.** A user forwards the mail, a mail client
 * prefetches the link, a proxy retries — the second click must land somewhere
 * sensible. The *token* is single-use and the second attempt is refused as
 * spent, so the endpoint answers 410; but a user whose address is already
 * verified asking for another link is simply told nothing more is needed.
 *
 * **The welcome is sent here, not at registration.** `account.registration` is
 * enabled with copy since P09 and nothing sent it. Firing it on successful
 * verification means the welcome lands in an inbox that has just been proven to
 * work, and a new user does not receive two emails in the same second.
 * Recorded as PRD §12 question 18.
 */

import { Injectable, Logger } from '@nestjs/common';

import { IdentityNotifications } from './identity-notifications.service.js';
import { User } from './entities/user.entity.js';
import { SingleUseTokenRejectedError } from './identity.types.js';
import { SingleUseTokenService } from './tokens/single-use-token.service.js';
import { UserStore } from './user-store.service.js';

@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    private readonly tokens: SingleUseTokenService,
    private readonly users: UserStore,
    private readonly notifications: IdentityNotifications,
  ) {}

  /** Issue a link and send it. Called by registration and by resend. */
  async send(user: User, ipHash: string | null = null): Promise<void> {
    const issued = await this.tokens.issue(user.id, 'email_verification', ipHash);
    await this.notifications.sendEmailVerification(user, issued.token, issued.ttlMinutes);
  }

  /**
   * The resend endpoint's whole body.
   *
   * Returns nothing, on purpose: there is no outcome the caller is allowed to
   * distinguish. The log line is where an operator sees what happened.
   */
  async resend(email: string, ipHash: string | null): Promise<void> {
    const user = await this.users.findByEmail(email);
    if (user === null) {
      this.logger.debug('verification resend for an address with no account; answered 202');
      return;
    }
    await this.resendTo(user, ipHash);
  }

  /**
   * Resend to an account already in hand — the public route above after its
   * lookup, and `POST /me/account/email/verification` for the signed-in
   * account itself. Sends nothing to an account with no address, one already
   * verified, or one that is not active.
   */
  async resendTo(user: User, ipHash: string | null): Promise<void> {
    if (user.emailEncrypted === null) {
      this.logger.debug(`verification resend for user ${user.id} with no address; nothing sent`);
      return;
    }
    if (user.emailVerifiedAt !== null) {
      this.logger.debug(`verification resend for already-verified user ${user.id}; nothing sent`);
      return;
    }
    if (user.status !== 'active') {
      this.logger.debug(`verification resend for ${user.status} user ${user.id}; nothing sent`);
      return;
    }
    await this.send(user, ipHash);
  }

  /**
   * Consume a link.
   *
   * Throws `SingleUseTokenRejectedError` for an unknown, expired or spent
   * token — the controller maps all three to one 410, so the reason never
   * reaches the caller.
   */
  async verify(token: string): Promise<User> {
    const userId = await this.tokens.consume('email_verification', token);

    const user = await this.users.findById(userId);
    // The token names a user that no longer exists — a deletion between issue
    // and click. Treated as a spent link rather than a 500: nothing is wrong
    // with the system, the link simply has nothing left to verify.
    if (user === null) throw new SingleUseTokenRejectedError('unknown');

    if (user.emailVerifiedAt === null) {
      await this.users.markEmailVerified(user.id);
      user.emailVerifiedAt = new Date();
      await this.notifications.sendWelcome(user);
      this.logger.log(`verified the email address of user ${user.id}`);
    }

    return user;
  }
}
