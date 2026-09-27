/**
 * The three questions a campaign asks of the modules that own its subject
 * (`AdSubjectsService`), what the ads module hears (`AdsEventListener`), and
 * the status every refusal maps to (`mapAdsError`).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import {
  AdSubjectsService,
  keyOf,
} from '../../../src/modules/ads/campaigns/ad-subjects.service.js';
import { AdsEventListener } from '../../../src/modules/ads/ads.listener.js';
import { AdsRejectedError, answer, mapAdsError } from '../../../src/modules/ads/ads.errors.js';
import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdBillingRejectedError } from '../../../src/modules/commerce/ad-billing/ad-billing.port.js';
import type { EventBookingFacts } from '../../../src/modules/event/bookings/event-bookings.port.js';
import { FakeAdsRedis, fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '11111111-1111-4111-8111-111111111119';
const USER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const EVENT = '44444444-4444-4444-8444-444444444444';
const IMAGE = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-05-01T12:00:00Z');

function facts(over: Partial<EventBookingFacts> = {}): EventBookingFacts {
  return {
    eventId: EVENT,
    type: 'meetup',
    status: 'published',
    state: 'Confirmed',
    title: 'Walk',
    organizerUserId: USER,
    venueBusinessId: BUSINESS,
    startsAt: new Date('2026-05-02T12:00:00Z'),
    durationMin: 60,
    timezone: 'Europe/London',
    partySize: 1,
    themeProductIds: [],
    ...over,
  };
}

async function refusal(work: Promise<unknown>): Promise<AdsRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AdsRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('AdSubjectsService', () => {
  let businesses: {
    get: ReturnType<typeof vi.fn>;
    configContext: ReturnType<typeof vi.fn>;
  };
  let hours: { timezoneOf: ReturnType<typeof vi.fn> };
  let products: { get: ReturnType<typeof vi.fn>; getPublic: ReturnType<typeof vi.fn> };
  let media: { mediaIdsFor: ReturnType<typeof vi.fn> };
  let events: { factsFor: ReturnType<typeof vi.fn> };
  let service: AdSubjectsService;

  beforeEach(() => {
    businesses = {
      get: vi.fn(async (id: string) => {
        if (id !== BUSINESS) throw new Error('missing');
        return { id: BUSINESS, status: 'published', locationId: 'loc-1' };
      }),
      configContext: vi.fn(async () => ({ region: 'GB' })),
    };
    hours = { timezoneOf: vi.fn(async () => 'Europe/London') };
    products = {
      get: vi.fn(async (id: string) => {
        if (id !== PRODUCT) throw new Error('missing');
        return { id: PRODUCT, businessId: BUSINESS };
      }),
      getPublic: vi.fn(async (id: string) => {
        if (id !== PRODUCT) throw new Error('missing');
        return { id: PRODUCT };
      }),
    };
    media = { mediaIdsFor: vi.fn(async () => [] as string[]) };
    events = { factsFor: vi.fn(async (id: string) => (id === EVENT ? facts() : undefined)) };
    service = new AdSubjectsService(
      businesses as never,
      hours as never,
      products as never,
      media as never,
      events as never,
    );
  });

  describe('assertOwned', () => {
    it('accepts the business’s own listing, product and venue event', async () => {
      await service.assertOwned(BUSINESS, { type: 'business', id: BUSINESS });
      await service.assertOwned(BUSINESS, { type: 'product', id: PRODUCT });
      await service.assertOwned(BUSINESS, { type: 'event', id: EVENT });
    });

    it('is a 404 for a subject that does not exist, of every type', async () => {
      for (const subject of [
        { type: 'business', id: OTHER },
        { type: 'product', id: OTHER },
        { type: 'event', id: OTHER },
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop
        expect((await refusal(service.assertOwned(BUSINESS, subject))).reason).toBe('not_found');
      }
    });

    it('refuses somebody else’s subject, worded for events and for the rest', async () => {
      const product = await refusal(service.assertOwned(OTHER, { type: 'product', id: PRODUCT }));
      expect(product.reason).toBe('subject_not_owned');
      expect(product.message).toContain('listing and products');

      const event = await refusal(service.assertOwned(OTHER, { type: 'event', id: EVENT }));
      expect(event.message).toContain('own venue');
    });

    it('refuses an event with no venue business to anybody', async () => {
      events.factsFor.mockResolvedValue(facts({ venueBusinessId: null }));
      expect(
        (await refusal(service.assertOwned(BUSINESS, { type: 'event', id: EVENT }))).reason,
      ).toBe('subject_not_owned');
    });
  });

  describe('assertOrganizerOwned', () => {
    it('answers the facts for the organizer', async () => {
      expect((await service.assertOrganizerOwned(USER, EVENT)).eventId).toBe(EVENT);
    });

    it('refuses an unknown event, somebody else’s, and an official one', async () => {
      expect((await refusal(service.assertOrganizerOwned(USER, OTHER))).reason).toBe('not_found');
      expect((await refusal(service.assertOrganizerOwned(OTHER, EVENT))).reason).toBe(
        'subject_not_owned',
      );
      events.factsFor.mockResolvedValue(facts({ type: 'community' }));
      expect((await refusal(service.assertOrganizerOwned(USER, EVENT))).message).toContain(
        'official',
      );
    });
  });

  describe('assertImage', () => {
    it('accepts no image without asking', async () => {
      await service.assertImage(BUSINESS, { type: 'business', id: BUSINESS }, null);
      expect(media.mediaIdsFor).not.toHaveBeenCalled();
    });

    it('accepts a gallery picture, or the promoted product’s', async () => {
      media.mediaIdsFor.mockImplementation(async (ownerType: string) =>
        ownerType === 'business' ? [IMAGE] : [],
      );
      await service.assertImage(BUSINESS, { type: 'business', id: BUSINESS }, IMAGE);
      media.mediaIdsFor.mockImplementation(async (ownerType: string) =>
        ownerType === 'product' ? [IMAGE] : [],
      );
      await service.assertImage(BUSINESS, { type: 'product', id: PRODUCT }, IMAGE);
      expect(media.mediaIdsFor).toHaveBeenCalledWith('product', PRODUCT, 'image');
    });

    it('refuses a picture from anywhere else', async () => {
      expect(
        (await refusal(service.assertImage(BUSINESS, { type: 'event', id: EVENT }, IMAGE))).reason,
      ).toBe('image_not_owned');
    });
  });

  describe('placeOf', () => {
    it('answers the region and zone', async () => {
      expect(await service.placeOf(BUSINESS)).toEqual({ region: 'GB', timezone: 'Europe/London' });
    });

    it('falls back to UTC and no region when neither can be read', async () => {
      businesses.configContext.mockResolvedValue({});
      hours.timezoneOf.mockRejectedValue(new Error('down'));
      expect(await service.placeOf(BUSINESS)).toEqual({ region: null, timezone: 'UTC' });
      hours.timezoneOf.mockResolvedValue(null);
      expect((await service.placeOf(BUSINESS)).timezone).toBe('UTC');
    });
  });

  describe('liveSubjects', () => {
    it('answers only what is live now, once per subject', async () => {
      const live = await service.liveSubjects(
        [
          { type: 'business', id: BUSINESS },
          { type: 'business', id: BUSINESS },
          { type: 'business', id: OTHER },
          { type: 'product', id: PRODUCT },
          { type: 'product', id: OTHER },
          { type: 'event', id: EVENT },
          { type: 'event', id: OTHER },
        ],
        NOW,
      );
      expect([...live].toSorted()).toEqual(
        [`business:${BUSINESS}`, `event:${EVENT}`, `product:${PRODUCT}`].toSorted(),
      );
      expect(businesses.get).toHaveBeenCalledTimes(2);
    });

    it('hides an unpublished listing, a past or draft event, and keeps an undated one', async () => {
      businesses.get.mockResolvedValue({ id: BUSINESS, status: 'draft' });
      expect((await service.liveSubjects([{ type: 'business', id: BUSINESS }], NOW)).size).toBe(0);

      events.factsFor.mockResolvedValue(facts({ startsAt: new Date('2026-04-01T00:00:00Z') }));
      expect((await service.liveSubjects([{ type: 'event', id: EVENT }], NOW)).size).toBe(0);
      events.factsFor.mockResolvedValue(facts({ status: 'draft' }));
      expect((await service.liveSubjects([{ type: 'event', id: EVENT }], NOW)).size).toBe(0);
      events.factsFor.mockResolvedValue(facts({ startsAt: null }));
      expect((await service.liveSubjects([{ type: 'event', id: EVENT }], NOW)).size).toBe(1);
    });

    it('does not serve a subject whose owner cannot be asked, whatever it threw', async () => {
      events.factsFor.mockRejectedValueOnce(new Error('down'));
      expect((await service.liveSubjects([{ type: 'event', id: EVENT }], NOW)).size).toBe(0);
      events.factsFor.mockRejectedValueOnce('a string');
      expect((await service.liveSubjects([{ type: 'event', id: EVENT }], NOW)).size).toBe(0);
    });
  });

  it('keys a subject by type and id', () => {
    expect(keyOf({ type: 'product', id: PRODUCT })).toBe(`product:${PRODUCT}`);
  });
});

/* ------------------------------------------------------------------ listener */

