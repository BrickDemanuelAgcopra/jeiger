/**
 * Outbound webhooks (P91c · `INT-1`; feature map §36 row 1 "webhooks (retries,
 * logs)"; ADR-120).
 *
 * A business — or the platform itself — registers an HTTPS endpoint and a set
 * of **topics**; every time a catalogued domain event about that business
 * happens, `api-worker` POSTs a signed JSON document to it, retrying on the
 * schedule in `webhooks.retry_schedule_seconds` and logging every attempt.
 *
 * ## A topic is a domain event about one business, projected
 *
 * The topic names are the domain events' own (`reservation.updated`), because
 * a second vocabulary would be a second thing to keep in step — but the
 * **payload is not the envelope's**. Each topic states the fields it carries
 * (`WEBHOOK_TOPIC_RULES`), picked from the event's payload, so a field a
 * publisher adds later leaves JEIGER only when this file says it may.
 *
 * Two things are never sent: a **user id** (a guest's JEIGER account id handed
 * to a third-party CRM is a new disclosure of an identifier the business's own
 * console never shows — q770), and anything the event does not already carry
 * (no names, no amounts). An integrator who needs a record's details reads it
 * through the public API with its own key.
 *
 * A topic is catalogued only when its event **names the business** it is
 * about, so "which endpoints hear this" is decidable from the envelope alone
 * — a fan-out that had to read another module's table to find the business
 * would break the module rule.
 */

import { z } from 'zod';

import type { DomainEventEnvelope, DomainEventName } from './domain-events.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/** Header carrying `t=<unix>,v1=<hex>` — the CMS push's name and shape (`signed-payload.ts`). */
export const WEBHOOK_SIGNATURE_HEADER = 'x-jeiger-signature';
/** The delivery id, stable across retries, so a receiver can drop a duplicate. */
export const WEBHOOK_ID_HEADER = 'x-jeiger-webhook-id';
export const WEBHOOK_TOPIC_HEADER = 'x-jeiger-webhook-topic';
/** How far a receiver should tolerate the signed timestamp from its own clock. */
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;
/** A signing secret's prefix: `whsec_` + 43 base64url characters. */
export const WEBHOOK_SECRET_PREFIX = 'whsec_';

/**
 * Whose endpoint it is. `organization` (P101b · `ADS-3`, §27 row 1 "data
 * feeds"; ADR-142 §2) hears every topic about a listing that is its **active**
 * location when the event happens — so a location that left is never fed.
 */
export const WEBHOOK_OWNER_TYPES = ['business', 'platform', 'organization'] as const;
export type WebhookOwnerType = (typeof WEBHOOK_OWNER_TYPES)[number];

export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'disabled'] as const;
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number];

/**
 * `pending` — waiting for its next attempt; `delivered` — a 2xx answered;
 * `failed` — the schedule ran out, or the endpoint was disabled or deleted
 * before it could be sent. A failed delivery can be sent again by hand.
 */
export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/**
 * Every reason the webhook routes refuse with, under `details.reason`
 * (`translateWebhookError`); the API's `WebhookRejection` is this type (P93c).
 */
export const WEBHOOK_REJECT_REASONS = [
  'not_found',
  'invalid',
  'limit_reached',
  'wrong_state',
  'flag',
] as const;
export type WebhookRejectReason = (typeof WEBHOOK_REJECT_REASONS)[number];

/**
 * Why a URL is refused, as the code on a 422's `url` field error and on a
 * failed attempt's `errorCode` — `WebhookTargetError`'s own list.
 */
export const WEBHOOK_URL_REFUSALS = [
  'invalid_url',
  'insecure_scheme',
  'forbidden_port',
  'forbidden_address',
  'dns_failed',
] as const;
export type WebhookUrlRefusal = (typeof WEBHOOK_URL_REFUSALS)[number];

const ids = <T extends z.ZodRawShape>(shape: T) => z.object(shape);

const Status = z.string().min(1).max(64);

/**
 * Each topic: how to find the business, and the fields it carries. The schemas
 * are **non-strict** readers of the event payload (a publisher may carry more)
 * and the projection keeps exactly the listed keys.
 */
