/**
 * The seven things `identity` tells a user, and the links three of them carry.
 *
 * Everything goes through `NotificationsService.trigger()` — CLAUDE.md is
 * explicit that it is the only front door — so this file is not a mail sender.
 * It is the small amount of *identity* knowledge the engine cannot have: which
 * template a moment maps to, what a verification URL looks like, and the fact
 * that a failure to announce something must never fail the thing being
 * announced.
 *
 * **A notification failure never fails its cause.** A registration whose
 * welcome email could not be enqueued is still a registration; a password reset
 * whose security alert failed is still a completed reset, and refusing it would
 * leave the user with neither their old password nor their new one. Every
 * trigger here is therefore best-effort and logged at `error`. `trigger()`
 * itself only enqueues, so the failures this catches are a Redis outage or a
 * catalogue mistake, not a bounced email.
 *
 * **Which ones, and why.** `account.verification` and `account.password_reset`
 * are what the P10 prompt asks for. `account.registration` (the welcome) and
 * `account.security_alert` are catalogued, written and enabled by P09 with
 * nothing sending them; wiring them here is what stops them being templates
 * that look live and are not. The welcome is fired on *verification* rather
 * than on registration so that a new user does not receive two emails in the
 * same second — recorded as PRD §12 question 18.
 *
 * P12 adds three, all `AUTH-6`. `account.deletion` was catalogued by P09 and is
 * now sent, carrying the restore link and the date it stops working.
 * `account.data_export_ready` carries the download link — an export nobody is
 * told about is not a "signed, expiring download". `account.recovery_request`
 * is the odd one out and the only trigger here that does **not** go through
 * `send()`: it acknowledges a support-recovery request from somebody who may
 * not have an account at all, so it is addressed to a bare email address, it
 * carries no display name and it says nothing about whether the identifier
 * matched. Sending it through the account path would have meant looking the
 * account up first, which is exactly the oracle the endpoint avoids.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ConfigStore } from '../config/config-store.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import { AUTH_LINK_PATHS } from './identity.constants.js';
import type { User } from './entities/user.entity.js';
import { UserStore } from './user-store.service.js';

@Injectable()
export class IdentityNotifications {
  private readonly logger = new Logger(IdentityNotifications.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    private readonly users: UserStore,
  ) {}

  /** `account.verification` — the link, and how long it lasts. */
  async sendEmailVerification(user: User, token: string, ttlMinutes: number): Promise<void> {
    await this.send('account.verification', user, {
      verifyUrl: await this.link(AUTH_LINK_PATHS.verifyEmail, token),
      // The template's variable is named in hours; a TTL under an hour would
      // render "0 hours", so it is rounded up to the smallest honest number.
      expiresInHours: Math.max(1, Math.round(ttlMinutes / 60)),
    });
  }

  /**
   * `account.email_change` — the confirmation link, sent to the **new**
   * address (`AUTH-3`).
   *
   * The only mail in this file addressed somewhere other than the account's own
   * identifiers, and it has to be: the whole point is to prove that somebody
   * receives mail at an address the account does not own yet. It therefore goes
   * through `trigger` directly rather than through `send()`, which offers the
   * stored address and number and lets the engine choose.
   *
   * No `userId` on the recipient, and that is the other half of the same
   * decision: a recipient carrying one would have the engine apply this
   * account's preferences and suppression list to a stranger's inbox — and, if
   * the address turned out to be a typo, file a bounce against a person who has
   * nothing to do with it.
   */
  async sendEmailChange(
    user: User,
    newEmail: string,
    token: string,
    ttlMinutes: number,
  ): Promise<void> {
    const displayName = user.displayName ?? 'there';
    try {
      await this.notifications.trigger({
        templateKey: 'account.email_change',
        recipients: [
          {
            email: newEmail,
            displayName,
            ...(user.locale === null ? {} : { locale: user.locale }),
            ...(user.country === null ? {} : { country: user.country }),
            userType: user.userType,
          },
        ],
        variables: {
          displayName,
          confirmUrl: await this.link(AUTH_LINK_PATHS.changeEmail, token),
          expiresInHours: Math.max(1, Math.round(ttlMinutes / 60)),
        },
      });
    } catch (error) {
      this.logger.error(
        `could not enqueue account.email_change for user ${user.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** `account.password_reset` — added to the catalogue by this prompt. */
  async sendPasswordReset(user: User, token: string, ttlMinutes: number): Promise<void> {
    await this.send('account.password_reset', user, {
      resetUrl: await this.link(AUTH_LINK_PATHS.resetPassword, token),
      expiresInMinutes: ttlMinutes,
    });
  }

  /** `account.registration` — the welcome, sent once the address is confirmed. */
  async sendWelcome(user: User): Promise<void> {
    await this.send('account.registration', user, {});
  }

  /**
   * `account.security_alert` — a sign-in from a device this account has not
   * been seen on, or a completed password reset.
   *
   * `ipCity` is a template variable P09 declared and nothing can populate until
   * P15 resolves geo. It is sent as the literal string below rather than
   * omitted, because `NotificationsService.trigger` refuses a trigger missing a
   * declared variable — correctly, since "Signed in from ." is worse than a
   * failed job. An honest placeholder beats both.
   */
  async sendSecurityAlert(user: User, eventDescription: string, occurredAt: Date): Promise<void> {
    await this.send('account.security_alert', user, {
      eventDescription,
      occurredAt: occurredAt.toISOString(),
      ipCity: 'an unknown location',
    });
  }

  /**
   * `account.deletion` — the 28-day window, and the way out of it (`AUTH-6`).
   *
   * The restore link is a `user_tokens` row like every other link this file
   * sends, and it lasts as long as the window itself: a link that expires on
   * day two of twenty-eight is a promise this email does not keep.
   */
  async sendDeletionScheduled(user: User, token: string, restoreUntil: Date): Promise<void> {
    await this.send('account.deletion', user, {
      restoreUrl: await this.link(AUTH_LINK_PATHS.restoreAccount, token),
      // A date rather than an instant: the reader is deciding whether they have
      // time to change their mind, not scheduling anything.
      restoreUntil: restoreUntil.toISOString().slice(0, 10),
    });
  }

  /** `account.data_export_ready` — the signed, expiring download (`AUTH-6`). */
  async sendExportReady(user: User, downloadUrl: string, expiresAt: Date): Promise<void> {
    await this.send('account.data_export_ready', user, {
      downloadUrl,
      expiresAt: expiresAt.toISOString().slice(0, 16).replace('T', ' '),
    });
  }

  /**
   * `account.recovery_request` — an acknowledgement, and nothing more.
   *
   * Addressed to the raw address the claimant typed, because there may be no
   * account behind it and looking one up would make this the enumeration oracle
   * the endpoint exists to avoid. It carries a reference id and no fact about
   * the account: not whether it exists, not its display name, not its status.
   */
  async sendRecoveryAcknowledgement(email: string, referenceId: string): Promise<void> {
    try {
      await this.notifications.trigger({
        templateKey: 'account.recovery_request',
        recipients: [{ email, displayName: 'there' }],
        variables: { referenceId },
        // The request id, so a retried submission does not send two emails.
        idempotencyKey: `account.recovery_request:${referenceId}`,
      });
    } catch (error) {
      this.logger.error(
        `could not enqueue account.recovery_request ${referenceId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async send(
    templateKey: string,
    user: User,
    variables: Record<string, unknown>,
  ): Promise<void> {
    // Both identifiers are offered and the engine picks per channel. An account
    // registered by phone has no address, and every one of these templates has
    // an email row — so the engine logs `no_address` for that channel and, where
    // the template also has an `inbox` row, still reaches the user in the app.
    // That is the correct outcome and the one the delivery log can explain.
    const email = this.users.emailOf(user);
    const phone = this.users.phoneOf(user);
    const displayName = user.displayName ?? email ?? 'there';

    try {
      await this.notifications.trigger({
        templateKey,
        recipients: [
          {
            userId: user.id,
            ...(email === null ? {} : { email }),
            ...(phone === null ? {} : { phone }),
            displayName,
            ...(user.locale === null ? {} : { locale: user.locale }),
            ...(user.country === null ? {} : { country: user.country }),
            userType: user.userType,
          },
        ],
        variables: { displayName, ...variables },
      });
    } catch (error) {
      this.logger.error(
        `could not enqueue ${templateKey} for user ${user.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * `<notification.web_base_url><path>/<token>`.
   *
   * A path segment rather than a query parameter — see `AUTH_LINK_PATHS` for
   * why. The token is base64url, so it needs no encoding; it is still passed
   * through `encodeURIComponent` because building a URL by concatenation and
   * *assuming* the input is safe is how the next token format breaks this.
   */
  private async link(path: string, token: string): Promise<string> {
    const base = await this.config.get('notification.web_base_url');
    return new URL(`${path}/${encodeURIComponent(token)}`, base).toString();
  }
}
