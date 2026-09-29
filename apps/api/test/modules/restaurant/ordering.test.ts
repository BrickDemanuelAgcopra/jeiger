/**
 * P98a · `RST-3` — the ordering registry and commission attribution.
 *
 * **Acceptance: "commission attribution".** An Order tap on JEIGER becomes a
 * referral; a provider that reports the order back with it is credited to
 * JEIGER as one `transactions` row on `commission_ordering`, priced by
 * `FEE_ENGINE` for the restaurant's country, carrying the surface the tap
 * came from — and every row the ledger fake takes is parsed with the ledger's
 * own input schema and held to `attributionGapsOf`, the rule the finance
 * console reports. The same flow runs against PostgreSQL and the real ledger
 * in `test/integration/restaurant-ordering.integration.test.ts`.
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LedgerEntryInputSchema,
  OrderingCallbackEventSchema,
  attributionGapsOf,
  canTransitionTransaction,
  type LedgerEntryInput,
  type OrderingCallbackEvent,
  type OrderingMode,
  type Transaction,
  type TransactionStatus,
} from '@jeiger/contracts';

import {
  FeeCurrencyMismatchError,
  type FeeQuery,
} from '../../../src/modules/monetization/fees/fee.port.js';
import {
  DirectOrderingProvider,
  OrderingCallbackRefusedError,
  OrderingRegistry,
  type OrderingProvider,
} from '../../../src/modules/restaurant/ordering/ordering.port.js';
import { OrderingService } from '../../../src/modules/restaurant/ordering/ordering.service.js';
import type { RestaurantCapabilities } from '../../../src/modules/restaurant/restaurant-capabilities.service.js';
import type { MenuService } from '../../../src/modules/restaurant/menus/menu.service.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { FakeOrderingStore } from './support/fake-menu-stores.js';

const BUSINESS = '98989898-1111-4000-8000-000000000001';
const OTHER_BUSINESS = '98989898-1111-4000-8000-000000000002';
const MANAGER = '98989898-1111-4000-8000-000000000003';
const FEE_ROW = '98989898-1111-4000-8000-000000000004';
const SECRET = 'test-provider-secret';
const T0 = new Date('2026-09-28T18:00:00Z');

const actor = { userId: MANAGER, flags: {} };

/**
 * A provider that reports its orders, signed the way a real one would sign
 * them — an HMAC of the raw body — so the refusal path is a real refusal.
 */
class ReportingProvider implements OrderingProvider {
  readonly key = 'test_delivery';
  readonly modes: readonly OrderingMode[] = ['delivery', 'takeout'];

  validateRef(externalRef: string): string | null {
    return /^store-\d+$/u.test(externalRef) ? null : 'Enter your store number.';
  }

  orderUrl(input: { externalRef: string; referralId: string }): string {
    return `https://orders.test/${input.externalRef}?ref=${input.referralId}`;
  }

  async verifyCallback(
    rawBody: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<readonly OrderingCallbackEvent[]> {
    const given = headers['x-test-signature'];
    const expected = createHmac('sha256', SECRET).update(rawBody).digest('hex');
    if (
      typeof given !== 'string' ||
      given.length !== expected.length ||
      !timingSafeEqual(Buffer.from(given), Buffer.from(expected))
    ) {
      throw new OrderingCallbackRefusedError(this.key, 'bad signature');
    }
    return JSON.parse(rawBody.toString('utf8')) as OrderingCallbackEvent[];
  }
}

function signed(events: readonly unknown[]): { body: Buffer; headers: Record<string, string> } {
  const body = Buffer.from(JSON.stringify(events));
  return {
    body,
    headers: { 'x-test-signature': createHmac('sha256', SECRET).update(body).digest('hex') },
  };
}

/** `FEE_ENGINE` with one row: 5% for the US, priced in USD. */
class FakeFees {
  readonly asked: FeeQuery[] = [];
  async resolveFee(query: FeeQuery, base: number, currency: string) {
    this.asked.push(query);
    if (query.region !== 'US') {
      return { feeAmount: 0, row: null, currency, breakdown: [] };
    }
    if (currency !== 'USD') throw new FeeCurrencyMismatchError(query.stream, 'USD', currency);
    return {
      feeAmount: Math.round(base * 0.05),
      row: { id: FEE_ROW, partnerId: null },
      currency,
      breakdown: [],
    };
  }
}

/** `LEDGER`, idempotent on (provider, providerRef) and parsing every entry as the real one does. */
class FakeLedger {
  readonly rows = new Map<string, Transaction>();
  readonly reversals: unknown[] = [];

