import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DOMAIN_EVENT_NAMES,
  DomainEventEnvelopeSchema,
  DomainEventNameSchema,
  domainEvent,
} from '../src/domain-events.js';

const base = {
  id: '9d2f2c5a-8f27-4b1f-9a8c-1c5f9f0a2f31',
  occurredAt: '2026-09-06T12:00:00Z',
  actor: { type: 'user', id: 'c0ffee00-0000-4000-8000-000000000001' },
  subject: { type: 'event', id: 'a1a1a1a1-1111-4111-8111-111111111111' },
};

describe('DOMAIN_EVENT_NAMES', () => {
  it('contains no duplicates', () => {
    expect(new Set(DOMAIN_EVENT_NAMES).size).toBe(DOMAIN_EVENT_NAMES.length);
  });

  it('includes the CDC events the indexer subscribes to (PDD §11)', () => {
    for (const name of [
      'business.updated',
      'product.updated',
      'profile.updated',
      'event.published',
    ]) {
      expect(DOMAIN_EVENT_NAMES).toContain(name);
    }
  });

  it('rejects a name outside the union', () => {
    expect(DomainEventNameSchema.safeParse('event.deleted').success).toBe(false);
  });
});

describe('DomainEventEnvelopeSchema', () => {
  it('defaults the version to 1', () => {
    const parsed = DomainEventEnvelopeSchema.parse({
      ...base,
      name: 'event.confirmed',
      payload: { eventId: base.subject.id },
    });
    expect(parsed.version).toBe(1);
  });

  it('accepts a system actor with no id — a forfeit resolved by the delayed job', () => {
    const parsed = DomainEventEnvelopeSchema.parse({
      ...base,
      actor: { type: 'system' },
      name: 'rps.result',
      payload: { winnerId: null },
    });
    expect(parsed.actor.id).toBeUndefined();
  });

  it('requires an offset on occurredAt', () => {
    const parsed = DomainEventEnvelopeSchema.safeParse({
      ...base,
      occurredAt: '2026-09-06T12:00:00',
      name: 'event.confirmed',
      payload: {},
    });
    expect(parsed.success).toBe(false);
  });

  it('accepts a natural key as the subject id — flag.updated is about a flag key', () => {
    const parsed = DomainEventEnvelopeSchema.safeParse({
      ...base,
      name: 'flag.updated',
      subject: { type: 'feature_flag', id: 'masonry_home_v2' },
      payload: { key: 'masonry_home_v2', state: 'rollout' },
    });
    expect(parsed.success).toBe(true);
  });

  it('still rejects a subject id that would not survive a stream field', () => {
    const parsed = DomainEventEnvelopeSchema.safeParse({
      ...base,
      name: 'flag.updated',
      subject: { type: 'feature_flag', id: 'masonry home v2' },
      payload: {},
    });
    expect(parsed.success).toBe(false);
  });

  it('is strict — an unrecognised envelope field is rejected', () => {
    const parsed = DomainEventEnvelopeSchema.safeParse({
      ...base,
      name: 'event.confirmed',
      payload: {},
      retryCount: 2,
    });
    expect(parsed.success).toBe(false);
  });
});

describe('domainEvent', () => {
  const RpsResult = domainEvent(
    'rps.result',
    z.object({ gameId: z.uuid(), winnerId: z.uuid().nullable() }).strict(),
  );

  it('pins the name and validates the payload', () => {
    const event = RpsResult.parse({
      ...base,
      name: 'rps.result',
      payload: { gameId: base.subject.id, winnerId: null },
    });
    expect(event.name).toBe('rps.result');
    expect(event.payload.winnerId).toBeNull();
  });

  it('rejects an envelope carrying a different event name', () => {
    const parsed = RpsResult.safeParse({
      ...base,
      name: 'event.confirmed',
      payload: { gameId: base.subject.id, winnerId: null },
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects a payload that does not match the event', () => {
    const parsed = RpsResult.safeParse({
      ...base,
      name: 'rps.result',
      payload: { gameId: 'nope' },
    });
    expect(parsed.success).toBe(false);
  });
});
