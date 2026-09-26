/**
 * Tier field-masking end to end through the service, and metering from a call
 * to a closed month (P91 acceptance: "tier field-masking; … metering rollup").
 */

import { describe, expect, it } from 'vitest';
import type { PublicApiPlace } from '@jeiger/contracts';

import type { BusinessPublicApiPort } from '../../../../src/modules/business/public-api/business-public-api.port.js';
import type { PublicEventsPort } from '../../../../src/modules/event/public-api/public-events.port.js';
import type {
  FeeEnginePort,
  FeeQuery,
} from '../../../../src/modules/monetization/fees/fee.port.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { ApiBillingStore } from '../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import type { PublicApiStore } from '../../../../src/modules/monetization/public-api/public-api.store.js';
import type {
  ApiCaller,
  ApiUsageDailyRow,
  ApiUsageMonthlyRow,
} from '../../../../src/modules/monetization/public-api/public-api.types.js';
import {
  PublicResourcesService,
  decodeCursor,
  encodeCursor,
} from '../../../../src/modules/monetization/public-api/resources/public-resources.service.js';
import { MeterService } from '../../../../src/modules/monetization/public-api/usage/meter.service.js';
import { UsageRollupService } from '../../../../src/modules/monetization/public-api/usage/usage-rollup.service.js';
import type { BusinessLeadsPort } from '../../../../src/modules/services/public-api/business-leads.port.js';
import type { ServiceProvidersPort } from '../../../../src/modules/business/service-providers/service-providers.port.js';
import {
  APPLICATION,
  BUSINESS,
  DEFAULT_CONFIG,
  FakeRedis,
  PLAN,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';

const PLACE: PublicApiPlace = {
  id: '00000000-0000-4000-8000-00000000aa01',
  name: 'Café',
  phone: '+441234567890',
  website: 'https://cafe.example',
  email: 'hi@cafe.example',
  openNow: true,
};

function caller(fields = planRow().fields): ApiCaller {
  return {
    application: applicationRow(),
    plan: planRow({ fields }),
    scopes: ['places:read', 'events:read', 'leads:read'],
    credential: { kind: 'key', id: 'k', lastUsedAt: null },
  };
}

function resourcesWith(config: Record<string, unknown> = {}) {
  const seen: { leadsBusiness?: string; placesAfter?: string | null; placesLimit?: number } = {};
  const business = {
    place: async (id: string) => (id === PLACE.id ? PLACE : null),
    places: async (query: { after: string | null; limit: number }) => {
      seen.placesAfter = query.after;
      seen.placesLimit = query.limit;
      return { items: [PLACE], nextAfter: PLACE.id };
    },
    product: async () => null,
    products: async () => ({ items: [], nextAfter: null }),
  } as unknown as BusinessPublicApiPort;
  const events = {
    get: async () => null,
    list: async () => ({ items: [], nextAfter: null }),
  } as unknown as PublicEventsPort;
  const leads = {
    get: async () => null,
    list: async (businessId: string) => {
      seen.leadsBusiness = businessId;
      return { items: [], nextAfter: null };
    },
  } as unknown as BusinessLeadsPort;
  const service = new PublicResourcesService(
    business,
    events,
    leads,
    fakeConfig({ ...DEFAULT_CONFIG, ...config }),
  );
  return { service, seen };
}

describe('PublicResourcesService — tier field-masking', () => {
  it('serves id plus the tier’s fields, and makes the rest absent', async () => {
    const { service } = resourcesWith();
    // Tier: name, phone. Ceiling: name, phone, website.
    expect(await service.get(caller(), 'places', PLACE.id)).toEqual({
      id: PLACE.id,
      name: 'Café',
      phone: '+441234567890',
    });
  });

  it('never serves a field the platform has not opted in, whatever the tier sells', async () => {
    const { service } = resourcesWith({ 'business.api_fields': ['name'] });
    const record = await service.get(
      caller({ places: ['name', 'phone', 'website', 'email'] }),
      'places',
      PLACE.id,
    );
    expect(record).toEqual({ id: PLACE.id, name: 'Café' });
    // The shipped state: `business.api_fields` is empty, and a place is its id.
    const { service: fresh } = resourcesWith({ 'business.api_fields': [] });
    expect(await fresh.get(caller(), 'places', PLACE.id)).toEqual({ id: PLACE.id });
  });

  it('masks every record of a list the same way, and issues an opaque cursor', async () => {
    const { service, seen } = resourcesWith();
    const page = await service.list(caller(), 'places', { limit: 500 });
    expect(page.items).toEqual([{ id: PLACE.id, name: 'Café', phone: '+441234567890' }]);
    expect(seen.placesLimit).toBe(100); // capped at public_api.page_size_max
    expect(page.nextCursor).not.toContain(PLACE.id);
    await service.list(caller(), 'places', { cursor: page.nextCursor ?? undefined });
    expect(seen.placesAfter).toBe(PLACE.id);
  });

  it('reads leads for the credential’s own business, never one the request names', async () => {
    const { service, seen } = resourcesWith();
    await service.list(caller(), 'leads', { businessId: '0b0b0b0b-0000-4000-8000-00000000ffff' });
    expect(seen.leadsBusiness).toBe(BUSINESS);
  });

  it('answers a missing record as not_found', async () => {
    const { service } = resourcesWith();
    const error = await service
      .get(caller(), 'events', PLACE.id)
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).reason).toBe('not_found');
  });

  it('refuses a cursor issued for another list, or not issued at all', () => {
    const cursor = encodeCursor('events', PLACE.id);
    expect(decodeCursor(cursor, 'events')).toBe(PLACE.id);
    expect(() => decodeCursor(cursor, 'places')).toThrow(PublicApiRejectedError);
    expect(() => decodeCursor('not-a-cursor', 'places')).toThrow(PublicApiRejectedError);
  });
});

