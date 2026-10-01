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
 *
 * ## Two owners: a listing and a Pro Network (P100i over P100h)
 *
 * The same portal draws a Pro Network's applications, tiers and billing under
 * `/n/:networkId/developer` (feature map §27 row 2 "API"; ADR-138). Every
 * network route asks **`permission.network.manage`** at the network — there is
 * no network developer or billing permission (q924) — so each tab names its
 * key per owner, and a network has **no Webhooks tab**: business webhooks are a
 * listing's (`/businesses/:id/developer/webhooks`) and P100h gave a network
 * none.
 */

import type { ApiOwnerType, PermissionKey } from '@jeiger/contracts';

export const DEVELOPER_SEGMENT = 'developer';

/** What every route but the billing half asks, at the business. */
export const DEVELOPER_PERMISSION = 'permission.developer.manage' satisfies PermissionKey;
/** What choosing the payer, the invoices and paying one ask. */
export const DEVELOPER_BILLING_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;
/** What every `/networks/:networkId/developer/*` route asks, at the network (ADR-138 §3). */
export const NETWORK_DEVELOPER_PERMISSION = 'permission.network.manage' satisfies PermissionKey;

/** Whose portal: the API's `ApiOwner` (`{ type, id }`), as this console addresses it. */
export interface DeveloperOwner {
  readonly type: ApiOwnerType;
  readonly id: string;
}

export function businessDeveloper(businessId: string): DeveloperOwner {
  return { type: 'business', id: businessId };
}

export function networkDeveloper(networkId: string): DeveloperOwner {
  return { type: 'network', id: networkId };
}

export interface DeveloperTab {
  /** The path under `developer/`. Empty is the applications, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /**
   * The permissions that open it — **any** of them, at the owner — per owner.
   * An owner with none has no such tab.
   */
  readonly anyOf: Readonly<Record<ApiOwnerType, readonly PermissionKey[]>>;
}

const NETWORK: readonly PermissionKey[] = [NETWORK_DEVELOPER_PERMISSION];

export const DEVELOPER_TABS: readonly DeveloperTab[] = [
  {
    segment: '',
    messageKey: 'developer.tabs.applications',
    anyOf: { business: [DEVELOPER_PERMISSION], network: NETWORK },
  },
  {
    segment: 'webhooks',
    messageKey: 'developer.tabs.webhooks',
    anyOf: { business: [DEVELOPER_PERMISSION], network: [] },
  },
  {
    segment: 'plans',
    messageKey: 'developer.tabs.plans',
    anyOf: { business: [DEVELOPER_PERMISSION], network: NETWORK },
  },
  {
    segment: 'billing',
    messageKey: 'developer.tabs.billing',
    anyOf: { business: [DEVELOPER_PERMISSION, DEVELOPER_BILLING_PERMISSION], network: NETWORK },
  },
];

/**
 * The two halves of the Billing tab, per owner: who may read the standing
 * (`GET …/billing`), and who may choose the payer, list and pay invoices.
 */
export const DEVELOPER_STANDING_PERMISSION: Readonly<Record<ApiOwnerType, PermissionKey>> = {
  business: DEVELOPER_PERMISSION,
  network: NETWORK_DEVELOPER_PERMISSION,
};
export const DEVELOPER_PAYER_PERMISSION: Readonly<Record<ApiOwnerType, PermissionKey>> = {
  business: DEVELOPER_BILLING_PERMISSION,
  network: NETWORK_DEVELOPER_PERMISSION,
};

export function developerTabPath(owner: DeveloperOwner, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  const root = owner.type === 'business' ? 'b' : 'n';
  return `/${root}/${encodeURIComponent(owner.id)}/${DEVELOPER_SEGMENT}${suffix}`;
}

/** One application's own page: its settings, keys, OAuth clients and usage. */
export function developerApplicationPath(owner: DeveloperOwner, applicationId: string): string {
  return `${developerTabPath(owner, '')}/${encodeURIComponent(applicationId)}`;
}

/** One webhook endpoint's own page: its settings, secret and deliveries. A listing's alone. */
export function developerWebhookPath(businessId: string, endpointId: string): string {
  const webhooks = developerTabPath(businessDeveloper(businessId), 'webhooks');
  return `${webhooks}/${encodeURIComponent(endpointId)}`;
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
export function developerPlanDocumentPath(owner: DeveloperOwner, slug: string): string {
  return `${developerTabPath(owner, 'plans')}/${encodeURIComponent(slug)}`;
}

/** The tabs a membership or a network role may open at the owner, in order. */
export function visibleDeveloperTabs(
  ownerType: ApiOwnerType,
  permissions: readonly string[],
): readonly DeveloperTab[] {
  return DEVELOPER_TABS.filter((tab) =>
    tab.anyOf[ownerType].some((key) => permissions.includes(key)),
  );
}
