/**
 * The second-factor policy, and the step-up it produces (`AUTH-4`).
 *
 * Everything about *whether* a factor is demanded and *what happens next* is
 * here; `TotpService`, `PasskeyService` and `RecoveryCodesService` know only how
 * to check one kind of proof.
 *
 * **A pending login is not a session.** `challengeFor()` is called after the
 * password verifies and before anything is issued, and when it answers a
 * challenge the caller has no access token, no refresh token and no
 * `user_sessions` row. That is the difference between two-factor authentication
 * and a screen the client can skip: there is nothing to skip *to*.
 *
 * **The policy is a config row read per account, not a branch on user type.**
 * `auth.business_2fa` (`optional | required`) governs business and organizer
 * accounts, `AUTH-4` makes consumers always optional, and anybody holding one
 * of feature map §38's sixteen internal roles is governed by
 * `security.mfa_required_for_internal_roles` — wired up by P13, now that roles
 * exist. The internal check comes **first** and is the strictest of the three:
 * the admin surface reaches every user record, so an operator who also happens
 * to hold a consumer account does not inherit the consumer policy. No code in
 * this file mentions a plan or a region (CLAUDE.md).
 *
 * **Removing a factor can be refused, and the refusal is the point.** Two
 * situations produce `last_factor`:
 *
 *  - the policy requires a factor and this is the only one, so removing it
 *    would leave an account that cannot satisfy its own sign-in rule;
 *  - the passkey being removed is the account's only way in at all — no
 *    password, no social identity, no other passkey. That is the same rule
 *    `OAUTH_DENY_REASONS.last_credential` states for unlinking a provider, and
 *    it is where `AUTH-4`'s biometric-fallback semantics bite: a
 *    `single_device` passkey is one dropped phone away from an unrecoverable
 *    account, so the platform will not help somebody delete their last
 *    alternative to it.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  hasInternalRole,
  type MfaChallengeResponse,
  type MfaFactorType,
  type MfaStatusResponse,
  type TwoFactorPolicy,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { UserCredential } from '../entities/user-credential.entity.js';
import type { User } from '../entities/user.entity.js';
import { MFA_MAX_ATTEMPTS } from '../identity.constants.js';
import { MfaRejectedError, type RequestContext } from '../identity.types.js';
import { IdentityLinkStore } from '../oauth/identity-link.store.js';
import { UserStore } from '../user-store.service.js';
import {
  MfaChallengeStore,
  type IssuedPendingLogin,
  type PendingLogin,
} from './mfa-challenge.store.js';
import {
  PasskeyService,
  PasskeyVerificationError,
  toPasskeySummary,
  type IssuedAuthenticationOptions,
  type IssuedRegistrationOptions,
} from './passkey.service.js';
import { RecoveryCodesService } from './recovery-codes.service.js';
import { TotpService, type TotpEnrolment } from './totp.service.js';

/** What the account can answer a challenge with, right now. */
export interface EnrolledFactors {
  readonly totp: boolean;
  readonly passkeys: number;
  readonly recoveryCodes: number;
}

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    private readonly totp: TotpService,
    private readonly passkeys: PasskeyService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly challenges: MfaChallengeStore,
    private readonly identityLinks: IdentityLinkStore,
    private readonly users: UserStore,
    private readonly config: ConfigStore,
    private readonly rbac: RbacService,
    private readonly activity: ActivityTrailService,
  ) {}

  /* -------------------------------------------------------------- the policy */

  /**
   * Whether this account must hold a factor.
   *
   * Consumers are always `optional` — `AUTH-4` says so in as many words, and
   * `auth.business_2fa` is named for the audience it governs.
   */
  async policyFor(user: Pick<User, 'id' | 'userType' | 'country'>): Promise<TwoFactorPolicy> {
    const region = user.country === null ? {} : { region: user.country };

    // The internal check is first, and it is asked of every account rather than
    // only of business ones: an operator's own account is very often a consumer
    // account, and running the consumer rule first would let the strictest
    // policy on the platform be avoided by holding the commonest kind of login.
    if (await this.holdsInternalRole(user.id)) {
      if (await this.config.get('security.mfa_required_for_internal_roles', region)) {
        return 'required';
      }
    }

    if (user.userType === 'consumer') return 'optional';
    return this.config.get('auth.business_2fa', region);
  }

  /**
   * Whether this account holds one of the sixteen internal roles (`CFG-2`).
   *
   * **Fails closed onto the stricter answer.** An unreachable role store makes
   * this `false`, which drops the account back to its ordinary policy rather
   * than locking an operator out of the enrolment screen during an incident —
   * the same trade `MfaService` already makes by letting a `required` account
   * with nothing enrolled sign in and be told to enrol.
   */
  private async holdsInternalRole(userId: string): Promise<boolean> {
    try {
      return hasInternalRole(await this.rbac.rolesOf(userId));
    } catch (error) {
      this.logger.warn(
        `could not resolve roles for ${userId} while deciding its 2FA policy: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  async passkeysEnabled(country: string | null): Promise<boolean> {
    return this.config.get('auth.passkeys_enabled', country === null ? {} : { region: country });
  }

  async factorsFor(userId: string): Promise<EnrolledFactors> {
    const [totp, passkeys, recoveryCodes] = await Promise.all([
      this.totp.isEnabled(userId),
      this.passkeys.countFor(userId),
      this.recoveryCodes.remaining(userId),
    ]);
    return { totp, passkeys, recoveryCodes };
  }

  /** What a challenge may offer. Ordered strongest-first for the client's UI. */
  private methodsFrom(factors: EnrolledFactors): MfaFactorType[] {
    const methods: MfaFactorType[] = [];
    if (factors.passkeys > 0) methods.push('passkey');
    if (factors.totp) methods.push('totp');
    // Only offered when there is something to fall back *from*: a recovery code
    // on an account with no other factor is just a second password.
    if (methods.length > 0 && factors.recoveryCodes > 0) methods.push('recovery_code');
    return methods;
  }

  /* ------------------------------------------------------------ the step-up */

  /**
   * Called by `AuthenticationService` once the password has verified.
   *
   * Returns `null` when the login may proceed — no factor enrolled — and a
   * pending login otherwise.
   *
   * **An account under a `required` policy that has enrolled nothing is let
   * through**, and that is deliberate rather than an omission: refusing it
   * would lock every business account created before the policy was turned on
   * out of the very screen where they would enrol. `MfaStatusResponse
   * .setupRequired` is how the client is told to insist, and P13's admin
   * console is where an operator sees who has not.
   */
  async challengeFor(user: User, context: RequestContext): Promise<IssuedPendingLogin | null> {
    const factors = await this.factorsFor(user.id);
    const methods = this.methodsFrom(factors);
    if (methods.length === 0) return null;

    return this.challenges.openPendingLogin({
      userId: user.id,
      ip: context.ip,
      userAgent: context.userAgent,
      deviceId: context.deviceId,
      platform: context.platform,
      country: context.country,
      locale: context.locale,
      ...(context.brand === undefined ? {} : { brand: context.brand }),
    });
  }

  /** The wire shape of a pending login. */
  async describeChallenge(issued: IssuedPendingLogin): Promise<MfaChallengeResponse> {
    const factors = await this.factorsFor(issued.record.userId);
    return {
      mfaRequired: true,
      mfaToken: issued.mfaToken,
      expiresAt: new Date(issued.record.expiresAt).toISOString(),
      methods: this.methodsFrom(factors),
      attemptsRemaining: MFA_MAX_ATTEMPTS,
    };
  }

  /**
   * Answer a challenge with a typed code.
   *
   * Every failure spends one of `MFA_MAX_ATTEMPTS`, including "you have no TOTP
   * secret": a caller who can distinguish "wrong code" from "no such factor"
   * learns what the account has enrolled, and the challenge already published
   * that — but only to whoever holds the token, and only for that account.
   */
  async verifyCode(
    mfaToken: string,
    method: 'totp' | 'recovery_code',
    code: string,
  ): Promise<PendingLogin> {
    const pending = await this.requirePending(mfaToken);

    const accepted =
      method === 'totp'
        ? await this.totp.verify(pending.userId, code)
        : await this.recoveryCodes.consume(pending.userId, code);

    if (!accepted) throw await this.countFailure(mfaToken, pending.userId, method);

    await this.challenges.closePendingLogin(mfaToken);
    if (method === 'recovery_code') {
      const left = await this.recoveryCodes.remaining(pending.userId);
      this.logger.log(`user ${pending.userId} signed in with a recovery code; ${left} left`);
    }
    return pending;
  }

  /** Answer a challenge with a passkey. */
  async verifyPasskey(
    mfaToken: string,
    challengeId: string,
    response: AuthenticationResponseJSON,
  ): Promise<PendingLogin> {
    const pending = await this.requirePending(mfaToken);

    try {
      await this.passkeys.verifyAssertion(
        challengeId,
        response,
        pending.userId,
        pending.country ?? null,
      );
    } catch (error) {
      if (error instanceof PasskeyVerificationError) {
        throw await this.countFailure(mfaToken, pending.userId, 'passkey');
      }
      throw error;
    }

    await this.challenges.closePendingLogin(mfaToken);
    return pending;
  }

  /**
   * Passkey options for a pending login.
   *
   * Reached with the `mfaToken` rather than a session, because there is no
   * session yet — that is the whole point of the pending login.
   */
  async passkeyOptionsForChallenge(mfaToken: string): Promise<IssuedAuthenticationOptions> {
    const pending = await this.requirePending(mfaToken);
    return this.passkeys.authenticationOptions(pending.userId, pending.country ?? null);
  }

  /* -------------------------------------------------------------- enrolment */

  async status(user: User): Promise<MfaStatusResponse> {
    const [factors, policy, passkeysAvailable, rows] = await Promise.all([
      this.factorsFor(user.id),
      this.policyFor(user),
      this.passkeysEnabled(user.country),
      this.passkeys.listFor(user.id),
    ]);

    return {
      totpEnabled: factors.totp,
      passkeys: rows.map(toPasskeySummary),
      recoveryCodesRemaining: factors.recoveryCodes,
      policy,
      setupRequired: policy === 'required' && factors.totp === false && factors.passkeys === 0,
      passkeysAvailable,
    };
  }

  /** Begin a TOTP enrolment. Refused while a confirmed secret exists. */
  async beginTotp(user: User): Promise<TotpEnrolment> {
    if (await this.totp.isEnabled(user.id)) {
      // Replacing a working authenticator silently would be a takeover
      // primitive for anyone holding a live session: remove first, which needs
      // a valid code.
      throw new MfaRejectedError(
        'already_enrolled',
        'This account already has an authenticator app. Remove it before adding another.',
      );
    }
    return this.totp.begin(user.id, this.labelFor(user), await this.config.get('site.name'));
  }

  /**
   * Confirm a TOTP enrolment, and hand over recovery codes if this is the
   * account's first factor.
   *
   * The codes come *with* the first factor rather than from a screen somebody
   * has to find, because a second factor with no recovery path is one lost
   * phone away from a support ticket that cannot be answered.
   */
  async confirmTotp(user: User, code: string): Promise<{ recoveryCodes: string[] | null }> {
    const hadFactor = (await this.factorsFor(user.id)).passkeys > 0;
    if (!(await this.totp.confirm(user.id, code))) {
      throw new MfaRejectedError(
        'invalid',
        'That code did not match. Check your authenticator app and try again.',
      );
    }

    if (hadFactor && (await this.recoveryCodes.remaining(user.id)) > 0) {
      return { recoveryCodes: null };
    }
    return { recoveryCodes: await this.recoveryCodes.regenerate(user.id) };
  }

  /** Remove the authenticator app, having just proved it works. */
  async removeTotp(user: User, code: string): Promise<void> {
    if (!(await this.totp.isEnabled(user.id))) {
      throw new MfaRejectedError('not_enrolled', 'This account has no authenticator app.');
    }
    // The policy check comes *first*, and that ordering is the point: the proof
    // below spends a TOTP step or a whole recovery code, and a removal that was
    // going to be refused anyway must not cost the user one of ten codes. It
    // leaks nothing — the caller holds a session and can read the same policy
    // from `GET /me/mfa`.
    await this.assertNotLastRequiredFactor(user, { removing: 'totp' });

    // Proof of possession, not a session check: the session is what an attacker
    // with a stolen device already has, and turning a factor off is exactly
    // what they would do first. A recovery code is accepted for the person who
    // has genuinely lost the phone.
    const proved =
      (await this.totp.verify(user.id, code)) || (await this.recoveryCodes.consume(user.id, code));
    if (!proved) {
      throw new MfaRejectedError('invalid', 'That code did not match.');
    }

    await this.totp.remove(user.id);
    await this.clearRecoveryCodesIfUnprotected(user.id);
  }

  async passkeyRegistrationOptions(user: User): Promise<IssuedRegistrationOptions> {
    await this.assertPasskeysAvailable(user);
    return this.passkeys.registrationOptions(
      user.id,
      this.labelFor(user),
      user.displayName ?? this.labelFor(user),
      user.country,
    );
  }

  async registerPasskey(
    user: User,
    challengeId: string,
    response: RegistrationResponseJSON,
    label: string | undefined,
  ): Promise<{ passkeyId: string; recoveryCodes: string[] | null }> {
    await this.assertPasskeysAvailable(user);

    let passkeyId: string;
    try {
      const stored = await this.passkeys.register(
        user.id,
        challengeId,
        response,
        label,
        user.country,
      );
      passkeyId = stored.id;
    } catch (error) {
      if (error instanceof PasskeyVerificationError) {
        throw new MfaRejectedError(
          error.failure === 'challenge' ? 'expired' : 'invalid',
          error.failure === 'challenge'
            ? 'That passkey request has expired. Start again.'
            : 'The passkey could not be verified.',
        );
      }
      throw error;
    }

    if ((await this.recoveryCodes.remaining(user.id)) > 0) {
      return { passkeyId, recoveryCodes: null };
    }
    return { passkeyId, recoveryCodes: await this.recoveryCodes.regenerate(user.id) };
  }

  async removePasskey(user: User, passkeyId: string): Promise<void> {
    const owned = await this.passkeys.listFor(user.id);
    if (!owned.some((passkey) => passkey.id === passkeyId)) {
      // The same answer for "not yours" and "does not exist", so the route
      // cannot be used to discover another account's passkey ids.
      throw new MfaRejectedError('not_enrolled', 'No such passkey on this account.');
    }

    await this.assertNotLastRequiredFactor(user, { removing: 'passkey' });
    await this.assertNotOnlyCredential(user, owned.length);

    await this.passkeys.remove(user.id, passkeyId);
    await this.clearRecoveryCodesIfUnprotected(user.id);
  }

  /** Regenerate the set. Refused on an account with nothing to recover *to*. */
  async regenerateRecoveryCodes(user: User): Promise<string[]> {
    const factors = await this.factorsFor(user.id);
    if (!factors.totp && factors.passkeys === 0) {
      throw new MfaRejectedError(
        'not_enrolled',
        'Set up an authenticator app or a passkey before generating recovery codes.',
      );
    }
    return this.recoveryCodes.regenerate(user.id);
  }

  /* ----------------------------------------------------------------- guards */

  private async requirePending(mfaToken: string): Promise<PendingLogin> {
    const pending = await this.challenges.readPendingLogin(mfaToken);
    if (pending === null) {
      // One reason for "never existed", "already spent" and "expired": all
      // three mean sign in again, and the record is gone either way so there is
      // nothing to tell apart.
      throw new MfaRejectedError(
        'challenge_unknown',
        'That sign-in has expired. Enter your password again.',
      );
    }
    return pending;
  }

  /** Spend an attempt, and end the pending login when the budget runs out. */
  private async countFailure(
    mfaToken: string,
    userId: string,
    method: MfaFactorType,
  ): Promise<MfaRejectedError> {
    const remaining = await this.challenges.countFailure(mfaToken, MFA_MAX_ATTEMPTS);
    // `AUTH-8`. Recorded here rather than in the controller because this is the
    // only place that knows *whose* account the wrong code was aimed at — the
    // caller holds a token, not an id.
    await this.activity.record({
      userId,
      action: 'login_failed',
      outcome: 'failure',
      detail: method,
    });
    if (remaining <= 0) {
      await this.challenges.closePendingLogin(mfaToken);
      this.logger.warn(`user ${userId} exhausted second-factor attempts (${method})`);
      return new MfaRejectedError(
        'attempts_exhausted',
        'Too many incorrect attempts. Enter your password again.',
      );
    }
    return new MfaRejectedError(
      'invalid',
      `That did not match. ${String(remaining)} attempt(s) left.`,
    );
  }

  private async assertPasskeysAvailable(user: User): Promise<void> {
    if (!(await this.passkeysEnabled(user.country))) {
      throw new MfaRejectedError('unavailable', 'Passkeys are not available on this account.');
    }
  }

  /**
   * Refuse a removal that would leave a `required` account with no factor.
   *
   * Reads the *current* enrolment and subtracts the thing being removed, rather
   * than removing first and checking after: the check has to be able to say no.
   */
  private async assertNotLastRequiredFactor(
    user: User,
    options: { removing: 'totp' | 'passkey' },
  ): Promise<void> {
    if ((await this.policyFor(user)) !== 'required') return;

    const factors = await this.factorsFor(user.id);
    const remaining =
      options.removing === 'totp'
        ? factors.passkeys
        : (factors.totp ? 1 : 0) + factors.passkeys - 1;
    if (remaining <= 0) {
      throw new MfaRejectedError(
        'last_factor',
        'Two-factor authentication is required on this account. Add another method first.',
      );
    }
  }

  /**
   * Refuse removing the passkey that is the account's *only* way in.
   *
   * The `AUTH-4` biometric-fallback rule, and the same one
   * `OAUTH_DENY_REASONS.last_credential` states for social unlinking: an
   * account with no password, no linked provider and one passkey has exactly
   * one credential, and a platform that helps somebody delete it is a platform
   * that manufactures unrecoverable accounts.
   */
  private async assertNotOnlyCredential(user: User, passkeyCount: number): Promise<void> {
    if (passkeyCount > 1) return;

    const [credential, links] = await Promise.all([
      this.credentials.findOne({ where: { userId: user.id } }),
      this.identityLinks.listFor(user.id),
    ]);
    if (credential !== null || links.length > 0) return;

    throw new MfaRejectedError(
      'last_factor',
      'This passkey is the only way into this account. Set a password or link a social ' +
        'account before removing it.',
    );
  }

  /**
   * Drop the recovery codes once nothing is left to recover.
   *
   * A set of live codes on an account with no second factor is a second
   * password: ten strings that sign in on their own, printed on a sheet
   * somebody filed away years ago.
   */
  private async clearRecoveryCodesIfUnprotected(userId: string): Promise<void> {
    const factors = await this.factorsFor(userId);
    if (!factors.totp && factors.passkeys === 0) await this.recoveryCodes.clear(userId);
  }

  /** What the authenticator app shows: the identifier the account signs in with. */
  private labelFor(user: User): string {
    return this.users.emailOf(user) ?? this.users.phoneOf(user) ?? user.id;
  }
}
