/**
 * Login, refresh and logout (`AUTH-3`).
 *
 * **Every failed login costs the same.** An unknown address still runs an
 * Argon2id verification against a dummy hash
 * (`PasswordHasher.verifyAgainstDummy`) and still answers
 * `InvalidCredentialsError` with the same message as a wrong password. Without
 * both halves — identical response *and* comparable time — `/auth/login` tells
 * anyone who asks which addresses have accounts.
 *
 * The account-state checks are the exception, and deliberately: a suspended
 * user is told they are suspended, because they already know their password is
 * right and hiding it produces a support ticket rather than security. Those
 * checks therefore run only *after* the password has been verified.
 *
 * **A successful login upgrades an outdated hash.** Argon2's PHC string carries
 * the parameters it was produced with, so raising the cost later is a
 * `needsRehash` on the next login rather than a migration nobody can run —
 * the plaintext only exists at this moment.
 *
 * **Refresh is the session layer's job.** Everything about rotation and reuse
 * detection lives in `session/session.service.ts`; this file only re-reads the
 * user (so a suspension takes effect on the next refresh at the latest) and
 * mints the new access token.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { AuthSessionResponse } from '@jeiger/contracts';
import { Repository } from 'typeorm';

import { ConfigStore } from '../config/config-store.service.js';
import { AuthResponseFactory } from './auth-response.factory.js';
import { PasswordHasher } from './crypto/password-hasher.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { User } from './entities/user.entity.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import {
  AccountNotUsableError,
  InvalidCredentialsError,
  RefreshRejectedError,
  type RequestContext,
} from './identity.types.js';
import { SessionService } from './session/session.service.js';
import { UserStore } from './user-store.service.js';

@Injectable()
export class AuthenticationService {
  private readonly logger = new Logger(AuthenticationService.name);

  constructor(
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly responses: AuthResponseFactory,
    private readonly config: ConfigStore,
    private readonly notifications: IdentityNotifications,
  ) {}

  async login(
    email: string,
    password: string,
    context: RequestContext,
  ): Promise<AuthSessionResponse> {
    const user = await this.users.findByEmail(email);
    if (user === null) {
      await this.passwords.verifyAgainstDummy(password);
      throw new InvalidCredentialsError();
    }

    const credential = await this.credentials.findOne({ where: { userId: user.id } });
    if (credential === null) {
      // An account with no password — P11's social-only case. Still burns the
      // hash: "this address exists but has no password" is as useful to an
      // attacker as "this address does not exist".
      await this.passwords.verifyAgainstDummy(password);
      throw new InvalidCredentialsError();
    }

    if (!(await this.passwords.verify(credential.passwordHash, password))) {
      throw new InvalidCredentialsError();
    }

    await this.assertCanSignIn(user);
    await this.upgradeHashIfStale(credential, password);

    const session = await this.sessions.open(user.id, context);

    if (session.newDevice) {
      await this.notifications.sendSecurityAlert(
        { user, email: this.users.emailOf(user) },
        'Your account was signed in to from a device you have not used before.',
        new Date(),
      );
    }

    this.logger.log(`user ${user.id} signed in${session.newDevice ? ' from a new device' : ''}`);
    return this.responses.build(user, session);
  }

  /**
   * Exchange a refresh token.
   *
   * The user is re-read rather than trusted from the token: this is the point
   * at which a suspension, a ban or a deletion made since the session opened
   * takes effect, and it is why the access token carries an id rather than a
   * copy of the account's state.
   */
  async refresh(refreshToken: string, context: RequestContext): Promise<AuthSessionResponse> {
    const rotated = await this.sessions.rotate(refreshToken, context);

    const user = await this.users.findById(rotated.userId);
    if (user === null) {
      // The account was erased between rotations. The family is already dead as
      // far as anything useful goes; revoking it makes that explicit.
      await this.sessions.revokeAll(rotated.userId, 'account_status');
      throw new RefreshRejectedError('unknown', true);
    }

    await this.assertCanSignIn(user);
    return this.responses.build(user, rotated);
  }

  /** Revoke the family the presented token belongs to. Idempotent. */
  async logout(refreshToken: string): Promise<number> {
    return this.sessions.revokeByRefreshToken(refreshToken, 'logout');
  }

  /**
   * Whether an authenticated account may proceed.
   *
   * Runs after the password is verified, never before — see the file header.
   * The verified-email gate is a config row (`auth.require_verified_email_for_login`,
   * default off, ADR-017): neither the PRD nor feature map §1 states a rule, and
   * off is the reversible default because turning it on strands accounts whose
   * verification mail bounced until P12 ships support-assisted recovery.
   */
  private async assertCanSignIn(user: User): Promise<void> {
    if (user.status !== 'active') {
      throw new AccountNotUsableError(
        'status',
        user.status === 'deleted'
          ? 'This account has been deleted.'
          : `This account is ${user.status}.`,
      );
    }

    if (user.emailVerifiedAt === null) {
      const required = await this.config.get(
        'auth.require_verified_email_for_login',
        user.country === null ? {} : { region: user.country },
      );
      if (required) {
        throw new AccountNotUsableError(
          'email_unverified',
          'Verify your email address before signing in.',
        );
      }
    }
  }

  /** Re-hash in place when the stored parameters are no longer the policy. */
  private async upgradeHashIfStale(credential: UserCredential, password: string): Promise<void> {
    if (!this.passwords.needsRehash(credential.passwordHash)) return;

    try {
      await this.credentials.update(
        { userId: credential.userId },
        { passwordHash: await this.passwords.hash(password) },
      );
      this.logger.log(`upgraded the password hash of user ${credential.userId}`);
    } catch (error) {
      // A failed upgrade must not fail a valid login: the old hash still
      // verifies, and the next sign-in tries again.
      this.logger.error(
        `could not upgrade the password hash of user ${credential.userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
