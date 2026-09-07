/**
 * Password reset (`AUTH-3`: "password reset ... revoke all sessions").
 *
 * ```
 * forgot ─▶ 202, always ─▶ [if the account exists] issue a link, send it
 * reset  ─▶ consume the link ─▶ new hash ─▶ revoke every session ─▶ alert
 * ```
 *
 * **Forgot answers identically for every address.** Same reasoning as the
 * verification resend next door: a public endpoint that distinguishes "sent" from
 * "no such account" is an account-existence oracle, and this one is worse
 * because the answer is worth more — knowing an address has a JEIGER account is
 * the first step of a targeted phishing mail that looks exactly like the real
 * reset.
 *
 * **The reset revokes every session, including the caller's own.** `AUTH-3`
 * asks for it and the reason is the threat model: a reset is what someone does
 * when they believe another party is in their account, and leaving that party's
 * session alive would defeat the point. There is no "except this one" here for
 * the same reason — a reset is usually performed from a browser that was never
 * logged in.
 *
 * **The new password is stored before the sessions are revoked, and the two are
 * separate writes.** They cannot be one transaction — revocation also writes
 * Redis markers, which do not roll back — so the order is chosen for which
 * partial outcome is survivable. Password-then-revoke can leave a changed
 * password with sessions still live, which the user fixes with one call to
 * `/auth/sessions/revoke-all`. Revoke-then-password would leave a user signed
 * out everywhere with a spent link and their *old* password still current,
 * which they cannot fix at all.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { PasswordHasher } from './crypto/password-hasher.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import { SingleUseTokenRejectedError } from './identity.types.js';
import { SessionService } from './session/session.service.js';
import { SingleUseTokenService } from './tokens/single-use-token.service.js';
import { UserStore } from './user-store.service.js';

@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);

  constructor(
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    private readonly tokens: SingleUseTokenService,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly notifications: IdentityNotifications,
  ) {}

  /** `/auth/password/forgot`. Returns nothing — there is nothing safe to report. */
  async requestReset(email: string, ipHash: string | null): Promise<void> {
    const user = await this.users.findByEmail(email);
    if (user === null) {
      this.logger.debug('reset requested for an address with no account; answered 202');
      return;
    }
    if (user.status !== 'active') {
      this.logger.debug(`reset requested for ${user.status} user ${user.id}; nothing sent`);
      return;
    }

    const issued = await this.tokens.issue(user.id, 'password_reset', ipHash);
    await this.notifications.sendPasswordReset(
      { user, email: this.users.emailOf(user) },
      issued.token,
      issued.ttlMinutes,
    );
  }

  /**
   * `/auth/password/reset`. Returns how many sessions were ended, which is what
   * the response tells the user ("you have been signed out on N devices").
   */
  async reset(token: string, newPassword: string): Promise<number> {
    // The policy is checked before the token is spent: a password that is too
    // short must not consume the link, or the user is left with a dead link and
    // the old password.
    await this.passwords.assertPolicy(newPassword);

    const userId = await this.tokens.consume('password_reset', token);
    const user = await this.users.findById(userId);
    if (user === null) throw new SingleUseTokenRejectedError('unknown');

    const passwordHash = await this.passwords.hash(newPassword);

    // `save` with the primary key set is an upsert, which is what this needs
    // rather than an update: an account created by P11's social login has no
    // credential row at all, and "reset my password" is how it acquires one.
    await this.credentials.save(this.credentials.create({ userId, passwordHash }));

    const revoked = await this.sessions.revokeAll(userId, 'password_reset');

    await this.notifications.sendSecurityAlert(
      { user, email: this.users.emailOf(user) },
      'Your password was changed and every signed-in device was signed out.',
      new Date(),
    );

    this.logger.log(`password reset for user ${userId}; ${String(revoked)} sessions revoked`);
    return revoked;
  }
}
