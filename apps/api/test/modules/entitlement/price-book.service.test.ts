/**
 * `PriceBookService` and its admin controller (TASK-092c · `MON-3`; ADR-123).
 *
 * The integration suite proves the `plan_prices_frozen` trigger and the one
 * running test per plan; this file proves the refusals the service raises
 * *before* the database would — each one a console's 400/404/409 rather than
 * a 500 — and that "now" is the database's clock, not the API's.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PriceRowInput, PriceTestInput } from '@jeiger/contracts';

import { AdminPriceBookController } from '../../../src/modules/entitlement/pricing/admin-price-book.controller.js';
import {
  PriceBookRejectedError,
  PriceBookService,
  toPriceRow,
  toPriceTest,
} from '../../../src/modules/entitlement/pricing/price-book.service.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../../src/modules/entitlement/entities/price-book.entity.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { argOf } from '../monetization/support/mock-args.js';

const PLAN = '0c0c0c0c-0000-4000-8000-000000000001';
const TEST = '0e0e0e0e-0000-4000-8000-000000000001';
const ROW = '0f0f0f0f-0000-4000-8000-000000000001';
const ACTOR = '0d0d0d0d-0000-4000-8000-000000000001';
const DB_NOW = new Date('2026-09-10T12:00:00.000Z');
const CREATED = new Date('2026-09-01T00:00:00.000Z');

function priceRow(over: Partial<PlanPriceRow> = {}): PlanPriceRow {
  return Object.assign(new PlanPriceRow(), {
    id: ROW,
    planId: PLAN,
    country: null,
    platform: null,
    currency: 'GBP',
    amount: 800,
    introAmount: null,
    introPeriods: null,
    priceTestId: null,
    variant: null,
    effectiveFrom: new Date('2026-09-01T00:00:00.000Z'),
    effectiveUntil: null,
    createdBy: ACTOR,
    createdAt: CREATED,
    ...over,
  });
}

function testRow(over: Partial<PriceTestRow> = {}): PriceTestRow {
  return Object.assign(new PriceTestRow(), {
    id: TEST,
    key: 'spring',
    planId: PLAN,
    name: 'Spring',
    status: 'draft' as const,
    variants: [
      { key: 'control', weightBps: 5000 },
      { key: 'cheap', weightBps: 5000 },
    ],
    startedAt: null,
    endedAt: null,
    createdBy: ACTOR,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  });
}

interface Repo<T> {
  find: ReturnType<typeof vi.fn>;
  findOne: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  create: (value: Partial<T>) => T;
  delete: ReturnType<typeof vi.fn>;
}

function repo<T extends object>(make: () => T): Repo<T> {
  return {
    find: vi.fn(async () => []),
    findOne: vi.fn(async () => null),
    save: vi.fn(async (value: T) => value),
    create: (value: Partial<T>) =>
      Object.assign(make(), { id: 'new-id', createdAt: CREATED, updatedAt: CREATED }, value),
    delete: vi.fn(async () => ({ affected: 1 })),
  };
}

interface Options {
  readonly plan?: Record<string, unknown> | null;
  readonly now?: Date | null;
}

function harness(options: Options = {}) {
  const plan =
    options.plan === undefined
      ? { id: PLAN, interval: 'monthly', geoPricingJson: {} }
      : options.plan;
  const plans = { findOne: vi.fn(async () => plan) };
  const prices = repo(() => new PlanPriceRow());
  const tests = repo(() => new PriceTestRow());
  const nowRows = options.now === null ? [] : [{ now: options.now ?? DB_NOW }];
  const manager = {
    query: vi.fn(async () => nowRows),
    getRepository: (target: unknown) => (target === PlanPriceRow ? prices : tests),
  };
  const dataSource = {
    manager,
    transaction: vi.fn(async (work: (m: typeof manager) => Promise<unknown>) => work(manager)),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const pricing = {
    quote: vi.fn(
      async (_plan: string, _context: { country?: string; platform: string }) => null as unknown,
    ),
  };
  const config = { get: vi.fn(async () => 500) };
  const service = new PriceBookService(
    plans as never,
    prices as never,
    tests as never,
    dataSource as never,
    audit as never,
    pricing as never,
    config as never,
  );
  return { service, plans, prices, tests, manager, dataSource, audit, pricing, config };
}

async function reason(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof PriceBookRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

const INPUT: PriceRowInput = { currency: 'GBP', amount: 900 };

describe('PriceBookService — mappers', () => {
  it('maps a row, an intro needing both halves', () => {
    expect(toPriceRow(priceRow())).toMatchObject({
      id: ROW,
      intro: null,
      effectiveUntil: null,
      createdAt: CREATED.toISOString(),
    });
    expect(toPriceRow(priceRow({ introAmount: 400, introPeriods: null })).intro).toBeNull();
    expect(
      toPriceRow(
        priceRow({
          introAmount: 400,
          introPeriods: 3,
          effectiveUntil: new Date('2026-12-01T00:00:00.000Z'),
        }),
      ),
    ).toMatchObject({
      intro: { amount: 400, periods: 3 },
      effectiveUntil: '2026-12-01T00:00:00.000Z',
    });
  });

  it('maps a test with and without its instants', () => {
    expect(toPriceTest(testRow())).toMatchObject({ startedAt: null, endedAt: null });
    expect(toPriceTest(testRow({ startedAt: DB_NOW, endedAt: DB_NOW }))).toMatchObject({
      startedAt: DB_NOW.toISOString(),
      endedAt: DB_NOW.toISOString(),
    });
  });
});

describe('PriceBookService.list', () => {
  it('lists newest first, and 404s a plan that does not exist', async () => {
    const h = harness();
    h.prices.find.mockResolvedValueOnce([priceRow()]);
    expect(await h.service.list(PLAN)).toHaveLength(1);
    expect(h.prices.find).toHaveBeenCalledWith({
      where: { planId: PLAN },
      order: { effectiveFrom: 'DESC', createdAt: 'DESC' },
    });
    expect(await reason(harness({ plan: null }).service.list(PLAN))).toBe('not_found');
  });
});

describe('PriceBookService.schedule', () => {
  it('starts now by the database’s clock and audits the write', async () => {
    const h = harness();
    const row = await h.service.schedule(PLAN, INPUT, ACTOR);
    expect(row).toMatchObject({
      planId: PLAN,
      amount: 900,
      country: null,
      platform: null,
      intro: null,
      priceTestId: null,
      variant: null,
      effectiveFrom: DB_NOW.toISOString(),
      effectiveUntil: null,
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR, before: null }),
      h.manager,
    );
  });

  it('falls back to the API clock when the database answers no row', async () => {
    const h = harness({ now: null });
    const row = await h.service.schedule(PLAN, INPUT, null);
    expect(Date.parse(row.effectiveFrom)).toBeGreaterThan(0);
  });

  it('carries every optional column through', async () => {
    const h = harness();
    h.tests.findOne.mockResolvedValueOnce(testRow({ status: 'running' }));
    const row = await h.service.schedule(
      PLAN,
      {
        currency: 'GBP',
        amount: 900,
        country: 'GB',
        platform: 'apple',
        intro: { amount: 400, periods: 2 },
        priceTestId: TEST,
        variant: 'cheap',
        effectiveFrom: '2026-10-01T00:00:00.000Z',
        effectiveUntil: '2026-11-01T00:00:00.000Z',
      },
      ACTOR,
    );
    expect(row).toMatchObject({
      country: 'GB',
      platform: 'apple',
      intro: { amount: 400, periods: 2 },
      priceTestId: TEST,
      variant: 'cheap',
      effectiveFrom: '2026-10-01T00:00:00.000Z',
      effectiveUntil: '2026-11-01T00:00:00.000Z',
    });
  });

  it('refuses an intro on a plan whose interval cannot express one', async () => {
    const h = harness({ plan: { id: PLAN, interval: 'weekly', geoPricingJson: {} } });
    expect(
      await reason(h.service.schedule(PLAN, { ...INPUT, intro: { amount: 1, periods: 1 } }, ACTOR)),
    ).toBe('invalid');
  });

  it('refuses a test that is missing, on another plan, ended, or lacks the variant', async () => {
    const withTest = { ...INPUT, priceTestId: TEST, variant: 'cheap' };
    const h = harness();
    expect(await reason(h.service.schedule(PLAN, withTest, ACTOR))).toBe('invalid');
    h.tests.findOne.mockResolvedValueOnce(testRow({ planId: 'other' }));
    expect(await reason(h.service.schedule(PLAN, withTest, ACTOR))).toBe('invalid');
    h.tests.findOne.mockResolvedValueOnce(testRow({ status: 'ended' }));
    expect(await reason(h.service.schedule(PLAN, withTest, ACTOR))).toBe('conflict');
    h.tests.findOne.mockResolvedValueOnce(testRow());
    expect(await reason(h.service.schedule(PLAN, { ...withTest, variant: 'nope' }, ACTOR))).toBe(
      'invalid',
    );
    expect(h.dataSource.transaction).not.toHaveBeenCalled();
  });

  it('refuses a start in the past beyond the slack, and an end not after the start', async () => {
    const h = harness();
    expect(
      await reason(
        h.service.schedule(PLAN, { ...INPUT, effectiveFrom: '2026-09-10T11:58:00.000Z' }, ACTOR),
      ),
    ).toBe('invalid');
    // Inside the minute's slack is still now.
    await h.service.schedule(PLAN, { ...INPUT, effectiveFrom: '2026-09-10T11:59:30.000Z' }, ACTOR);
    expect(
      await reason(
        h.service.schedule(PLAN, { ...INPUT, effectiveUntil: DB_NOW.toISOString() }, ACTOR),
      ),
    ).toBe('invalid');
  });
});

describe('PriceBookService.end', () => {
  const until = new Date('2026-10-01T00:00:00.000Z');

  it('ends a live price and audits before and after', async () => {
    const h = harness();
    h.prices.findOne.mockResolvedValueOnce(priceRow());
    const row = await h.service.end(PLAN, ROW, until, ACTOR);
    expect(row.effectiveUntil).toBe(until.toISOString());
    const audit = argOf(h.audit.record, 0) as { before: { effectiveUntil: unknown } };
    expect(audit.before.effectiveUntil).toBeNull();
  });

  it('refuses a missing, already-ended, past or pre-start end', async () => {
    const h = harness();
    expect(await reason(h.service.end(PLAN, ROW, until, ACTOR))).toBe('not_found');
    h.prices.findOne.mockResolvedValueOnce(priceRow({ effectiveUntil: DB_NOW }));
    expect(await reason(h.service.end(PLAN, ROW, until, ACTOR))).toBe('conflict');
    h.prices.findOne.mockResolvedValueOnce(priceRow({ effectiveUntil: until }));
    expect(
      await reason(h.service.end(PLAN, ROW, new Date('2026-09-01T00:00:00.000Z'), ACTOR)),
    ).toBe('invalid');
    h.prices.findOne.mockResolvedValueOnce(
      priceRow({ effectiveFrom: new Date('2026-11-01T00:00:00.000Z') }),
    );
    expect(await reason(h.service.end(PLAN, ROW, until, ACTOR))).toBe('invalid');
  });
});

describe('PriceBookService.withdraw', () => {
  it('deletes a price that has not started, auditing it first', async () => {
    const h = harness();
    h.prices.findOne.mockResolvedValueOnce(
      priceRow({ effectiveFrom: new Date('2026-10-01T00:00:00.000Z') }),
    );
    await h.service.withdraw(PLAN, ROW, ACTOR);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ after: null }),
      h.manager,
    );
    expect(h.prices.delete).toHaveBeenCalledWith({ id: ROW });
  });

  it('refuses a missing price and one that has taken effect', async () => {
    const h = harness();
    expect(await reason(h.service.withdraw(PLAN, ROW, ACTOR))).toBe('not_found');
    h.prices.findOne.mockResolvedValueOnce(priceRow());
    expect(await reason(h.service.withdraw(PLAN, ROW, ACTOR))).toBe('conflict');
    expect(h.prices.delete).not.toHaveBeenCalled();
  });
});

describe('PriceBookService.quote', () => {
  it('answers null when nothing is sold, and the web platform by default', async () => {
    const h = harness();
    expect(await h.service.quote(PLAN, {})).toBeNull();
    expect(h.pricing.quote).toHaveBeenCalledWith(
      PLAN,
      expect.objectContaining({ platform: 'web' }),
    );
  });

  it('shapes a resolved price for the console', async () => {
    const h = harness();
    h.pricing.quote.mockResolvedValueOnce({
      amount: 400,
      listAmount: 800,
      currency: 'GBP',
      introAmount: 400,
      introPeriods: 2,
      priceRowId: ROW,
      priceTest: null,
    });
    const at = new Date('2026-09-15T00:00:00.000Z');
    expect(await h.service.quote(PLAN, { country: 'GB', platform: 'google', at })).toEqual({
      planId: PLAN,
      country: 'GB',
      platform: 'google',
      at: at.toISOString(),
      amount: 400,
      listAmount: 800,
      currency: 'GBP',
      introAmount: 400,
      introPeriods: 2,
      priceRowId: ROW,
      priceTest: null,
    });
    const nowhere = await h.service.quote(PLAN, {});
    expect(nowhere).toBeNull();
  });
});

describe('PriceBookService.parity', () => {
  it('reports anywhere plus every priced country, comparing each store with the web', async () => {
    const h = harness({
      plan: { id: PLAN, interval: 'monthly', geoPricingJson: { US: { amount: 1 } } },
    });
    h.prices.find.mockResolvedValueOnce([priceRow({ country: 'GB' }), priceRow()]);
    h.pricing.quote.mockImplementation(
      async (_plan: string, context: { country?: string; platform: string }) => {
        if (context.country === 'US') {
          return context.platform === 'web' ? null : { listAmount: 100, currency: 'USD' };
        }
        if (context.platform === 'google') return null;
        return {
          listAmount: context.platform === 'apple' ? 830 : 800,
          currency: 'GBP',
        };
      },
    );
    const report = await h.service.parity(PLAN);
    expect(report.toleranceBps).toBe(500);
    expect(report.rows.map((row) => row.country)).toEqual([null, 'GB', 'US']);
    expect(report.rows[0]).toMatchObject({
      web: { amount: 800, currency: 'GBP' },
      apple: { amount: 830, currency: 'GBP' },
      google: null,
      appleWithinTolerance: true,
      googleWithinTolerance: null,
    });
    // No web price: nothing to compare with.
    expect(report.rows[2]).toMatchObject({ web: null, appleWithinTolerance: null });
  });
});

describe('PriceBookService — tests', () => {
  it('lists all tests or one plan’s', async () => {
    const h = harness();
    h.tests.find.mockResolvedValue([testRow()]);
    expect(await h.service.listTests()).toHaveLength(1);
    expect(h.tests.find).toHaveBeenLastCalledWith({ where: {}, order: { createdAt: 'DESC' } });
    await h.service.listTests(PLAN);
    expect(h.tests.find).toHaveBeenLastCalledWith({
      where: { planId: PLAN },
      order: { createdAt: 'DESC' },
    });
  });

  const INPUT_TEST: PriceTestInput = {
    key: 'spring',
    planId: PLAN,
    name: 'Spring',
    variants: [
      { key: 'control', weightBps: 5000 },
      { key: 'cheap', weightBps: 5000 },
    ],
  };

  it('creates a draft test, refusing a duplicate key', async () => {
    const h = harness();
    const created = await h.service.createTest(INPUT_TEST, ACTOR);
    expect(created).toMatchObject({ key: 'spring', status: 'draft' });
    h.tests.findOne.mockResolvedValueOnce(testRow());
    expect(await reason(h.service.createTest(INPUT_TEST, ACTOR))).toBe('conflict');
  });

  it('starts and ends a test at the database’s instant', async () => {
    const h = harness();
    h.tests.findOne.mockResolvedValueOnce(testRow());
    expect(await h.service.setTestStatus(TEST, 'running', ACTOR)).toMatchObject({
      status: 'running',
      startedAt: DB_NOW.toISOString(),
      endedAt: null,
    });
    h.tests.findOne.mockResolvedValueOnce(testRow({ status: 'running', startedAt: CREATED }));
    expect(await h.service.setTestStatus(TEST, 'ended', ACTOR)).toMatchObject({
      status: 'ended',
      endedAt: DB_NOW.toISOString(),
    });
  });

  it('refuses a missing test and a transition the table forbids', async () => {
    const h = harness();
    expect(await reason(h.service.setTestStatus(TEST, 'running', ACTOR))).toBe('not_found');
    h.tests.findOne.mockResolvedValueOnce(testRow({ status: 'ended' }));
    expect(await reason(h.service.setTestStatus(TEST, 'running', ACTOR))).toBe('conflict');
  });

  it('turns the one-running-test unique violation into a conflict, and rethrows the rest', async () => {
    const h = harness();
    h.dataSource.transaction.mockRejectedValueOnce(
      Object.assign(new Error('dup'), { driverError: { code: '23505' } }),
    );
    expect(await reason(h.service.setTestStatus(TEST, 'running', ACTOR))).toBe('conflict');
    h.dataSource.transaction.mockRejectedValueOnce(new Error('boom'));
    await expect(h.service.setTestStatus(TEST, 'running', ACTOR)).rejects.toThrow('boom');
    h.dataSource.transaction.mockRejectedValueOnce('not an object');
    await expect(h.service.setTestStatus(TEST, 'running', ACTOR)).rejects.toBe('not an object');
  });
});

function controllerWith(book: Partial<Record<keyof PriceBookService, unknown>>) {
  return new AdminPriceBookController(book as never);
}

describe('AdminPriceBookController', () => {
  const principal = { id: ACTOR } as Principal;

  it('maps a refusal to 404, 409 or 400 and rethrows anything else', async () => {
    const failing = (reasonCode: 'not_found' | 'conflict' | 'invalid') =>
      controllerWith({
        list: async () => {
          throw new PriceBookRejectedError(reasonCode, 'no');
        },
      });
    await expect(failing('not_found').list({ id: PLAN })).rejects.toBeInstanceOf(NotFoundException);
    await expect(failing('conflict').list({ id: PLAN })).rejects.toBeInstanceOf(ConflictException);
    await expect(failing('invalid').list({ id: PLAN })).rejects.toBeInstanceOf(BadRequestException);
    const broken = controllerWith({
      list: async () => {
        throw new Error('boom');
      },
    });
    await expect(broken.list({ id: PLAN })).rejects.toThrow('boom');
  });

  it('lists, ends, withdraws and reads tests through the service', async () => {
    const book = {
      list: vi.fn(async () => [toPriceRow(priceRow())]),
      end: vi.fn(async () => toPriceRow(priceRow())),
      withdraw: vi.fn(async () => undefined),
      listTests: vi.fn(async () => [toPriceTest(testRow())]),
      parity: vi.fn(async () => ({ planId: PLAN, toleranceBps: 0, rows: [] })),
      setTestStatus: vi.fn(async () => toPriceTest(testRow())),
    };
    const controller = controllerWith(book);
    expect((await controller.list({ id: PLAN })).items).toHaveLength(1);
    await controller.end(
      principal,
      { id: PLAN, priceId: ROW },
      { effectiveUntil: '2026-10-01T00:00:00.000Z' },
    );
    expect(book.end).toHaveBeenCalledWith(PLAN, ROW, new Date('2026-10-01T00:00:00.000Z'), ACTOR);
    await controller.withdraw(principal, { id: PLAN, priceId: ROW });
    expect(book.withdraw).toHaveBeenCalledWith(PLAN, ROW, ACTOR);
    expect((await controller.tests({ planId: PLAN })).items).toHaveLength(1);
    expect(await controller.parity({ planId: PLAN })).toMatchObject({ planId: PLAN });
    await controller.setStatus(principal, { testId: TEST }, { status: 'ended' });
    expect(book.setTestStatus).toHaveBeenCalledWith(TEST, 'ended', ACTOR);
  });

  it('parses a price with only the fields sent, and 400s one the schema refuses', async () => {
    const book = { schedule: vi.fn(async () => toPriceRow(priceRow())) };
    const controller = controllerWith(book);
    await controller.schedule(principal, { id: PLAN }, {
      currency: 'GBP',
      amount: 900,
      country: undefined,
    } as never);
    expect(book.schedule).toHaveBeenCalledWith(PLAN, { currency: 'GBP', amount: 900 }, ACTOR);

    const refused = await controller
      .schedule(principal, { id: PLAN }, { currency: 'GBP', amount: -1 } as never)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BadRequestException);
    const body = (refused as BadRequestException).getResponse() as {
      fieldErrors: { path: string }[];
    };
    expect(body.fieldErrors.map((error) => error.path)).toContain('amount');
  });

  it('creates a test through the schema', async () => {
    const book = { createTest: vi.fn(async () => toPriceTest(testRow())) };
    const controller = controllerWith(book);
    await controller.createTest(principal, {
      key: 'spring',
      planId: PLAN,
      name: 'Spring',
      variants: [
        { key: 'control', weightBps: 5000 },
        { key: 'cheap', weightBps: 5000 },
      ],
    } as never);
    expect(book.createTest).toHaveBeenCalledOnce();
  });

  it('quotes with an optional instant, 404ing a plan not sold to that buyer', async () => {
    const quote = {
      planId: PLAN,
      country: null,
      platform: 'web',
      at: DB_NOW.toISOString(),
      amount: 1,
      listAmount: 1,
      currency: 'GBP',
      introAmount: null,
      introPeriods: null,
      priceRowId: null,
      priceTest: null,
    };
    const book = { quote: vi.fn(async () => quote as unknown) };
    const controller = controllerWith(book);
    expect(await controller.quote({ id: PLAN }, { at: DB_NOW.toISOString() } as never)).toBe(quote);
    expect(book.quote).toHaveBeenLastCalledWith(PLAN, expect.objectContaining({ at: DB_NOW }));
    book.quote.mockResolvedValueOnce(null);
    await expect(controller.quote({ id: PLAN }, {} as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(book.quote).toHaveBeenLastCalledWith(PLAN, expect.objectContaining({ at: undefined }));
  });
});
