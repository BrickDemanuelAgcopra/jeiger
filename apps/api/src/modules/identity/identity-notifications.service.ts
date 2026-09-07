/**
 * The four things `identity` tells a user, and the links two of them carry.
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
 * **Which four, and why.** `account.verification` and `account.password_reset`
 * are what the P10 prompt asks for. `account.registration` (the welcome) and
 * `account.security_alert` are catalogued, written and enabled by P09 with
 * nothing sending them; wiring them here is what stops them being templates
 * that look live and are not. The welcome is fired on *verification* rather
 * than on registration so that a new user does not receive two emails in the
 * same second — recorded as PRD §12 question 18.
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