function envelope(
  name: DomainEventEnvelope['name'],
  payload: unknown,
  actor: DomainEventEnvelope['actor'] = { type: 'user', id: USER },
): DomainEventEnvelope {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    version: 1,
    occurredAt: NOW.toISOString(),
    actor,
    subject: { type: 'x', id: EVENT },
    name,
    payload,
  };
}

describe('AdsEventListener', () => {
  const CAMPAIGN = '66666666-6666-4666-8666-666666666666';
  let invoices: { settled: ReturnType<typeof vi.fn> };
  let promotions: { paymentSettled: ReturnType<typeof vi.fn> };
  let redis: FakeAdsRedis;
  let counters: { client: FakeAdsRedis; attributed: ReturnType<typeof vi.fn> };
  let listener: AdsEventListener;

  const memo = JSON.stringify({
    campaignId: CAMPAIGN,
    placement: 'search',
    day: '2026-05-01',
    month: '2026-05',
  });

  beforeEach(() => {
    invoices = { settled: vi.fn(async () => undefined) };
    promotions = { paymentSettled: vi.fn(async () => undefined) };
    redis = new FakeAdsRedis();
    counters = { client: redis, attributed: vi.fn(async () => undefined) };
    listener = new AdsEventListener(
      invoices as never,
      promotions as never,
      counters as never,
      fakeConfig({ 'ads.attribution_window_hours': 2 }) as never,
    );
  });

  describe('onPayment', () => {
    it('routes an invoice charge and a promotion payment', async () => {
      await listener.onPayment(
        envelope('ad.payment.updated', {
          transactionId: 'tx',
          type: 'ad_spend',
          status: 'succeeded',
          reference: 'inv',
        }),
      );
      expect(invoices.settled).toHaveBeenCalledWith('inv', 'succeeded', 'tx');
      await listener.onPayment(
        envelope('ad.payment.updated', {
          transactionId: 'tx',
          type: 'boost',
          status: 'failed',
          reference: 'c',
        }),
      );
      expect(promotions.paymentSettled).toHaveBeenCalledWith('tx', 'failed');
    });

    it('ignores another type and a malformed payload', async () => {
      await listener.onPayment(
        envelope('ad.payment.updated', {
          transactionId: 'tx',
          type: 'gift',
          status: 'succeeded',
          reference: 'r',
        }),
      );
      await listener.onPayment(envelope('ad.payment.updated', { transactionId: 1 }));
      await listener.onPayment(envelope('ad.payment.updated', null));
      await listener.onPayment(envelope('ad.payment.updated', { transactionId: 'tx' }));
      await listener.onPayment(
        envelope('ad.payment.updated', { transactionId: 'tx', reference: 'r' }),
      );
      expect(invoices.settled).not.toHaveBeenCalled();
      expect(promotions.paymentSettled).not.toHaveBeenCalled();
    });

    it('rethrows a failed settlement', async () => {
      invoices.settled.mockRejectedValue(new Error('db'));
      await expect(
        listener.onPayment(
          envelope('ad.payment.updated', {
            transactionId: 'tx',
            type: 'ad_spend',
            status: 'succeeded',
            reference: 'inv',
          }),
        ),
      ).rejects.toThrow('db');
    });
  });

  describe('onConversation', () => {
    const lead = { change: 'created', kind: 'user_business', businessId: BUSINESS };

    it('credits a lead once per person, campaign and day', async () => {
      await redis.set(adKeys.attributionBusiness(USER, BUSINESS), memo, 'EX', 60);
      await listener.onConversation(envelope('conversation.updated', lead));
      await listener.onConversation(envelope('conversation.updated', lead));
      expect(counters.attributed).toHaveBeenCalledTimes(1);
      expect(counters.attributed).toHaveBeenCalledWith(
        'lead',
        { id: CAMPAIGN, day: '2026-05-01', month: '2026-05' },
        'search',
      );
      expect(redis.ttls.get(adKeys.attributed('lead', USER, CAMPAIGN, '2026-05-01'))).toBe(7200);
    });

    it('credits nothing without a click to credit', async () => {
      await listener.onConversation(envelope('conversation.updated', lead));
      expect(counters.attributed).not.toHaveBeenCalled();
    });

    it('ignores anything that is not a new user↔business thread from a person', async () => {
      await redis.set(adKeys.attributionBusiness(USER, BUSINESS), memo, 'EX', 60);
      await listener.onConversation(
        envelope('conversation.updated', { ...lead, change: 'archived' }),
      );
      await listener.onConversation(envelope('conversation.updated', { ...lead, kind: 'match' }));
      await listener.onConversation(
        envelope('conversation.updated', { ...lead, businessId: null }),
      );
      await listener.onConversation(envelope('conversation.updated', lead, { type: 'system' }));
      await listener.onConversation(envelope('conversation.updated', null));
      expect(counters.attributed).not.toHaveBeenCalled();
    });

    it('logs rather than rethrows when attribution fails', async () => {
      await redis.set(adKeys.attributionBusiness(USER, BUSINESS), 'not json', 'EX', 60);
      await expect(
        listener.onConversation(envelope('conversation.updated', lead)),
      ).resolves.toBeUndefined();
      vi.spyOn(redis, 'get').mockRejectedValueOnce('a string');
      await expect(
        listener.onConversation(envelope('conversation.updated', lead)),
      ).resolves.toBeUndefined();
    });
  });

  describe('onRsvp', () => {
    it('credits a conversion on a promoted event when somebody is going', async () => {
      await redis.set(adKeys.attributionSubject(USER, 'event', EVENT), memo, 'EX', 60);
      await listener.onRsvp(
        envelope('rsvp.updated', { eventId: EVENT, userId: USER, status: 'going' }),
      );
      expect(counters.attributed).toHaveBeenCalledWith('conversion', expect.anything(), 'search');
    });

    it('ignores any other answer and a malformed payload', async () => {
      await redis.set(adKeys.attributionSubject(USER, 'event', EVENT), memo, 'EX', 60);
      await listener.onRsvp(
        envelope('rsvp.updated', { eventId: EVENT, userId: USER, status: 'not_going' }),
      );
      await listener.onRsvp(
        envelope('rsvp.updated', { eventId: 1, userId: USER, status: 'going' }),
      );
      await listener.onRsvp(envelope('rsvp.updated', { eventId: EVENT, status: 'going' }));
      await listener.onRsvp(envelope('rsvp.updated', undefined));
      expect(counters.attributed).not.toHaveBeenCalled();
    });
  });
});

