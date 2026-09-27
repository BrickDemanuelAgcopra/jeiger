/**
 * `TicketCatalogueService` — the organizer's tiers and promo codes, beyond
 * `tickets.test.ts`: who may read and write them, what a deleted or foreign
 * row answers, and the audit rows every write leaves.
 */

import { describe, expect, it, vi } from 'vitest';
import type { TicketPromoInput, TicketTierInput } from '@jeiger/contracts';

import {
  TICKET_AUDIT_ACTIONS,
  TicketCatalogueService,
} from '../../../src/modules/rsvp/tickets/ticket-catalogue.service.js';
import type { EventRsvpFacts } from '../../../src/modules/event/rsvps/event-rsvps.port.js';
import type { RsvpActor } from '../../../src/modules/rsvp/rsvp.types.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000e001';
const OTHER_EVENT = 'eeeeeeee-0000-4000-8000-00000000e002';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000e001';
const TIER = 'cccccccc-0000-4000-8000-00000000e001';
const PROMO = 'dddddddd-0000-4000-8000-00000000e001';
const NOW = new Date('2026-09-20T12:00:00.000Z');
const LATER = '2026-09-30T12:00:00.000Z';

function facts(overrides: Partial<EventRsvpFacts> = {}): EventRsvpFacts {
  return {
    eventId: EVENT,
    type: 'standard',
    status: 'published',
    groupId: null,
    organizerUserId: ORGANIZER,
    title: 'A paid evening',
    startsAt: NOW,
    durationMin: 120,
    timezone: 'Europe/London',
    cancelReason: null,
    isPaid: true,
    currency: 'GBP',
    ...overrides,
  };
}

const ACTOR: RsvpActor = { userId: ORGANIZER, entitlement: { userId: ORGANIZER }, flags: {} };

function tierRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TIER,
    eventId: EVENT,
    name: 'Standard',
    description: null,
    currency: 'GBP',
    priceMinor: '2500',
    earlyBirdPriceMinor: null,
    earlyBirdUntil: null,
    quantity: 100,
    maxPerOrder: 10,
    salesStartAt: null,
    salesEndAt: null,
    position: 0,
    status: 'on_sale',
    createdBy: ORGANIZER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function promoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROMO,
    eventId: EVENT,
    code: 'SPRING',
    kind: 'pct',
    value: 1000,
    maxRedemptions: null,
    maxPerUser: 1,
    redeemedCount: 0,
    startsAt: null,
    expiresAt: null,
    tierIds: [],
    active: true,
    createdBy: ORGANIZER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const TIER_INPUT: TicketTierInput = {
  name: 'Standard',
  description: 'Entry',
  priceMinor: 2_500,
  earlyBirdPriceMinor: 2_000,
  earlyBirdUntil: LATER,
  quantity: 50,
  maxPerOrder: 4,
  salesStartAt: NOW.toISOString(),
  salesEndAt: LATER,
  position: 1,
  status: 'on_sale',
};

const PROMO_INPUT: TicketPromoInput = {
  code: 'spring',
  kind: 'pct',
  value: 1_000,
  maxRedemptions: 10,
  maxPerUser: 1,
  startsAt: NOW.toISOString(),
  expiresAt: LATER,
  tierIds: [TIER],
  active: true,
};

