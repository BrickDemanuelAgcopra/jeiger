/**
 * The Certified Partner section's own link row (TASK-106g · `MON-3`; feature
 * map §39 "Apply for certification, pay monthly membership, accept referred
 * jobs, report job value").
 *
 * Three routes under one sidebar node, the Quotes arrangement: the programs
 * and this business's place in them, the jobs JEIGER referred, and the monthly
 * statements that charge for both.
 *
 * ## One permission, so no tab is hidden
 *
 * Every route under `/businesses/:id/{certified-programs,certifications,
 * referral-jobs,partner-billing,partner-statements}` asks
 * `permission.billing.manage` at the business (PRD §12 q1100): applying
 * commits the business to a membership fee and a commission, and a reported
 * value is what the commission is charged on. So a Billing Only member works
 * the whole section, and a Marketing member is offered none of it. The
 * permission is still named per tab, so a test holds each to its routes.
 *
 * The seeded `business.partner_payment_failed` copy sends the member to "the
 * Certified Partner section of your business dashboard" by name and links
 * nowhere (P106b) — which is why the node is called exactly that.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const CERTIFIED_SEGMENT = 'certified';

/** What every route in this section asks, at the business. */
export const CERTIFIED_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;

export interface CertifiedTab {
  /** The path under `certified/`. Empty is the programs, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** What that tab's API routes ask, at the business. */
  readonly permission: PermissionKey;
}

export const CERTIFIED_TABS: readonly CertifiedTab[] = [
  { segment: '', messageKey: 'certified.tabs.programs', permission: CERTIFIED_PERMISSION },
  { segment: 'jobs', messageKey: 'certified.tabs.jobs', permission: CERTIFIED_PERMISSION },
  {
    segment: 'statements',
    messageKey: 'certified.tabs.statements',
    permission: CERTIFIED_PERMISSION,
  },
];

export function certifiedTabPath(businessId: string, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/b/${encodeURIComponent(businessId)}/${CERTIFIED_SEGMENT}${suffix}`;
}

export function certifiedJobPath(businessId: string, jobId: string): string {
  return `${certifiedTabPath(businessId, 'jobs')}/${encodeURIComponent(jobId)}`;
}

export function certifiedStatementPath(businessId: string, statementId: string): string {
  return `${certifiedTabPath(businessId, 'statements')}/${encodeURIComponent(statementId)}`;
}

/** The tabs a membership may open, in order. */
export function visibleCertifiedTabs(permissions: readonly string[]): readonly CertifiedTab[] {
  return CERTIFIED_TABS.filter((tab) => permissions.includes(tab.permission));
}