/* -------------------------------------------------------------------- errors */

describe('mapAdsError', () => {
  it('maps every billing refusal', () => {
    expect(mapAdsError(new AdBillingRejectedError('not_configured', 'x'))).toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(mapAdsError(new AdBillingRejectedError('unknown_method', 'x'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(mapAdsError(new AdBillingRejectedError('payments_frozen', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps each reason family to its status and keeps the details', () => {
    const cases = [
      ['not_found', NotFoundException],
      ['not_sold_here', NotFoundException],
      ['boost_unavailable', NotFoundException],
      ['subject_not_owned', ForbiddenException],
      ['image_not_owned', ForbiddenException],
      ['billing_member_not_allowed', ForbiddenException],
      ['placement_not_sold', BadRequestException],
      ['bid_below_floor', BadRequestException],
      ['budget_out_of_range', BadRequestException],
      ['invalid_quality', BadRequestException],
      ['subject_not_live', BadRequestException],
      ['unconfigured', ServiceUnavailableException],
      ['invalid_transition', ConflictException],
    ] as const;
    for (const [reason, type] of cases) {
      const mapped = mapAdsError(new AdsRejectedError(reason, 'm', { floor: 5 }));
      expect(mapped, reason).toBeInstanceOf(type);
      expect((mapped as { getResponse(): unknown }).getResponse()).toMatchObject({
        reason,
        floor: 5,
      });
    }
    const payment = mapAdsError(new AdsRejectedError('no_billing', 'm')) as {
      getStatus(): number;
    };
    expect(payment.getStatus()).toBe(HttpStatus.PAYMENT_REQUIRED);
  });

  it('passes anything else through, and answer() maps what a handler throws', async () => {
    const other = new Error('boom');
    expect(mapAdsError(other)).toBe(other);
    await expect(answer(async () => 1)).resolves.toBe(1);
    await expect(
      answer(async () => {
        throw new AdsRejectedError('not_found', 'gone');
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