/* -------------------------------------------------------------- metering */

class UsageFakeStore {
  daily: ApiUsageDailyRow[] = [];
  months = new Map<string, ApiUsageMonthlyRow>();
  failNextUpsert = false;

  async upsertDaily(rows: readonly ApiUsageDailyRow[]): Promise<void> {
    if (this.failNextUpsert) {
      this.failNextUpsert = false;
      throw new Error('database is down');
    }
    for (const row of rows) {
      const existing = this.daily.find(
        (entry) =>
          entry.applicationId === row.applicationId &&
          entry.day === row.day &&
          entry.resource === row.resource,
      );
      // GREATEST, as the SQL does.
      if (existing === undefined) this.daily.push({ ...row });
      else Object.assign(existing, { calls: Math.max(existing.calls, row.calls) });
    }
  }

  async dailyBetween(applicationId: string, from: string, until: string) {
    return this.daily.filter(
      (row) => row.applicationId === applicationId && row.day >= from && row.day < until,
    );
  }

  async applicationsToRoll(month: string, from: string, until: string): Promise<string[]> {
    const ids = new Set(
      this.daily
        .filter((row) => row.day >= from && row.day < until)
        .map((row) => row.applicationId),
    );
    for (const row of this.months.values()) {
      if (row.month === month && row.status === 'open') ids.add(row.applicationId);
    }
    return [...ids];
  }

  async openMonthsBefore(month: string): Promise<string[]> {
    return [
      ...new Set(
        [...this.months.values()]
          .filter((row) => row.status === 'open' && row.month < month)
          .map((row) => row.month),
      ),
    ];
  }

  async findApplication() {
    return applicationRow();
  }

  async findPlan() {
    return planRow({ includedCallsPerMonth: 5, currency: 'USD' });
  }

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async lockMonth(applicationId: string, month: string) {
    return this.months.get(`${applicationId}|${month}`) ?? null;
  }

  async writeMonth(row: Omit<ApiUsageMonthlyRow, 'closedAt'>): Promise<void> {
    const key = `${row.applicationId}|${row.month}`;
    if (this.months.get(key)?.status === 'closed') return;
    this.months.set(key, { ...row, closedAt: row.status === 'closed' ? row.computedAt : null });
  }
}

/** The detector signals' store, for tests that meter no signal. */
const NO_SIGNALS = { upsertSignals: async () => undefined } as unknown as ApiBillingStore;

describe('MeterService', () => {
  it('counts a served call per day and resource, and the flush copies it', async () => {
    const redis = new FakeRedis();
    const store = new UsageFakeStore();
    const meter = new MeterService(redis, store as unknown as PublicApiStore, NO_SIGNALS);
    const day = new Date('2026-09-26T10:00:00.000Z');
    await meter.record(APPLICATION, 'places', day);
    await meter.record(APPLICATION, 'places', day);
    await meter.record(APPLICATION, 'events', day);

    expect(await meter.flush()).toEqual({ flushed: 2, more: false });
    expect(store.daily.toSorted((a, b) => a.resource.localeCompare(b.resource))).toEqual([
      { applicationId: APPLICATION, day: '2026-09-26', resource: 'events', calls: 1 },
      { applicationId: APPLICATION, day: '2026-09-26', resource: 'places', calls: 2 },
    ]);
    // A second flush with nothing dirty copies nothing.
    expect(await meter.flush()).toEqual({ flushed: 0, more: false });
  });

  it('puts the dirty pairs back when the database refuses, so nothing is lost', async () => {
    const redis = new FakeRedis();
    const store = new UsageFakeStore();
    const meter = new MeterService(redis, store as unknown as PublicApiStore, NO_SIGNALS);
    await meter.record(APPLICATION, 'places', new Date('2026-09-26T10:00:00Z'));
    store.failNextUpsert = true;
    await expect(meter.flush()).rejects.toThrow('database is down');
    expect(await meter.flush()).toEqual({ flushed: 1, more: false });
    expect(store.daily).toHaveLength(1);
  });

  it('flushes detector signals into their own table and never into the billed one (P91b)', async () => {
    const redis = new FakeRedis();
    const store = new UsageFakeStore();
    const signals: unknown[] = [];
    const meter = new MeterService(
      redis,
      store as unknown as PublicApiStore,
      {
        upsertSignals: async (rows: readonly unknown[]) => {
          signals.push(...rows);
        },
      } as unknown as ApiBillingStore,
    );
    const day = new Date('2026-09-26T10:00:00.000Z');
    await meter.signal(APPLICATION, 'rate_limited', day);
    await meter.signal(APPLICATION, 'rate_limited', day);
    await meter.record(APPLICATION, 'places', day);
    await meter.flush();
    expect(store.daily).toEqual([
      { applicationId: APPLICATION, day: '2026-09-26', resource: 'places', calls: 1 },
    ]);
    expect(signals).toEqual([
      { applicationId: APPLICATION, day: '2026-09-26', signal: 'rate_limited', count: 2 },
    ]);
  });

  it('never fails the call it is counting', async () => {
    const redis = new FakeRedis();
    redis.broken = true;
    const meter = new MeterService(
      redis,
      new UsageFakeStore() as unknown as PublicApiStore,
      NO_SIGNALS,
    );
    await expect(meter.record(APPLICATION, 'places')).resolves.toBeUndefined();
  });
});

