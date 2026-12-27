/**
 * Email verification (`AUTH-3`, feature map §1).
 *
 * **A code, typed where the account was made (TASK-306, PRD §12 q1509).** The
 * mail used to carry a link, and a link is opened wherever the mail is read: a
 * person who registered on a laptop and opened it on a phone left the laptop on
 * a page that never moved on. A code comes back to the page that is waiting.
 * `EmailChallengeService` is the code, its limits and its email; what is here is
 * which account it proves.
 *
 * **Two purposes.** The signed-in account's code and the one the public route
 * sends are separate challenges, so somebody who merely knows an address can
 * neither replace nor use up the code its owner is typing.
 *
 * **The public routes never say whether the address exists.** Resend answers 202
 * for every address, and a refused code is one message whether it was wrong, out
 * of date, or for an address with no account. Anything else is an
 * account-existence oracle, which on a platform with a dating product is a
 * disclosure in its own right. Signed in, the caller *is* the account, so it is
 * told exactly what went wrong and how long to wait.
 *
 * **Only the public resend counts against the caller's IP.** That allowance is
 * shared with phone and guest codes, and an office or a mobile network is one
 * address: counting sign-ups in it left the twenty-first in an hour waiting for
 * a code that was never sent. The signed-in codes go to the account's own
 * address, under the per-address limits and `/auth`'s own throttle.
 *
 * **Links already mailed still work** (`verify`), until they expire
 * (`security.email_verification_ttl_hours`). Nothing issues a new one.
 *
 * **The welcome is sent here, not at registration**, so it lands in an inbox that
 * has just been proven to work, and a new user does not receive two emails in the
 * same second. Recorded as PRD §12 question 18.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EmailVerificationStatus } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import { User } from './entities/user.entity.js';
import { OtpRejectedError, SingleUseTokenRejectedError } from './identity.types.js';
import {
  EmailChallengeService,
  type EmailChallengeStart,
  type EmailChallengeVerify,
} from './otp/email-challenge.service.js';
import { SingleUseTokenService } from './tokens/single-use-token.service.js';
import { UserStore } from './user-store.service.js';

type Purpose = 'verify_email' | 'verify_email:signed_out';

@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    private readonly tokens: SingleUseTokenService,
    private readonly users: UserStore,
    private readonly notifications: IdentityNotifications,
    private readonly challenges: EmailChallengeService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The first code, sent by registration.
   *
   * Never throws: an account whose code could not be sent is still an account,
   * and the page it lands on offers another.
   */
  async send(user: User): Promise<void> {
    await this.quietly(user, 'verify_email', undefined);
  }

  /**
   * The public resend's whole body.
   *
   * Returns nothing, on purpose: there is no outcome the caller is allowed to
   * distinguish. The log line is where an operator sees what happened.
   */
  async resend(email: string, ip: string | undefined): Promise<void> {
    const user = await this.users.findByEmail(email);
    if (user === null) {
      this.logger.debug('verification resend for an address with no account; answered 202');
      return;
    }
    if (!this.awaiting(user)) return;
    await this.quietly(user, 'verify_email:signed_out', ip);
  }

  /**
   * A new code for the signed-in account. Sends nothing to an account with no
   * address, one already verified, or one that is not active; refuses with the
   * wait when a code was sent too recently.
   */
  async resendTo(user: User): Promise<void> {
    if (!this.awaiting(user)) return;
    const started = await this.start(user, 'verify_email', undefined);
    if (started.kind === 'throttled') {
      throw new OtpRejectedError(
        'cooldown',
        'Another code was sent moments ago.',
        started.retryAfterSeconds,
      );
    }
  }

  /** What the confirm page draws from, and polls while it waits. */
  async status(user: User): Promise<EmailVerificationStatus> {
    const [codeLength, resendCooldownSeconds] = await Promise.all([
      this.config.get('auth.otp_length'),
      this.config.get('auth.otp_resend_cooldown_seconds'),
    ]);
    return {
      email: this.users.emailOf(user),
      verified: user.emailVerifiedAt !== null,
      codeLength,
      resendCooldownSeconds,
    };
  }

  /** The signed-in account's code. Already verified is success, not an error. */
  async confirm(user: User, code: string): Promise<User> {
    if (user.emailVerifiedAt !== null) return user;
    const email = this.users.emailOf(user);
    if (email === null) throw new OtpRejectedError('expired', 'That code has expired.');

    const outcome = await this.challenges.verify({ email, purpose: 'verify_email', code });
    if (outcome !== 'ok') throw refusalOf(outcome);
    return this.markVerified(user);
  }

  /** The public route's: one refusal for every reason (see the header). */
  async confirmSignedOut(email: string, code: string): Promise<void> {
    const outcome = await this.challenges.verify({
      email,
      purpose: 'verify_email:signed_out',
      code,
    });
    const user = outcome === 'ok' ? await this.users.findByEmail(email) : null;
    if (user === null || user.status !== 'active') {
      throw new OtpRejectedError('invalid', 'That code is not correct or has expired.');
    }
    await this.markVerified(user);
  }

  /**
   * Consume a link mailed before codes replaced them.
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
    return this.markVerified(user);
  }

  private async markVerified(user: User): Promise<User> {
    if (user.emailVerifiedAt === null) {
      await this.users.markEmailVerified(user.id);
      user.emailVerifiedAt = new Date();
      await this.notifications.sendWelcome(user);
      this.logger.log(`verified the email address of user ${user.id}`);
    }
    return user;
  }

  /** Whether there is anything to send: an active account's unproven address. */
  private awaiting(user: User): boolean {
    if (user.emailEncrypted === null || user.emailVerifiedAt !== null || user.status !== 'active') {
      this.logger.debug(`verification code not needed for user ${user.id}; nothing sent`);
      return false;
    }
    return true;
  }

  private async quietly(user: User, purpose: Purpose, ip: string | undefined): Promise<void> {
    try {
      const started = await this.start(user, purpose, ip);
      if (started.kind === 'throttled') {
        this.logger.warn(`verification code for user ${user.id} was throttled; nothing sent`);
      }
    } catch (error) {
      this.logger.error(
        `could not send a verification code to user ${user.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async start(
    user: User,
    purpose: Purpose,
    ip: string | undefined,
  ): Promise<EmailChallengeStart> {
    const email = this.users.emailOf(user);
    if (email === null) throw new Error('the account has no email address');
    return this.challenges.start({
      email,
      purpose,
      ip,
      userId: user.id,
      ...(user.displayName === null ? {} : { displayName: user.displayName }),
      ...(user.locale === null ? {} : { locale: user.locale }),
      ...(user.country === null ? {} : { country: user.country }),
    });
  }
}

function refusalOf(outcome: Exclude<EmailChallengeVerify, 'ok'>): OtpRejectedError {
  switch (outcome) {
    case 'wrong':
      return new OtpRejectedError('invalid', 'That code is not correct.');
    case 'expired':
      return new OtpRejectedError('expired', 'That code has expired.');
    case 'too_many_attempts':
      return new OtpRejectedError('attempts_exhausted', 'Too many incorrect codes.');
  }
}
