/**
 * What `GET /me/can?businessId=` needs to give the dashboard the route's answer
 * (ADR-176 §3, TASK-198b).
 *
 * ## The permission it checks, per key
 *
 * A business-audience key is answered for the business only when the caller
 * holds, **at that business**, the scoped permission the key's own dashboard
 * routes require. That is `BUSINESS_KEY_PERMISSIONS` below, which is not a
 * judgement: `plan-holder-sweep.e2e.test.ts` derives the same table from every
 * `businesses/:businessId/…` route's `@Requires()` and
 * `@RequiresPermission(…, { scopeParam: 'businessId' })` and fails when the two
 * differ. A key with two kinds of route (`venue.book`: the venue settings and
 * the booking inbox) lists both permissions, and either one is enough, because
 * the screen shows whichever control that person can use and the route checks
 * its own permission again. A key no business route gates is not in the table,
 * and is always the caller's own answer.
 *
 * Without the permission the parameter is ignored and the answer is the
 * caller's own: naming a business's id must not read what it bought.
 */

import type { FeatureKey, PermissionKey } from '@jeiger/contracts';

export const BUSINESS_KEY_PERMISSIONS: Readonly<
  Partial<Record<FeatureKey, readonly PermissionKey[]>>
> = {
  'ads.campaigns': ['permission.marketing.manage'],
  'analytics.pro': ['permission.business.analytics'],
  branding: ['permission.business.edit'],
  guest_manager: ['permission.reservation.manage'],
  highlights: ['permission.business.edit'],
  kiosk: ['permission.reservation.manage'],
  'masonry.featured.buy': ['permission.product.manage'],
  menu_vision: ['permission.menu.manage'],
  portfolio: ['permission.marketing.manage'],
  raq: ['permission.inbox.manage', 'permission.billing.manage'],
  receptionist: ['permission.reservation.manage'],
  reservations: ['permission.reservation.manage'],
  'venue.book': ['permission.business.edit', 'permission.reservation.manage'],
};

/** A listing as the plan holder sees it: its owner and its categories. */
export interface BusinessSubjectFacts {
  /** `null` while the listing is unclaimed. */
  readonly ownerUserId: string | null;
  readonly categoryIds: readonly string[];
}

/**
 * The one read `GET /me/can` borrows from `modules/business`, behind a token so
 * this module imports nothing of that one (CLAUDE.md: modules talk through
 * service interfaces). `BusinessModule` provides it.
 */
export const BUSINESS_SUBJECTS = Symbol.for('jeiger:entitlement:business-subjects');

export interface BusinessSubjectsPort {
  /** `undefined` for a listing that does not exist. */
  subjectOf(businessId: string): Promise<BusinessSubjectFacts | undefined>;
}