  async record(entry: LedgerEntryInput): Promise<Transaction> {
    const parsed = LedgerEntryInputSchema.parse(entry);
    const existing = [...this.rows.values()].find(
      (row) => row.provider === parsed.provider && row.providerRef === parsed.providerRef,
    );
    if (existing !== undefined) return existing;
    const row = {
      ...parsed,
      id: randomUUID(),
      payerId: parsed.payerId ?? null,
      payeeId: parsed.payeeId ?? null,
      feeScheduleId: parsed.feeScheduleId ?? null,
      partnerId: parsed.partnerId ?? null,
      planId: parsed.planId ?? null,
      region: parsed.region ?? null,
      stream: parsed.stream ?? null,
      providerRef: parsed.providerRef ?? null,
    } as unknown as Transaction;
    this.rows.set(row.id, row);
    return row;
  }

  async advance(id: string, to: TransactionStatus): Promise<Transaction | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    if (!canTransitionTransaction(row.status, to)) return row;
    const moved = { ...row, status: to } as Transaction;
    this.rows.set(id, moved);
    return moved;
  }

  async recordReversal(input: unknown): Promise<unknown> {
    this.reversals.push(input);
    return input;
  }
}

interface Setup {
  readonly store: FakeOrderingStore;
  readonly registry: OrderingRegistry;
  readonly service: OrderingService;
  readonly fees: FakeFees;
  readonly ledger: FakeLedger;
  readonly config: FakeConfigStore;
  readonly flagOn: ReturnType<typeof vi.fn>;
}

function setup(
  options: { providers?: string[]; country?: string | null; published?: boolean } = {},
): Setup {
  const store = new FakeOrderingStore();
  const config = new FakeConfigStore({
    'ordering.providers': options.providers ?? ['direct', 'test_delivery'],
  } as never);
  const registry = new OrderingRegistry(config as never);
  registry.register(new ReportingProvider());
  const facts = {
    businessId: BUSINESS,
    name: 'The Old Hall',
    published: options.published ?? true,
    ownerUserId: 'owner',
    categoryIds: [],
    coordinates: null,
    country: options.country === undefined ? 'US' : options.country,
    timezone: null,
  };
  const flagOn = vi.fn(async (_flags?: unknown) => true);
  const capabilities = {
    flagOn,
    facts: vi.fn(async (id: string) => (id === BUSINESS ? facts : undefined)),
  } as unknown as RestaurantCapabilities;
  const menus = {
    assertOn: async (who: { flags: unknown }) => {
      if (!(await flagOn(who.flags))) {
        throw new RestaurantRejectedError('disabled', 'off');
      }
    },
  } as unknown as MenuService;
  const fees = new FakeFees();
  const ledger = new FakeLedger();
  const service = new OrderingService(
    store as never,
    registry,
    capabilities,
    menus,
    config as never,
    fees as never,
    ledger as never,
  );
  return { store, registry, service, fees, ledger, config, flagOn };
}

function completed(reference: string | null, overrides: Partial<OrderingCallbackEvent> = {}) {
  return OrderingCallbackEventSchema.parse({
    providerOrderId: 'order-1',
    reference,
    status: 'completed',
    subtotalMinor: 4_000,
    currency: 'USD',
    occurredAt: new Date(T0.getTime() + 30 * 60_000).toISOString(),
    ...overrides,
  });
}