function harness(
  options: {
    role?: 'editor' | 'viewer' | null;
    facts?: EventRsvpFacts | undefined;
    tier?: Record<string, unknown> | null;
    promo?: Record<string, unknown> | null;
    sold?: number;
    promoCount?: number;
    takenCode?: boolean;
    limits?: unknown;
  } = {},
) {
  const tier = options.tier === undefined ? tierRow() : options.tier;
  const promo = options.promo === undefined ? promoRow() : options.promo;
  const store = {
    listTiers: vi.fn(async () => (tier === null ? [] : [tier])),
    countTiers: vi.fn(async () => 0),
    findTier: vi.fn(async () => tier),
    insertTier: vi.fn(async (row: Record<string, unknown>) => ({ ...tierRow(), ...row })),
    patchTier: vi.fn(async () => undefined),
    deleteTier: vi.fn(async () => undefined),
    tierSold: vi.fn(async () => new Map([[TIER, options.sold ?? 0]])),
    listPromos: vi.fn(async () => (promo === null ? [] : [promo])),
    countPromos: vi.fn(async () => options.promoCount ?? 0),
    findPromo: vi.fn(async () => promo),
    findPromoByCode: vi.fn(async () => (options.takenCode === true ? promoRow() : null)),
    insertPromo: vi.fn(async (row: Record<string, unknown>) => ({ ...promoRow(), ...row })),
    patchPromo: vi.fn(async () => undefined),
    deletePromo: vi.fn(async () => undefined),
  };
  const events = {
    factsFor: vi.fn(async () => ('facts' in options ? options.facts : facts())),
    visibleTo: vi.fn(async () => ('facts' in options ? options.facts : facts())),
    roleOf: vi.fn(async () => (options.role === undefined ? 'editor' : options.role)),
  };
  const payouts = {
    payableAccount: vi.fn(async () => ({ stripeAccountId: 'acct_1' })),
  };
  const config = {
    get: vi.fn(async (key: string) => {
      if (key === 'ticket.max_tiers_per_event') return 5;
      if (key === 'ticket.max_promo_codes_per_event') return 3;
      if (key === 'ticket.price_limits') return options.limits;
      return undefined;
    }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new TicketCatalogueService(
    store as never,
    events as never,
    payouts as never,
    config as never,
    audit as never,
  );
  return { service, store, events, payouts, audit };
}

describe('reading the catalogue', () => {
  it('refuses an event the viewer cannot see, or does not edit', async () => {
    await expect(harness({ facts: undefined }).service.publicTiers(null, EVENT)).rejects.toThrow();
    await expect(harness({ role: 'viewer' }).service.tiers(ACTOR, EVENT)).rejects.toThrow();
    await expect(harness({ facts: undefined }).service.tiers(ACTOR, EVENT, NOW)).rejects.toThrow();
  });

  it('reports what each tier has sold and has left', async () => {
    const [view] = await harness({ sold: 30 }).service.tiers(ACTOR, EVENT, NOW);
    expect(view).toMatchObject({ soldCount: 30, remaining: 70 });
    const [unlimited] = await harness({
      tier: tierRow({ quantity: null, id: 'other' }),
    }).service.publicTiers(null, EVENT, NOW);
    expect(unlimited).toMatchObject({ soldCount: 0, remaining: null });
  });

  it('lists promo codes to an editor only', async () => {
    expect(await harness().service.promos(ACTOR, EVENT)).toHaveLength(1);
    await expect(harness({ role: null }).service.promos(ACTOR, EVENT)).rejects.toThrow();
  });
});

describe('tiers', () => {
  it('creates a tier with every optional field and audits it', async () => {
    const h = harness();
    const view = await h.service.createTier(ACTOR, EVENT, TIER_INPUT);
    expect(view).toMatchObject({
      earlyBirdPriceMinor: 2_000,
      earlyBirdUntil: LATER,
      salesEndAt: '2026-09-30T12:00:00.000Z',
      soldCount: 0,
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: TICKET_AUDIT_ACTIONS.tierCreate, before: {} }),
    );
  });

  it('refuses a tier with no organizer to pay', async () => {
    const h = harness({ facts: facts({ organizerUserId: null }) });
    await expect(h.service.createTier(ACTOR, EVENT, TIER_INPUT)).rejects.toMatchObject({
      reason: 'payouts_unavailable',
    });
    expect(h.payouts.payableAccount).not.toHaveBeenCalled();
  });

  it('applies no bound when the limits row resolves to nothing', async () => {
    await expect(
      harness({ limits: undefined }).service.createTier(ACTOR, EVENT, {
        ...TIER_INPUT,
        priceMinor: 1,
        earlyBirdPriceMinor: null,
        earlyBirdUntil: null,
      }),
    ).resolves.toBeDefined();
    await expect(
      harness({ limits: { minMinor: 0, maxMinor: 1_000 } }).service.createTier(
        ACTOR,
        EVENT,
        TIER_INPUT,
      ),
    ).rejects.toMatchObject({ reason: 'price_out_of_range' });
  });

  it('updates a tier that has not sold, whatever changes, and audits before and after', async () => {
    const h = harness();
    const view = await h.service.updateTier(ACTOR, EVENT, TIER, TIER_INPUT, NOW);
    expect(h.store.patchTier).toHaveBeenCalledWith(
      TIER,
      expect.objectContaining({ priceMinor: '2500', earlyBirdPriceMinor: '2000', quantity: 50 }),
    );
    expect(view.soldCount).toBe(0);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: TICKET_AUDIT_ACTIONS.tierUpdate }),
    );
  });

  it('keeps a sold tier editable as long as its price does not move', async () => {
    const sold = tierRow({
      earlyBirdPriceMinor: '2000',
      earlyBirdUntil: new Date(LATER),
    });
    const h = harness({ tier: sold, sold: 5 });
    await expect(
      h.service.updateTier(ACTOR, EVENT, TIER, { ...TIER_INPUT, name: 'Renamed' }, NOW),
    ).resolves.toMatchObject({ soldCount: 5 });

    // Moving the early-bird deadline is a price change.
    await expect(
      h.service.updateTier(
        ACTOR,
        EVENT,
        TIER,
        { ...TIER_INPUT, earlyBirdUntil: '2026-09-29T12:00:00.000Z' },
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'tier_has_sales' });
    // So is dropping the early bird.
    await expect(
      h.service.updateTier(
        ACTOR,
        EVENT,
        TIER,
        { ...TIER_INPUT, earlyBirdPriceMinor: null, earlyBirdUntil: null },
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'tier_has_sales' });
  });

  it('answers tier_not_found for a missing or foreign tier', async () => {
    await expect(
      harness({ tier: null }).service.updateTier(ACTOR, EVENT, TIER, TIER_INPUT, NOW),
    ).rejects.toMatchObject({ reason: 'tier_not_found' });
    await expect(
      harness({ tier: tierRow({ eventId: OTHER_EVENT }) }).service.deleteTier(
        ACTOR,
        EVENT,
        TIER,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'tier_not_found' });
  });

  it('deletes an unsold tier and refuses a sold one', async () => {
    const h = harness();
    await h.service.deleteTier(ACTOR, EVENT, TIER, NOW);
    expect(h.store.deleteTier).toHaveBeenCalledWith(TIER);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: TICKET_AUDIT_ACTIONS.tierDelete, after: {} }),
    );
    await expect(harness({ sold: 1 }).service.deleteTier(ACTOR, EVENT, TIER)).rejects.toMatchObject(
      { reason: 'tier_has_sales' },
    );
  });
});

