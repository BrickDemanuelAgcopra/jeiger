/**
 * Integrations ▸ Webhooks — paths, filters and the one rule a control is drawn
 * from (P91c's outbound webhooks; P91d · TASK-091d; ADR-120).
 *
 * **Pure, and not `server-only`**, so `test/unit/webhook-consoles.test.ts` can
 * sweep it.
 */

import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_OWNER_TYPES,
  WEBHOOK_SIGNATURE_HEADER,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookEndpoint,
  type WebhookOwnerType,
} from '@jeiger/contracts';

export const WEBHOOKS_PATH = '/integrations/webhooks';

export function webhookEndpointPath(endpointId: string): string {
  return `${WEBHOOKS_PATH}/${encodeURIComponent(endpointId)}`;
}

/** A hand-edited `?owner=` narrows to nothing rather than to an error. */
export function ownerTypeParam(value: unknown): WebhookOwnerType | undefined {
  return (WEBHOOK_OWNER_TYPES as readonly unknown[]).includes(value)
    ? (value as WebhookOwnerType)
    : undefined;
}

export function deliveryStatusParam(value: unknown): WebhookDeliveryStatus | undefined {
  return (WEBHOOK_DELIVERY_STATUSES as readonly unknown[]).includes(value)
    ? (value as WebhookDeliveryStatus)
    : undefined;
}

/** A delivery cursor as the API shapes it (`<ms>.<uuid>`), or `undefined`. */
export function deliveryCursorParam(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9]{1,20}\.[0-9a-f-]{36}$/u.test(value)
    ? value
    : undefined;
}

/** An error-log cursor as the API shapes it (`<ms>.<id>`), or `undefined`. */
export function errorCursorParam(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9]{1,20}\.[0-9]{1,20}$/u.test(value) ? value : undefined;
}

/**
 * Whether "Send again" is offered.
 *
 * `WebhookEndpointService.redeliver` refuses a delivery still `pending` (it
 * will be tried again anyway) and any delivery of a disabled endpoint, both
 * `409 wrong_state` — so the button is drawn exactly where neither holds.
 */
export function canRedeliver(
  delivery: Pick<WebhookDelivery, 'status'>,
  endpoint: Pick<WebhookEndpoint, 'status'>,
): boolean {
  return delivery.status !== 'pending' && endpoint.status === 'active';
}

/** How a receiver checks a delivery — shown beside every endpoint. */
export const SIGNATURE_HELP = {
  header: WEBHOOK_SIGNATURE_HEADER,
  sentence:
    'Each delivery carries t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>. Compare in constant time over the raw bytes, and refuse a t more than five minutes old. @jeiger/contracts/webhook-crypto does exactly this.',
} as const;