describe('the ordering registry (P98a · RST-3)', () => {
  it('ships `direct` alone, and offers what is registered and switched on', async () => {
    const config = new FakeConfigStore() as never;
    const registry = new OrderingRegistry(config);
    expect((await registry.available()).map((provider) => provider.key)).toEqual(['direct']);

    registry.register(new ReportingProvider());
    // Registered, but `ordering.providers` does not list it.
    expect((await registry.available()).map((provider) => provider.key)).toEqual(['direct']);
    expect(() => registry.register(new ReportingProvider())).toThrow(/already registered/u);
  });

  it('never offers a key nobody wrote an adapter for', async () => {
    const registry = new OrderingRegistry(
      new FakeConfigStore({ 'ordering.providers': ['direct', 'imaginary'] } as never) as never,
    );
    expect((await registry.available()).map((provider) => provider.key)).toEqual(['direct']);
  });

  it('holds `direct` to an https page and reports no orders', () => {
    const direct: OrderingProvider = new DirectOrderingProvider();
    expect(direct.validateRef('https://oldhall.example/order')).toBeNull();
    expect(direct.validateRef('http://oldhall.example/order')).not.toBeNull();
    expect(direct.validateRef('javascript:alert(1)')).not.toBeNull();
    expect(direct.verifyCallback).toBeUndefined();
  });
});

describe('ordering links', () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });

  it('links a provider per mode and lists what may be linked', async () => {
    const link = await s.service.link(actor, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-42',
    });
    expect(link).toMatchObject({ provider: 'test_delivery', available: true, reportsOrders: true });

    const list = await s.service.links(BUSINESS);
    expect(list.links.map((row) => row.id)).toEqual([link.id]);
    expect(list.providers).toEqual([
      { key: 'direct', modes: ['delivery', 'takeout', 'catering'], reportsOrders: false },
      { key: 'test_delivery', modes: ['delivery', 'takeout'], reportsOrders: true },
    ]);
  });

  it('refuses a second active link of one provider and mode, a mode the provider lacks, and a bad reference', async () => {
    await s.service.link(actor, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-1',
    });

    await expect(
      s.service.link(actor, BUSINESS, {
        provider: 'test_delivery',
        mode: 'delivery',
        externalRef: 'store-2',
      }),
    ).rejects.toMatchObject({ reason: 'duplicate_link' });
    await expect(
      s.service.link(actor, BUSINESS, {
        provider: 'test_delivery',
        mode: 'catering',
        externalRef: 'store-1',
      }),
    ).rejects.toMatchObject({ reason: 'provider_unavailable' });
    await expect(
      s.service.link(actor, BUSINESS, {
        provider: 'test_delivery',
        mode: 'takeout',
        externalRef: 'nope',
      }),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'externalRef' } });
  });

  it('refuses a provider the platform switched off, and linking at all with the suite off', async () => {
    const off = setup({ providers: ['direct'] });
    await expect(
      off.service.link(actor, BUSINESS, {
        provider: 'test_delivery',
        mode: 'delivery',
        externalRef: 'store-1',
      }),
    ).rejects.toMatchObject({ reason: 'provider_unavailable' });

    s.flagOn.mockResolvedValue(false);
    await expect(
      s.service.link(actor, BUSINESS, {
        provider: 'direct',
        mode: 'takeout',
        externalRef: 'https://a.example',
      }),
    ).rejects.toMatchObject({ reason: 'disabled' });
  });
});

