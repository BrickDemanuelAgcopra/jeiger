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
 * 3. **Its paid right ends** (the leftover of TASK-327). While
 *    `verification.license_requires_plan` is on where a listing is, a badge
 *    whose listing no longer holds `licenses` — the add-on was cancelled, or
 *    ran out — is **withheld**: the column is cleared and
 *    `licence_badge_suspensions` remembers the instant it held. The licence's
 *    own verification stays `approved`, so when the right is back (or the
 *    switch is turned off again) the same pass returns the badge with its
 *    original date, as long as that licence has not expired meanwhile. With
 *    the switch off and nothing withheld, this step changes nothing: every
 *    holder reads as `open`. **An answer that cannot be read changes
 *    nothing**: a badge is neither taken nor returned on a failed lookup, and
 *    tomorrow's run asks again.
 *
 *    Done here, on the daily pass, rather than on a subscription event: a
 *    right ends in several ways that announce nothing to this module (a
 *    period running out, an administrator's revoke, a plan's cell being
 *    unticked, the switch itself being turned on), and a pass that asks "what
 *    is true now" covers all of them and repairs its own misses.
 *
 * Rides the business module's existing daily sweep (`product-permit.jobs.ts`),
 * after the permits: one scheduled job a day for the module, not two.
 * Idempotent: an expired row is no longer `approved`, and each notice is keyed
 * by its verification.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { licenceNoticeDay } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { BusinessEvents } from '../business.events.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { BusinessStore } from '../business.store.js';
import { PageUpgradesService } from '../page/page-upgrades.service.js';

/** A bound on one run's reminders. A day with more licences expiring finishes tomorrow's run early. */
export const LICENCE_NOTICE_BATCH = 500;

/** How many listings the paid-right pass asks about at a time. */
export const LICENCE_RIGHT_PAGE = 100;

export interface LicenceRightResult {
  /** Badges withheld because the listing no longer holds `licenses`. */
  readonly withheld: number;
  /** Badges returned because the right is back, or no longer asked for. */
  readonly returned: number;
}

/** `open`: the switch is off here. `unknown`: the switch or the plan could not be read. */
type LicenceRight = 'open' | 'held' | 'missing' | 'unknown';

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
    // Optional and last: a hand-built sweep, or a root without the page's
    // upgrades, expires and warns as before and never touches a paid right.
    @Optional() private readonly upgrades?: PageUpgradesService,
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

    // After the expiries, so a badge whose licence lapsed today is simply gone
    // rather than withheld. Its own `try`: the expiries above have happened.
    try {
      const right = await this.reconcilePaidRight(now);
      if (right.withheld > 0 || right.returned > 0) {
        this.logger.log(
          `licence right: ${String(right.withheld)} badge(s) withheld, ` +
            `${String(right.returned)} returned`,
        );
      }
    } catch (error) {
      this.logger.error(
        `the licence right pass failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    this.logger.log(
      `licence sweep: ${String(rows.length)} verification(s) expired, ` +
        `${String(lapsed.length)} licence badge(s) cleared, ${String(warned)} warning(s)`,
    );
    return { expired: rows.length, badgesCleared: lapsed.length, warned };
  }

  /**
   * Withhold the badge of every listing that no longer holds `licenses` where
   * the paywall is on, and return every withheld badge whose right is back.
   * See the file header (3). Idempotent: a withheld badge is no longer a
   * holder, and a returned one is no longer withheld.
   */
  async reconcilePaidRight(now: Date = new Date()): Promise<LicenceRightResult> {
    if (this.upgrades === undefined) return { withheld: 0, returned: 0 };

    let withheld = 0;
    let after: string | null = null;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one keyset page at a time.
      const holders = await this.store.licenceBadgeHolders(after, LICENCE_RIGHT_PAGE);
      // oxlint-disable-next-line no-await-in-loop
      const taken = await Promise.all(
        holders.map(async (row) => {
          if ((await this.rightOf(row)) !== 'missing') return false;
          if (!(await this.store.suspendLicenceBadge(row.id, now))) return false;
          await this.announce(row.id);
          return true;
        }),
      );
      withheld += taken.filter(Boolean).length;
      if (holders.length < LICENCE_RIGHT_PAGE) break;
      after = holders.at(-1)?.id ?? null;
    }

    let returned = 0;
    after = null;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one keyset page at a time.
      const suspended = await this.store.licenceBadgesSuspended(after, LICENCE_RIGHT_PAGE);
      // oxlint-disable-next-line no-await-in-loop
      const given = await Promise.all(
        suspended.map(async (row) => {
          const right = await this.rightOf(row);
          if (right !== 'held' && right !== 'open') return false;
          // `false` when the licence lapsed while withheld: the row is dropped
          // and the badge is earned again by a new approval.
          if (!(await this.store.restoreLicenceBadge(row.id, now))) return false;
          await this.announce(row.id);
          return true;
        }),
      );
      returned += given.filter(Boolean).length;
      if (suspended.length < LICENCE_RIGHT_PAGE) break;
      after = suspended.at(-1)?.id ?? null;
    }

    return { withheld, returned };
  }

  /**
   * Whether a listing may hold the badge today, by the two questions a licence
   * request is asked (`VerificationService.licenceIncluded`): the switch where
   * the listing is, then its plan and add-ons. Never throws.
   */
  private async rightOf(row: BusinessRow): Promise<LicenceRight> {
    if (this.upgrades === undefined) return 'unknown';
    try {
      const context = await this.upgrades.regionOf(row);
      if (!(await this.config.get('verification.license_requires_plan', context))) return 'open';
      return (await this.upgrades.includesLicences(row)) ? 'held' : 'missing';
    } catch (error) {
      this.logger.warn(
        `could not read the licence right of ${row.id}; leaving its badge as it is: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 'unknown';
    }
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
        `could not announce the changed badge of ${businessId}: ` +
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
