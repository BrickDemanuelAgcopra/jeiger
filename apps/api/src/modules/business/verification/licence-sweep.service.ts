/**
 * The daily life of a Verified License badge (TASK-327 · `PAGE-2`, `VER-2`).
 *
 * Two things happen to a licence without anybody deciding anything, and until
 * this task both waited for an administrator to press a button:
 *
 * 1. **It expires.** `BusinessStore.expireVerificationRows` marks every
 *    approved verification past its date `expired` and clears the badge it
 *    stood behind — unless a newer approval of the same kind is still live, so
 *    a listing that renewed keeps its badge when the old row lapses. A badge
 *    that did go is announced (`business.updated`, so search drops it) and
 *    its listing is told.
 * 2. **It is about to.** `verification.license_expiry_notice_days` before the
 *    day, the listing is told once, so there is time to renew.
 *
 * Rides the business module's existing daily sweep (`product-permit.jobs.ts`),
 * after the permits: one scheduled job a day for the module, not two.
 * Idempotent: an expired row is no longer `approved`, and each notice is keyed
 * by its verification.
 */

import { Injectable, Logger } from '@nestjs/common';
import { licenceNoticeDay } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';

/** A bound on one run's reminders. A day with more licences expiring finishes tomorrow's run early. */
export const LICENCE_NOTICE_BATCH = 500;

export interface LicenceSweepResult {
  /** Verifications of every kind marked expired. */
  readonly expired: number;
  /** Licence badges that went, because nothing newer stood behind them. */
  readonly badgesCleared: number;
  readonly warned: number;
}

interface LicenceNotice {
  readonly id: string;
  readonly subjectId: string;
  readonly reference?: string | null;
  readonly submittedBy?: string | null;
  readonly expiresAt?: Date | null;
}

@Injectable()
export class LicenceSweepService {
  private readonly logger = new Logger(LicenceSweepService.name);

  constructor(
    private readonly store: BusinessStore,
    private readonly events: BusinessEvents,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
  ) {}

  async sweep(now: Date = new Date()): Promise<LicenceSweepResult> {
    const rows = await this.store.expireVerificationRows(now);

    // One announcement per listing whose badge went, whatever its kind: the
    // index carries both badges, and nothing told it before this task.
    const lostBadge = rows.filter((row) => row.subjectType === 'business' && row.badgeCleared);
    await Promise.all(
      [...new Set(lostBadge.map((row) => row.subjectId))].map((businessId) =>
        this.announce(businessId),
      ),
    );

    const lapsed = lostBadge.filter((row) => row.kind === 'license');
    // Neither `announce` nor `tell` throws: each logs its own failure.
    await Promise.all(
      lapsed.map((row) => this.tell('business.license_expired', row, `license-expired:${row.id}`)),
    );

    const warned = await this.warnExpiring(now);
    this.logger.log(
      `licence sweep: ${String(rows.length)} verification(s) expired, ` +
        `${String(lapsed.length)} licence badge(s) cleared, ${String(warned)} warning(s)`,
    );
    return { expired: rows.length, badgesCleared: lapsed.length, warned };
  }

  /** Approved licences running out in exactly the configured number of days. */
  private async warnExpiring(now: Date): Promise<number> {
    const days = await this.config.get('verification.license_expiry_notice_days');
    const day = licenceNoticeDay(now.toISOString().slice(0, 10), days);
    if (day === null) return 0;
    const expiring = await this.store.licencesExpiringOn(day, LICENCE_NOTICE_BATCH);
    await Promise.all(
      expiring.map((row) =>
        this.tell('business.license_expiring', row, `license-expiring:${row.id}`),
      ),
    );
    return expiring.length;
  }

  private async announce(businessId: string): Promise<void> {
    try {
      await this.events.updated({ businessId, change: 'verification', actorId: null });
    } catch (error) {
      this.logger.error(
        `could not announce the lapsed badge of ${businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Tell the listing's owner and whoever filed the licence. A notice that
   * cannot be enqueued is logged: the badge has already been decided.
   */
  private async tell(
    templateKey: 'business.license_expiring' | 'business.license_expired',
    licence: LicenceNotice,
    idempotencyKey: string,
  ): Promise<void> {
    try {
      const business = await this.store.findById(licence.subjectId);
      if (business === undefined) return;
      // An expiry row carries only its ids; the rest is read for the notice.
      const row =
        licence.expiresAt === undefined ? await this.store.findVerification(licence.id) : licence;
      const recipients = [
        ...new Set(
          [business.ownerUserId, row?.submittedBy].filter(
            (id): id is string => id !== null && id !== undefined,
          ),
        ),
      ];
      if (recipients.length === 0) return;
      const base = (await this.config.get('notification.business_base_url')).replace(/\/+$/u, '');
      await this.notifications.trigger({
        templateKey,
        recipients: recipients.map((userId) => ({ userId })),
        variables: {
          businessName: business.name,
          licenceNumber: row?.reference ?? '',
          expiresOn: row?.expiresAt?.toISOString().slice(0, 10) ?? '',
          dashboardUrl: `${base}/b/${business.id}/verification`,
        },
        idempotencyKey,
      });
    } catch (error) {
      this.logger.error(
        `could not send ${templateKey} for licence ${licence.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