describe('promo codes', () => {
  it('creates one with every optional field', async () => {
    const h = harness();
    const view = await h.service.createPromo(ACTOR, EVENT, PROMO_INPUT);
    expect(view).toMatchObject({ maxRedemptions: 10, startsAt: NOW.toISOString() });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: TICKET_AUDIT_ACTIONS.promoCreate }),
    );

    const bare = await h.service.createPromo(ACTOR, EVENT, {
      ...PROMO_INPUT,
      maxRedemptions: null,
      startsAt: null,
      expiresAt: null,
      tierIds: [],
    });
    expect(bare).toMatchObject({ maxRedemptions: null, startsAt: null, expiresAt: null });
  });

  it('refuses too many codes, a taken code, and a tier from another event', async () => {
    await expect(
      harness({ promoCount: 3 }).service.createPromo(ACTOR, EVENT, PROMO_INPUT),
    ).rejects.toMatchObject({ reason: 'too_many_promo_codes' });
    await expect(
      harness({ takenCode: true }).service.createPromo(ACTOR, EVENT, PROMO_INPUT),
    ).rejects.toMatchObject({ reason: 'promo_code_taken' });
    await expect(
      harness({ tier: null }).service.createPromo(ACTOR, EVENT, PROMO_INPUT),
    ).rejects.toMatchObject({ reason: 'tier_not_found' });
    await expect(
      harness({ facts: facts({ isPaid: false }) }).service.createPromo(ACTOR, EVENT, PROMO_INPUT),
    ).rejects.toMatchObject({ reason: 'event_not_paid' });
  });

  it('updates one and audits before and after', async () => {
    const h = harness({
      promo: promoRow({ startsAt: NOW, expiresAt: new Date(LATER) }),
    });
    const view = await h.service.updatePromo(ACTOR, EVENT, PROMO, PROMO_INPUT);
    expect(view.startsAt).toBe(NOW.toISOString());
    expect(h.store.patchPromo).toHaveBeenCalledWith(
      PROMO,
      expect.objectContaining({ maxRedemptions: 10, tierIds: [TIER] }),
    );
    await h.service.updatePromo(ACTOR, EVENT, PROMO, {
      ...PROMO_INPUT,
      maxRedemptions: null,
      startsAt: null,
      expiresAt: null,
    });
    expect(h.audit.record).toHaveBeenCalledTimes(2);
  });

  it('answers not_found for a missing or foreign code', async () => {
    await expect(
      harness({ promo: null }).service.updatePromo(ACTOR, EVENT, PROMO, PROMO_INPUT),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      harness({ promo: promoRow({ eventId: OTHER_EVENT }) }).service.deletePromo(
        ACTOR,
        EVENT,
        PROMO,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('deletes one', async () => {
    const h = harness();
    await h.service.deletePromo(ACTOR, EVENT, PROMO);
    expect(h.store.deletePromo).toHaveBeenCalledWith(PROMO);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: TICKET_AUDIT_ACTIONS.promoDelete }),
    );
  });
});
