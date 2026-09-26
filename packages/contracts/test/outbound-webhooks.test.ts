/**
 * Outbound webhooks' pure rules (P91c · `INT-1`; ADR-120): every topic is a
 * catalogued domain event about a business, the projection carries exactly its
 * listed fields and never a person, the retry schedule, and the signature both
 * ways — including that the CMS signature it was lifted from still agrees.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DOMAIN_EVENT_NAMES,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
  WEBHOOK_TOPICS,
  WEBHOOK_TOPIC_RULES,
  WebhookPayloadSchema,
  webhookEventOf,
  webhookRetryDelaySeconds,
  type DomainEventEnvelope,
} from '../src/index.js';
import { signCmsRevalidation, verifyCmsRevalidation } from '../src/cms-crypto.js';
import { signWebhookPayload, verifyWebhookSignature } from '../src/webhook-crypto.js';

const BUSINESS = '0b0b0b0b-0000-4000-8000-000000000001';
const USER = '0c0c0c0c-0000-4000-8000-000000000002';
const ID = '0d0d0d0d-0000-4000-8000-000000000003';
const OTHER = '0e0e0e0e-0000-4000-8000-000000000004';

function envelope(name: string, payload: unknown): DomainEventEnvelope {
  return {
    id: '0f0f0f0f-0000-4000-8000-000000000005',
    version: 1,
    occurredAt: '2026-09-26T10:00:00.000Z',
    actor: { type: 'system' },
    subject: { type: 'business', id: BUSINESS },
    name: name as DomainEventEnvelope['name'],
    payload,
  };
}

/** A payload each publisher really sends (the announcers' shapes), user id and all. */
const SAMPLES: Record<string, Record<string, unknown>> = {
  'business.updated': { businessId: BUSINESS, change: 'hours' },
  'review.created': {
    reviewId: ID,
    entityType: 'business',
    entityId: BUSINESS,
    rating: 4,
    hasText: true,
  },
  'reservation.updated': {
    reservationId: ID,
    businessId: BUSINESS,
    userId: USER,
    status: 'confirmed',
    change: 'confirmed',
    source: 'online',
    partySize: 4,
  },
  'waitlist.updated': {
    partyId: ID,
    businessId: BUSINESS,
    userId: USER,
    status: 'waiting',
    change: 'joined',
    source: 'walk_in',
    partySize: 2,
  },
  'service_lead.updated': {
    leadId: ID,
    projectId: OTHER,
    businessId: BUSINESS,
    source: 'direct',
    status: 'quoted',
    change: 'quoted',
  },
  'service_appointment.updated': {
    appointmentId: ID,
    businessId: BUSINESS,
    userId: USER,
    leadId: null,
    status: 'requested',
  },
  'gift.redeemed': { giftId: ID, productId: OTHER, businessId: BUSINESS },
  'gift.updated': {
    giftId: ID,
    productId: OTHER,
    businessId: BUSINESS,
    change: 'sent',
    fromWishlist: true,
  },
};

describe('the topic catalogue', () => {
  it('names only catalogued domain events', () => {
    for (const topic of WEBHOOK_TOPICS) expect(DOMAIN_EVENT_NAMES).toContain(topic);
  });

  it('has a real sample for every topic (so the next assertions cover all of them)', () => {
    expect(Object.keys(SAMPLES).toSorted()).toEqual([...WEBHOOK_TOPICS].toSorted());
  });

  it('projects each sample onto exactly its listed fields, with the business', () => {
    for (const topic of WEBHOOK_TOPICS) {
      const event = webhookEventOf(envelope(topic, SAMPLES[topic]));
      expect(event, topic).not.toBeNull();
      expect(event?.businessId).toBe(BUSINESS);
      expect(Object.keys(event?.data ?? {}).toSorted()).toEqual(
        [...WEBHOOK_TOPIC_RULES[topic].fields].toSorted(),
      );
      const payload = WebhookPayloadSchema.parse({
        id: ID,
        eventId: event?.eventId,
        topic,
        occurredAt: event?.occurredAt,
        businessId: event?.businessId,
        data: event?.data,
      });
      expect(payload.topic).toBe(topic);
    }
  });

  it('never carries a user id, whatever a publisher adds', () => {
    for (const topic of WEBHOOK_TOPICS) {
      expect(WEBHOOK_TOPIC_RULES[topic].fields).not.toContain('userId');
      const event = webhookEventOf(
        envelope(topic, { ...SAMPLES[topic], userId: USER, email: 'guest@example.com' }),
      );
      expect(JSON.stringify(event)).not.toContain(USER);
      expect(JSON.stringify(event)).not.toContain('guest@example.com');
    }
  });

  it('ignores an event that is not a topic, is malformed, or is not about a business', () => {
    expect(webhookEventOf(envelope('match.created', { matchId: ID }))).toBeNull();
    expect(webhookEventOf(envelope('reservation.updated', { reservationId: ID }))).toBeNull();
    expect(
      webhookEventOf(
        envelope('review.created', { ...SAMPLES['review.created'], entityType: 'product' }),
      ),
    ).toBeNull();
  });
});

describe('webhookRetryDelaySeconds', () => {
  const schedule = [60, 300, 1_800];

  it('waits each scheduled delay after each failed attempt, then stops', () => {
    expect(webhookRetryDelaySeconds(1, schedule)).toBe(60);
    expect(webhookRetryDelaySeconds(2, schedule)).toBe(300);
    expect(webhookRetryDelaySeconds(3, schedule)).toBe(1_800);
    expect(webhookRetryDelaySeconds(4, schedule)).toBeNull();
    expect(webhookRetryDelaySeconds(1, [])).toBeNull();
    expect(webhookRetryDelaySeconds(0, schedule)).toBeNull();
  });

  it('allows exactly schedule.length + 1 attempts', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 10, max: 1_000 }), { maxLength: 12 }), (delays) => {
        let attempts = 1;
        while (webhookRetryDelaySeconds(attempts, delays) !== null) attempts += 1;
        expect(attempts).toBe(delays.length + 1);
      }),
    );
  });
});

describe('the webhook signature', () => {
  const secret = 'whsec_test-secret-that-is-long-enough';
  const body = '{"id":"x"}';
  const now = new Date('2026-09-26T10:00:00.000Z');

  it('verifies what it signed, within the tolerance, and nothing else', () => {
    const header = signWebhookPayload(secret, body, now);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/u);
    expect(verifyWebhookSignature(secret, body, header, now)).toBe(true);
    const edge = new Date(now.getTime() + WEBHOOK_SIGNATURE_TOLERANCE_SECONDS * 1_000);
    expect(verifyWebhookSignature(secret, body, header, edge)).toBe(true);
    expect(verifyWebhookSignature(secret, body, header, new Date(edge.getTime() + 1_000))).toBe(
      false,
    );
    expect(verifyWebhookSignature(secret, `${body} `, header, now)).toBe(false);
    expect(verifyWebhookSignature('whsec_other', body, header, now)).toBe(false);
    for (const bad of [null, undefined, '', 't=1', 'v1=00', 't=x,v1=zz']) {
      expect(verifyWebhookSignature(secret, body, bad, now)).toBe(false);
    }
  });

  it('is the CMS signature’s shape, so the two cannot drift', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string(), (key, text) => {
        expect(signWebhookPayload(key, text, now)).toBe(signCmsRevalidation(key, text, now));
        expect(verifyCmsRevalidation(key, text, signWebhookPayload(key, text, now), now)).toBe(
          true,
        );
      }),
    );
  });
});
