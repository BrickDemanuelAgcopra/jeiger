/**
 * The list and page shapes the admin console parses P91a–c's routes with
 * (P91d · TASK-091d), and the tier transition table the service and the
 * console now share.
 *
 * Each schema is `.strict()` like the item schema it wraps, so a route that
 * starts answering an extra key fails the console's parse loudly rather than
 * drifting (P51) — which is what these assert, beside the happy shape.
 */

import { describe, expect, it } from 'vitest';

import {
  API_PLAN_STATUSES,
  API_PLAN_TRANSITIONS,
  ApiAbuseDetectionPageSchema,
  ApiApplicationPageSchema,
  ApiInvoicePageSchema,
  IntegrationErrorPageSchema,
  IntegrationProviderListSchema,
  WEBHOOK_TOPICS,
  WEBHOOK_TOPIC_RULES,
  WebhookDeliveryPageSchema,
  WebhookTopicViewSchema,
} from '../src/index.js';

const ID = '0d9c56bb-623d-4a5b-82bc-5b315b6733bf';
const AT = '2026-09-26T10:00:00.000Z';

describe('API_PLAN_TRANSITIONS', () => {
  it('covers every status and never returns a tier to draft', () => {
    expect(Object.keys(API_PLAN_TRANSITIONS).toSorted()).toEqual([...API_PLAN_STATUSES].toSorted());
    for (const status of API_PLAN_STATUSES) {
      expect(API_PLAN_TRANSITIONS[status]).not.toContain('draft');
      expect(API_PLAN_TRANSITIONS[status]).not.toContain(status);
    }
  });
});

describe('the {items, total} pages', () => {
  const application = {
    id: ID,
    ownerType: 'business',
    businessId: ID,
    networkId: null,
    name: 'Menu sync',
    description: null,
    status: 'active',
    suspendedReason: null,
    billingStatus: 'current',
    apiPlanId: ID,
    apiVersion: '1',
    createdAt: AT,
    updatedAt: AT,
  };
  const invoice = {
    id: ID,
    applicationId: ID,
    ownerType: 'business',
    businessId: ID,
    networkId: null,
    month: '2026-08',
    apiPlanId: ID,
    planPriceMinor: 2500,
    overageCalls: 4,
    overageAmountMinor: 4,
    amountMinor: 2504,
    currency: 'GBP',
    status: 'paid',
    attempts: 1,
    lastError: null,
    createdAt: AT,
    paidAt: AT,
  };
  const detection = {
    id: ID,
    applicationId: ID,
    ownerType: 'business',
    businessId: ID,
    networkId: null,
    day: '2026-09-25',
    kind: 'burst',
    observed: 3,
    threshold: 3,
    caseId: null,
    createdAt: AT,
  };

  it.each([
    ['applications', ApiApplicationPageSchema, application],
    ['invoices', ApiInvoicePageSchema, invoice],
    ['detections', ApiAbuseDetectionPageSchema, detection],
  ] as const)('parses a page of %s and refuses an extra key', (_name, schema, item) => {
    expect(schema.safeParse({ items: [item], total: 1 }).success).toBe(true);
    expect(schema.safeParse({ items: [item], total: 1, offset: 0 }).success).toBe(false);
    expect(schema.safeParse({ items: [{ ...item, secret: 'x' }], total: 1 }).success).toBe(false);
  });
});

describe('the cursor pages', () => {
  it('parses an error page, and a null cursor at the end', () => {
    const page = {
      items: [
        {
          id: '42',
          provider: 'email.sendgrid',
          kind: 'email',
          operation: 'send',
          code: 'http_503',
          occurredAt: AT,
        },
      ],
      nextCursor: null,
    };
    expect(IntegrationErrorPageSchema.safeParse(page).success).toBe(true);
    expect(IntegrationErrorPageSchema.safeParse({ ...page, total: 1 }).success).toBe(false);
  });

  it('parses a delivery page', () => {
    const page = {
      items: [
        {
          id: ID,
          endpointId: ID,
          eventId: ID,
          topic: WEBHOOK_TOPICS[0],
          status: 'failed',
          attempts: 9,
          nextAttemptAt: null,
          lastStatusCode: 500,
          lastErrorCode: 'http_500',
          deliveredAt: null,
          createdAt: AT,
        },
      ],
      nextCursor: `1790000000000.${ID}`,
    };
    expect(WebhookDeliveryPageSchema.safeParse(page).success).toBe(true);
  });
});

describe('the lists', () => {
  it('parses a provider list and refuses a provider that carries a secret', () => {
    const provider = {
      key: 'email.brevo',
      kind: 'email',
      name: 'brevo',
      label: 'Brevo',
      secretSource: 'environment',
      secretEnv: ['BREVO_API_KEY'],
      failover: true,
      enabled: true,
      priority: 2,
      rateLimitPerMinute: null,
      settings: {},
      configured: false,
      hasCredential: false,
      updatedAt: null,
    };
    expect(IntegrationProviderListSchema.safeParse([provider]).success).toBe(true);
    expect(
      IntegrationProviderListSchema.safeParse([{ ...provider, credential: 'sk_live' }]).success,
    ).toBe(false);
  });

  it('parses every topic as the webhook-topics route projects it', () => {
    for (const topic of WEBHOOK_TOPICS) {
      const view = {
        topic,
        description: WEBHOOK_TOPIC_RULES[topic].description,
        fields: [...WEBHOOK_TOPIC_RULES[topic].fields],
      };
      expect(WebhookTopicViewSchema.safeParse(view).success, topic).toBe(true);
    }
    expect(
      WebhookTopicViewSchema.safeParse({ topic: 'user.created', description: '', fields: [] })
        .success,
    ).toBe(false);
  });
});