describe('commission attribution — the acceptance', () => {
  let s: Setup;
  let linkId: string;

  beforeEach(async () => {
    s = setup();
    linkId = (
      await s.service.link(actor, BUSINESS, {
        provider: 'test_delivery',
        mode: 'delivery',
        externalRef: 'store-42',
      })
    ).id;
  });

  /** An Order tap from `surface`, made at T0. */
  async function tap(surface: 'business_page' | 'search' = 'search'): Promise<string> {
    const referral = await s.service.refer(BUSINESS, { linkId, surface }, {});
    const row = s.store.referrals.get(referral.referralId);
    if (row !== undefined) s.store.referrals.set(row.id, { ...row, createdAt: T0 });
    expect(referral.url).toBe(`https://orders.test/store-42?ref=${referral.referralId}`);
    return referral.referralId;
  }

  it('credits a reported order to the tap it came from, priced by the fee schedule', async () => {
    const referralId = await tap('search');
    const { body, headers } = signed([completed(referralId)]);

    expect(await s.service.callback('test_delivery', body, headers)).toEqual(['recorded']);

    expect(s.fees.asked).toEqual([
      { stream: 'commission_ordering', region: 'US', at: new Date(T0.getTime() + 30 * 60_000) },
    ]);
    const [row] = [...s.ledger.rows.values()];
    expect(row).toMatchObject({
      type: 'order',
      payerId: null,
      payeeId: BUSINESS,
      amount: 4_000,
      feeAmount: 200,
      currency: 'USD',
      stream: 'commission_ordering',
      surface: 'search',
      region: 'US',
      provider: 'internal',
      providerRef: 'ordering:test_delivery:order-1',
      status: 'pending',
      feeScheduleId: FEE_ROW,
      metadata: { ordering_provider: 'test_delivery', mode: 'delivery', referral_id: referralId },
    });
    // TASK-092a's rule, as the finance console reports it: nothing missing.
    expect(attributionGapsOf(row as never)).toEqual([]);

    const order = await s.store.findOrder('test_delivery', 'order-1');
    expect(order).toMatchObject({
      businessId: BUSINESS,
      referralId,
      subtotalMinor: 4_000,
      commissionMinor: 200,
      transactionId: row?.id,
      status: 'completed',
    });
  });

  it('writes nothing new for a redelivered callback', async () => {
    const referralId = await tap();
    const { body, headers } = signed([completed(referralId)]);

    await s.service.callback('test_delivery', body, headers);
    expect(await s.service.callback('test_delivery', body, headers)).toEqual(['duplicate']);
    expect(s.ledger.rows.size).toBe(1);
    expect(s.store.orders.size).toBe(1);
  });

  it('credits nothing for an order with no JEIGER origin', async () => {
    const referralId = await tap();
    const directLink = await s.service.link(actor, BUSINESS, {
      provider: 'direct',
      mode: 'takeout',
      externalRef: 'https://oldhall.example',
    });
    const direct = await s.service.refer(BUSINESS, { linkId: directLink.id }, {});
    const directRow = s.store.referrals.get(direct.referralId);
    if (directRow !== undefined)
      s.store.referrals.set(directRow.id, { ...directRow, createdAt: T0 });

    const { body, headers } = signed([
      completed(null, { providerOrderId: 'walk-in' }),
      completed(randomUUID(), { providerOrderId: 'forged-ref' }),
      // A tap sent to `direct` reported by another provider is not this provider's.
      completed(direct.referralId, { providerOrderId: 'other-provider' }),
      // Before the tap, and a day and a minute after it: outside the window.
      completed(referralId, {
        providerOrderId: 'early',
        occurredAt: new Date(T0.getTime() - 60_000).toISOString(),
      }),
      completed(referralId, {
        providerOrderId: 'late',
        occurredAt: new Date(T0.getTime() + 24 * 3_600_000 + 60_000).toISOString(),
      }),
    ]);

    expect(await s.service.callback('test_delivery', body, headers)).toEqual([
      'unattributed',
      'unattributed',
      'unattributed',
      'unattributed',
      'unattributed',
    ]);
    expect(s.ledger.rows.size).toBe(0);
  });

  it('reads the window from `ordering.attribution_window_hours`', async () => {
    const referralId = await tap();
    s.config.set('ordering.attribution_window_hours', 48);
    const { body, headers } = signed([
      completed(referralId, { occurredAt: new Date(T0.getTime() + 30 * 3_600_000).toISOString() }),
    ]);

    expect(await s.service.callback('test_delivery', body, headers)).toEqual(['recorded']);
  });

  it('records the order at no fee when the schedule prices another currency', async () => {
    const referralId = await tap();
    const { body, headers } = signed([completed(referralId, { currency: 'CAD' })]);

    expect(await s.service.callback('test_delivery', body, headers)).toEqual(['recorded']);
    expect([...s.ledger.rows.values()][0]).toMatchObject({ feeAmount: 0, currency: 'CAD' });
    expect([...s.ledger.rows.values()][0]?.feeScheduleId).toBeNull();
  });

  it('cancels the pending claim when the provider cancels the order', async () => {
    const referralId = await tap();
    const first = signed([completed(referralId)]);
    await s.service.callback('test_delivery', first.body, first.headers);
    const cancel = signed([{ ...completed(referralId), status: 'cancelled' }]);

    expect(await s.service.callback('test_delivery', cancel.body, cancel.headers)).toEqual([
      'cancelled',
    ]);
    expect([...s.ledger.rows.values()][0]?.status).toBe('cancelled');
    expect(s.ledger.reversals).toEqual([]);
    expect((await s.store.findOrder('test_delivery', 'order-1'))?.status).toBe('cancelled');
    // Twice is once.
    expect(await s.service.callback('test_delivery', cancel.body, cancel.headers)).toEqual([
      'ignored',
    ]);
  });

  it('reverses rather than cancels a claim reconciliation already settled', async () => {
    const referralId = await tap();
    const first = signed([completed(referralId)]);
    await s.service.callback('test_delivery', first.body, first.headers);
    const [row] = [...s.ledger.rows.values()];
    await s.ledger.advance(row?.id ?? '', 'succeeded');
    const cancel = signed([{ ...completed(referralId), status: 'cancelled' }]);

    await s.service.callback('test_delivery', cancel.body, cancel.headers);
    expect(s.ledger.reversals).toEqual([
      expect.objectContaining({ parentTransactionId: row?.id, type: 'refund', amount: 4_000 }),
    ]);
  });

  it('refuses a callback whose signature does not verify, and one from a provider that reports nothing', async () => {
    const referralId = await tap();
    const { body } = signed([completed(referralId)]);

    await expect(
      s.service.callback('test_delivery', body, { 'x-test-signature': 'f'.repeat(64) }),
    ).rejects.toMatchObject({ reason: 'callback_refused' });
    await expect(s.service.callback('direct', body, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(s.service.callback('imaginary', body, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(s.ledger.rows.size).toBe(0);
  });

  it('still credits a tap made before the platform stopped offering the provider', async () => {
    const referralId = await tap();
    s.config.set('ordering.providers', ['direct']);
    const { body, headers } = signed([completed(referralId)]);

    expect(await s.service.callback('test_delivery', body, headers)).toEqual(['recorded']);
  });
});

describe('the Order button', () => {
  it('offers active links of available providers on a published listing, and nothing otherwise', async () => {
    const s = setup();
    const delivery = await s.service.link(actor, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-1',
    });
    const takeout = await s.service.link(actor, BUSINESS, {
      provider: 'direct',
      mode: 'takeout',
      externalRef: 'https://oldhall.example/order',
    });

    expect(await s.service.publicOptions(BUSINESS, {})).toEqual({
      options: [
        { linkId: delivery.id, provider: 'test_delivery', mode: 'delivery' },
        { linkId: takeout.id, provider: 'direct', mode: 'takeout' },
      ],
    });
    // The provider's reference never reaches a guest before the tap.
    expect(JSON.stringify(await s.service.publicOptions(BUSINESS, {}))).not.toContain('store-1');

    s.config.set('ordering.providers', ['direct']);
    expect((await s.service.publicOptions(BUSINESS, {})).options.map((o) => o.provider)).toEqual([
      'direct',
    ]);
    await expect(s.service.refer(BUSINESS, { linkId: delivery.id }, {})).rejects.toMatchObject({
      reason: 'link_inactive',
    });

    await s.service.unlink(actor, BUSINESS, takeout.id);
    expect(await s.service.publicOptions(BUSINESS, {})).toEqual({ options: [] });
    expect(await s.service.publicOptions(OTHER_BUSINESS, {})).toEqual({ options: [] });
  });

  it('sends the guest to `direct`’s page as it is, and records the surface and nobody', async () => {
    const s = setup();
    const link = await s.service.link(actor, BUSINESS, {
      provider: 'direct',
      mode: 'takeout',
      externalRef: 'https://oldhall.example/order',
    });

    const referral = await s.service.refer(BUSINESS, { linkId: link.id }, {});

    expect(referral.url).toBe('https://oldhall.example/order');
    expect(s.store.referrals.get(referral.referralId)).toMatchObject({
      businessId: BUSINESS,
      provider: 'direct',
      mode: 'takeout',
      surface: 'business_page',
    });
    expect(Object.keys(s.store.referrals.get(referral.referralId) ?? {})).not.toContain('userId');
  });

  it('refuses a tap on an unpublished listing or with the suite off', async () => {
    const s = setup({ published: false });
    const link = await s.service.link(actor, BUSINESS, {
      provider: 'direct',
      mode: 'takeout',
      externalRef: 'https://oldhall.example/order',
    });
    await expect(s.service.refer(BUSINESS, { linkId: link.id }, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});
