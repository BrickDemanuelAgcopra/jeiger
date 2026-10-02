/**
 * Whose outbound webhooks a page or a form is about (P93c's listing webhooks;
 * P101h's organization **data feeds** over P101b — feature map §27 row 1 "data
 * feeds", ADR-142 §2).
 *
 * The P100i rule, for a second owner of an existing section: one value
 * `{ type, id }`, the paths and API bases built from it, and the owner's id in
 * a hidden field **named after its type** — read back with an exactly-one
 * rule, so a form naming both, or neither, names nobody.
 *
 * | owner | console path | API base | key at the owner |
 * |---|---|---|---|
 * | `business` | `/b/:id/developer/webhooks` | `/businesses/:id/developer` | `permission.developer.manage` |
 * | `organization` | `/o/:id/feeds` | `/organizations/:id/developer` | `permission.developer.manage` |
 *
 * Pure and free of `server-only`: the pages, the Server Actions and a unit test
 * share it.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const WEBHOOK_OWNER_TYPES = ['business', 'organization'] as const;
export type WebhookOwnerType = (typeof WEBHOOK_OWNER_TYPES)[number];

export interface WebhookOwner {
  readonly type: WebhookOwnerType;
  readonly id: string;
}

export function businessWebhooks(businessId: string): WebhookOwner {
  return { type: 'business', id: businessId };
}

export function organizationFeeds(organizationId: string): WebhookOwner {
  return { type: 'organization', id: organizationId };
}

/** What every webhook route asks, at its owner — the same key for both (ADR-142 §2). */
export const WEBHOOK_PERMISSION: Readonly<Record<WebhookOwnerType, PermissionKey>> = {
  business: 'permission.developer.manage',
  organization: 'permission.developer.manage',
};

/** The hidden field each owner's id is posted in. */
export const WEBHOOK_OWNER_FIELD: Readonly<Record<WebhookOwnerType, string>> = {
  business: 'businessId',
  organization: 'organizationId',
};

export function webhookOwnerOf(form: FormData): WebhookOwner | undefined {
  const named = WEBHOOK_OWNER_TYPES.flatMap((type) => {
    const value = form.get(WEBHOOK_OWNER_FIELD[type]);
    return typeof value === 'string' && value.length > 0 ? [{ type, id: value }] : [];
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The owner's `hidden` field, for an `ActionForm`. */
export function webhookOwnerHidden(owner: WebhookOwner): Readonly<Record<string, string>> {
  return { [WEBHOOK_OWNER_FIELD[owner.type]]: owner.id };
}

/** The API's webhook routes for the owner (`BusinessWebhooksController`, `OrganizationWebhooksController`). */
export function webhookApiBase(owner: WebhookOwner): string {
  const root = owner.type === 'business' ? 'businesses' : 'organizations';
  return `/${root}/${encodeURIComponent(owner.id)}/developer`;
}

/** The console page listing the owner's endpoints. */
export function webhooksPath(owner: WebhookOwner): string {
  const id = encodeURIComponent(owner.id);
  return owner.type === 'business' ? `/b/${id}/developer/webhooks` : `/o/${id}/feeds`;
}

/** One endpoint's own page: its settings, secret and deliveries. */
export function webhookPath(owner: WebhookOwner, endpointId: string): string {
  return `${webhooksPath(owner)}/${encodeURIComponent(endpointId)}`;
}

/** One delivery: what was sent and every attempt. */
export function webhookDeliveryPath(
  owner: WebhookOwner,
  endpointId: string,
  deliveryId: string,
): string {
  return `${webhookPath(owner, endpointId)}/deliveries/${encodeURIComponent(deliveryId)}`;
}