function rollupWith(store: UsageFakeStore, bps: number | null) {
  const asked: FeeQuery[] = [];
  const fees = {
    resolveFee: async (query: FeeQuery, base: number, currency: string) => {
      asked.push(query);
      return {
        feeAmount: bps === null ? 0 : Math.round((base * bps) / 10_000),
        rawAmount: 0,
        clampedBy: null,
        currency,
        row: bps === null ? null : { id: 'fee-row' },
      };
    },
    explain: async () => [],
  } as unknown as FeeEnginePort;
  const providers = {
    describe: async () => new Map([[BUSINESS, { country: 'GB' }]]),
  } as unknown as ServiceProvidersPort;
  return {
    rollup: new UsageRollupService(store as unknown as PublicApiStore, fees, providers),
    asked,
  };
}

const september = (day: number, calls: number): ApiUsageDailyRow => ({
  applicationId: APPLICATION,
  day: `2026-09-${String(day).padStart(2, '0')}`,
  resource: 'places',
  calls,
});

describe('UsageRollupService — the monthly rollup', () => {
  it('sums the month, bills calls past the allowance through api_overage, and keeps it open', async () => {
    const store = new UsageFakeStore();
    store.daily = [september(1, 4), september(2, 3)];
    const { rollup, asked } = rollupWith(store, 20_000); // 2 minor units a call
    await rollup.run(new Date('2026-09-26T10:05:00Z'));
    expect(store.months.get(`${APPLICATION}|2026-09`)).toMatchObject({
      apiPlanId: PLAN,
      includedCalls: 5,
      calls: 7,
      overageCalls: 2,
      overageAmountMinor: 4,
      currency: 'USD',
      feeScheduleId: 'fee-row',
      status: 'open',
    });
    expect(asked[0]).toMatchObject({ stream: 'api_overage', planId: PLAN, region: 'GB' });
  });

  it('recomputes rather than adds: a second run writes the same row', async () => {
    const store = new UsageFakeStore();
    store.daily = [september(1, 9)];
    const { rollup } = rollupWith(store, 10_000);
    await rollup.run(new Date('2026-09-26T10:05:00Z'));
    const first = { ...store.months.get(`${APPLICATION}|2026-09`) };
    await rollup.run(new Date('2026-09-26T11:05:00Z'));
    expect(store.months.get(`${APPLICATION}|2026-09`)).toMatchObject({
      calls: first.calls,
      overageCalls: first.overageCalls,
      overageAmountMinor: first.overageAmountMinor,
    });
  });

  it('closes a month at the first run after it ends, and never writes it again', async () => {
    const store = new UsageFakeStore();
    store.daily = [september(30, 6)];
    const { rollup } = rollupWith(store, 10_000);
    await rollup.run(new Date('2026-09-30T23:05:00Z'));
    expect(store.months.get(`${APPLICATION}|2026-09`)?.status).toBe('open');

    await rollup.run(new Date('2026-10-01T00:05:00Z'));
    const closed = store.months.get(`${APPLICATION}|2026-09`);
    expect(closed).toMatchObject({ status: 'closed', calls: 6, overageCalls: 1 });

    // A late flush lands in the daily table; the closed month does not move.
    store.daily.push(september(30, 100));
    await rollup.run(new Date('2026-10-01T01:05:00Z'));
    expect(store.months.get(`${APPLICATION}|2026-09`)).toEqual(closed);
  });

  it('prices nothing when fee_schedule has no api_overage row, and says so', async () => {
    const store = new UsageFakeStore();
    store.daily = [september(1, 50)];
    const { rollup } = rollupWith(store, null);
    await rollup.run(new Date('2026-09-26T10:05:00Z'));
    expect(store.months.get(`${APPLICATION}|2026-09`)).toMatchObject({
      overageCalls: 45,
      overageAmountMinor: 0,
      feeScheduleId: null,
    });
  });
});
