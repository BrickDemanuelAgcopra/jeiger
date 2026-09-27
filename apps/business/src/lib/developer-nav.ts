/**
 * The Developer section's own link row (P93c · `INT-1`, `MON-3`; feature map
 * §36 rows 1–2, §39 "Developer portal: pick plan, keys, usage & billing").
 *
 * Four routes under one sidebar node, the Ads arrangement (P93a): the
 * applications (with their keys, OAuth clients and usage on each one's own
 * page), the webhooks, the tiers on sale with their documents, and who pays.
 *
 * ## Two permissions, one node — and one tab either may open
 *
 * Every route under `/businesses/:id/developer` asks
 * `permission.developer.manage` (Owner and Administrator by derivation, q748)
 * **except** the billing half P91b split off for the ads module's reason: who
 * pays, the invoices and paying one ask `permission.billing.manage`, while the
 * billing *standing* — which applications answer 402 — is the developer's,
 * because a developer whose calls are refused must be able to see why. So the
 * Billing tab is opened on **either**, and draws each half its viewer may read
 * (P54: two entry points named after the permission each half's routes ask).
 * A Billing Only member reaches it from the account's Billing section, as
 * P93a's Ads billing is reached.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const DEVELOPER_SEGMENT = 'developer';

/** What every route but the billing half asks, at the business. */
export const DEVELOPER_PERMISSION = 'permission.developer.manage' satisfies PermissionKey;
/** What choosing the payer, the invoices and paying one ask. */
export const DEVELOPER_BILLING_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;

export interface DeveloperTab {
  /** The path under `developer/`. Empty is the applications, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** The permissions that open it — **any** of them, at the business. */
  readonly anyOf: readonly PermissionKey[];
}

export const DEVELOPER_TABS: readonly DeveloperTab[] = [
  {
    segment: '',
    messageKey: 'developer.tabs.applications',
    anyOf: [DEVELOPER_PERMISSION],
  },
  { segment: 'webhooks', messageKey: 'developer.tabs.webhooks', anyOf: [DEVELOPER_PERMISSION] },
  { segment: 'plans', messageKey: 'developer.tabs.plans', anyOf: [DEVELOPER_PERMISSION] },
  {
    segment: 'billing',
    messageKey: 'developer.tabs.billing',
    anyOf: [DEVELOPER_PERMISSION, DEVELOPER_BILLING_PERMISSION],
  },
];

export function developerTabPath(businessId: string, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/b/${encodeURIComponent(businessId)}/${DEVELOPER_SEGMENT}${suffix}`;
}

/** One application's own page: its settings, keys, OAuth clients and usage. */
export function developerApplicationPath(businessId: string, applicationId: string): string {
  return `${developerTabPath(businessId, '')}/${encodeURIComponent(applicationId)}`;
}

/** One webhook endpoint's own page: its settings, secret and deliveries. */
export function developerWebhookPath(businessId: string, endpointId: string): string {
  return `${developerTabPath(businessId, 'webhooks')}/${encodeURIComponent(endpointId)}`;
}

/** One delivery: what was sent and every attempt. */
export function developerDeliveryPath(
  businessId: string,
  endpointId: string,
  deliveryId: string,
): string {
  return `${developerWebhookPath(businessId, endpointId)}/deliveries/${encodeURIComponent(deliveryId)}`;
}

/** A tier's OpenAPI document, served by this app's own route (the API's is not public here). */
export function developerPlanDocumentPath(businessId: string, slug: string): string {
  return `${developerTabPath(businessId, 'plans')}/${encodeURIComponent(slug)}`;
}

/** The tabs a membership may open, in order. */
export function visibleDeveloperTabs(permissions: readonly string[]): readonly DeveloperTab[] {
  return DEVELOPER_TABS.filter((tab) => tab.anyOf.some((key) => permissions.includes(key)));
}