export const WEBHOOK_TOPIC_RULES = {
  'business.updated': {
    description: 'The listing changed; `change` says which part.',
    reads: ids({ businessId: IdSchema, change: Status }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['change'],
  },
  'review.created': {
    description: 'Somebody reviewed the business for the first time.',
    reads: ids({
      reviewId: IdSchema,
      entityType: z.literal('business'),
      entityId: IdSchema,
      rating: z.number(),
      hasText: z.boolean(),
    }),
    businessIdOf: (payload: { entityId: string }) => payload.entityId,
    fields: ['reviewId', 'rating', 'hasText'],
  },
  'reservation.updated': {
    description: 'A reservation was held, confirmed, modified, seated, cancelled, …',
    reads: ids({
      reservationId: IdSchema,
      businessId: IdSchema,
      status: Status,
      change: Status,
      source: Status,
      partySize: z.int(),
    }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['reservationId', 'status', 'change', 'source', 'partySize'],
  },
  'waitlist.updated': {
    description: 'A walk-in waitlist party joined, was notified, seated, …',
    reads: ids({
      partyId: IdSchema,
      businessId: IdSchema,
      status: Status,
      change: Status,
      source: Status,
      partySize: z.int(),
    }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['partyId', 'status', 'change', 'source', 'partySize'],
  },
  'service_lead.updated': {
    description: 'A Request-a-Quote lead was delivered, quoted, won, …',
    reads: ids({
      leadId: IdSchema,
      projectId: IdSchema,
      businessId: IdSchema,
      source: Status,
      status: Status,
      change: Status,
    }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['leadId', 'projectId', 'source', 'status', 'change'],
  },
  'service_appointment.updated': {
    description: 'An appointment was requested or decided.',
    reads: ids({
      appointmentId: IdSchema,
      businessId: IdSchema,
      leadId: IdSchema.nullable(),
      status: Status,
    }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['appointmentId', 'leadId', 'status'],
  },
  'gift.redeemed': {
    description: 'A gift for one of the business’s products was redeemed.',
    reads: ids({ giftId: IdSchema, productId: IdSchema, businessId: IdSchema }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['giftId', 'productId'],
  },
  'gift.updated': {
    description: 'A gift was sent, refunded, expired, …',
    reads: ids({ giftId: IdSchema, productId: IdSchema, businessId: IdSchema, change: Status }),
    businessIdOf: (payload: { businessId: string }) => payload.businessId,
    fields: ['giftId', 'productId', 'change'],
  },
} as const satisfies Partial<
  Record<
    DomainEventName,
    {
      readonly description: string;
      readonly reads: z.ZodObject;
      // oxlint-disable-next-line typescript/no-explicit-any -- each rule narrows its own payload.
      readonly businessIdOf: (payload: any) => string;
      readonly fields: readonly string[];
    }
  >
>;

export type WebhookTopic = keyof typeof WEBHOOK_TOPIC_RULES;
export const WEBHOOK_TOPICS = Object.keys(WEBHOOK_TOPIC_RULES) as WebhookTopic[];
export const WebhookTopicSchema = z.enum(
  WEBHOOK_TOPICS as unknown as readonly [WebhookTopic, ...WebhookTopic[]],
);

export function isWebhookTopic(value: string): value is WebhookTopic {
  return Object.hasOwn(WEBHOOK_TOPIC_RULES, value);
}

/** What one domain event becomes, or `null` when it is not a webhook topic (or not about a business). */
export interface WebhookEvent {
  readonly topic: WebhookTopic;
  readonly businessId: string;
  readonly eventId: string;
  readonly occurredAt: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export function webhookEventOf(envelope: DomainEventEnvelope): WebhookEvent | null {
  if (!isWebhookTopic(envelope.name)) return null;
  const topic = envelope.name;
  const rule = WEBHOOK_TOPIC_RULES[topic];
  const parsed = rule.reads.safeParse(envelope.payload);
  if (!parsed.success) return null;
  const payload = parsed.data as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const field of rule.fields) data[field] = payload[field];
  return {
    topic,
    businessId: (rule.businessIdOf as (value: unknown) => string)(payload),
    eventId: envelope.id,
    occurredAt: envelope.occurredAt,
    data,
  };
}

/** The document a receiver gets. The body is these bytes, signed. */
export const WebhookPayloadSchema = z.strictObject({
  /** The delivery id — the same on every retry of this delivery. */
  id: IdSchema,
  /** The domain event's id: two endpoints hearing one event see one `eventId`. */
  eventId: IdSchema,
  topic: WebhookTopicSchema,
  occurredAt: IsoDateTimeSchema,
  businessId: IdSchema,
  data: z.record(z.string(), z.unknown()),
});
export type WebhookPayload = z.infer<typeof WebhookPayloadSchema>;

/**
 * The delay before attempt `attempt + 1`, having made `attempt` (≥ 1)
 * attempts, or `null` when the schedule is spent. Attempt 1 is immediate, so
 * a schedule of N delays allows N + 1 attempts.
 */
export function webhookRetryDelaySeconds(
  attempt: number,
  schedule: readonly number[],
): number | null {
  if (!Number.isInteger(attempt) || attempt < 1) return null;
  return schedule[attempt - 1] ?? null;
}

/* ------------------------------------------------------------------ wire */

export const WebhookEndpointSchema = z.strictObject({
  id: IdSchema,
  ownerType: z.enum(WEBHOOK_OWNER_TYPES),
  businessId: IdSchema.nullable(),
  /** P101b: an organization's feed; absent from an API that predates it. */
  organizationId: IdSchema.nullable().optional(),
  url: z.string(),
  description: z.string().nullable(),
  topics: z.array(WebhookTopicSchema),
  status: z.enum(WEBHOOK_ENDPOINT_STATUSES),
  /** The secret's first characters, so two can be told apart. Never the secret. */
  secretHint: z.string(),
  lastDeliveredAt: IsoDateTimeSchema.nullable(),
  lastFailedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

/** The create and rotate answer: the only time the secret is ever shown. */
export const WebhookEndpointWithSecretSchema = z.strictObject({
  endpoint: WebhookEndpointSchema,
  secret: z.string().startsWith(WEBHOOK_SECRET_PREFIX),
});
export type WebhookEndpointWithSecret = z.infer<typeof WebhookEndpointWithSecretSchema>;

export const WebhookDeliverySchema = z.strictObject({
  id: IdSchema,
  endpointId: IdSchema,
  eventId: IdSchema,
  topic: WebhookTopicSchema,
  status: z.enum(WEBHOOK_DELIVERY_STATUSES),
  attempts: z.int().min(0),
  nextAttemptAt: IsoDateTimeSchema.nullable(),
  lastStatusCode: z.int().nullable(),
  lastErrorCode: z.string().nullable(),
  deliveredAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;

/** `GET …/webhooks/:endpointId/deliveries` — newest first; `nextCursor` pages further back. */
export const WebhookDeliveryPageSchema = z.strictObject({
  items: z.array(WebhookDeliverySchema),
  nextCursor: z.string().nullable(),
});
export type WebhookDeliveryPage = z.infer<typeof WebhookDeliveryPageSchema>;

export const WebhookAttemptSchema = z.strictObject({
  attempt: z.int().min(1),
  attemptedAt: IsoDateTimeSchema,
  statusCode: z.int().nullable(),
  errorCode: z.string().nullable(),
  durationMs: z.int().min(0),
});
export type WebhookAttempt = z.infer<typeof WebhookAttemptSchema>;

export const WebhookDeliveryDetailSchema = z.strictObject({
  delivery: WebhookDeliverySchema,
  /** What was sent, so an integrator can compare it with what they received. */
  payload: WebhookPayloadSchema,
  attempts: z.array(WebhookAttemptSchema),
});
export type WebhookDeliveryDetail = z.infer<typeof WebhookDeliveryDetailSchema>;

/** `GET …/webhook-topics` — what an endpoint may hear, and the fields each topic carries. */
export const WebhookTopicViewSchema = z.strictObject({
  topic: WebhookTopicSchema,
  description: z.string(),
  fields: z.array(z.string()),
});
export type WebhookTopicView = z.infer<typeof WebhookTopicViewSchema>;
