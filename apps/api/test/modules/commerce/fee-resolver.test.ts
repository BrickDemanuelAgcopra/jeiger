/**
 * `resolveFee` against the table — `MON-1` (P26 · TASK-026).
 *
 * The *arithmetic* and the *ladder* are pure functions with a property test over
 * them in `packages/contracts/test/fees.test.ts`. What this file asserts is the
 * three things the service adds on top, each of which is a decision rather than
 * a calculation:
 *
 * 1. the ladder's **order comes from `commerce.fee_schedule_ref`**, so an
 *    operator can disable a whole rung without deleting anybody's rows;
 * 2. a currency mismatch is **refused, never converted** — a fee schedule in USD
 *    applied to a EUR basket is a configuration bug, and converting would make
 *    it a quietly wrong number on every European invoice;
 * 3. it **fails open**: an unreachable table charges no fee rather than stopping
 *    a payment, which is the opposite of `RESTRICTIONS` and deliberately so.
 */

import { describe, expect, it, vi } from 'vitest';
import type { FeeScheduleRow } from '@jeiger/contracts';

import { FeeResolverService } from '../../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeCurrencyMismatchError } from '../../../src/modules/monetization/fees/fee.port.js';
import { fakeConfig } from './support/commerce-fakes.js';

const PARTNER = '00000000-2626-4626-8626-0000000000aa';
const PLAN = '00000000-2626-4626-8626-0000000000bb';

function row(overrides: Partial<FeeScheduleRow> = {}): FeeScheduleRow {
  return {
    id: '00000000-2626-4626-8626-000000000001',
    stream: 'commission_gift',
    region: null,
    planId: null,
    partnerId: null,
    effectiveDate: '2026-01-01T00:00:00.000Z',
    feeType: 'pct',
    value: 500,
    tiers: null,
    currency: 'USD',
    min: null,
    max: null,
    active: true,
    note: null,
    updatedBy: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A store whose `candidates` answers a fixed list. */
function storeOf(rows: readonly FeeScheduleRow[]) {
  return { candidates: vi.fn(async () => [...rows]) } as never;
}

function build(rows: readonly FeeScheduleRow[], config: Record<string, unknown> = {}) {
  return new FeeResolverService(storeOf(rows), fakeConfig(config));
}

describe('FeeResolverService', () => {
  it('charges the most specific applicable row', async () => {
    // PDD §13: partner > plan > region > global.
    const resolver = build([
      row({ id: '00000000-2626-4626-8626-00000000000a', value: 500 }),
      row({ id: '00000000-2626-4626-8626-00000000000b', partnerId: PARTNER, value: 300 }),
    ]);

    const resolved = await resolver.resolveFee(
      { stream: 'commission_gift', partnerId: PARTNER },
      10_000,
      'USD',
    );

    // 3% of 100.00, not 5%.
    expect(resolved.feeAmount).toBe(300);
    expect(resolved.row?.partnerId).toBe(PARTNER);
  });

  it('honours the ladder the config row states, not a constant', async () => {
    // The whole of feature map §39's "change monetization without redeploying",
    // applied to the *order* rather than only to the amounts.
    const resolver = build(
      [
        row({ id: '00000000-2626-4626-8626-00000000000a', value: 500 }),
        row({ id: '00000000-2626-4626-8626-00000000000b', planId: PLAN, value: 100 }),
      ],
      {
        'commerce.fee_schedule_ref': {
          table: 'fee_schedule',
          resolution_order: ['region', 'global'],
        },
      },
    );

    const resolved = await resolver.resolveFee(
      { stream: 'commission_gift', planId: PLAN },
      10_000,
      'USD',
    );

    // The plan rung is not in the order, so the global row wins.
    expect(resolved.feeAmount).toBe(500);
    expect(resolved.row?.planId).toBeNull();
  });

  it('refuses a currency mismatch rather than converting it', async () => {
    const resolver = build([row({ currency: 'USD' })]);
    await expect(
      resolver.resolveFee({ stream: 'commission_gift' }, 10_000, 'EUR'),
    ).rejects.toBeInstanceOf(FeeCurrencyMismatchError);
  });

  it('charges no fee when the table is empty', async () => {
    // `fee_schedule` ships empty. A platform with no monetization configured
    // must still be able to take a payment.
    const resolver = build([]);
    const resolved = await resolver.resolveFee({ stream: 'commission_gift' }, 10_000, 'USD');

    expect(resolved).toEqual({
      feeAmount: 0,
      rawAmount: 0,
      clampedBy: null,
      row: null,
      currency: 'USD',
    });
  });

  it('fails open: an unreachable table charges no fee rather than blocking a payment', async () => {
    // The opposite of `RESTRICTIONS`, and deliberately: a fee that fails to
    // resolve costs a commission; failing closed would stop people paying each
    // other during a database blip.
    const broken = {
      candidates: vi.fn(async () => {
        throw new Error('connection terminated unexpectedly');
      }),
    } as never;

    const resolver = new FeeResolverService(broken, fakeConfig());
    const resolved = await resolver.resolveFee({ stream: 'commission_gift' }, 10_000, 'USD');

    expect(resolved.feeAmount).toBe(0);
    expect(resolved.row).toBeNull();
  });

  it('explains the whole ladder, not only the winner', async () => {
    // The console's "why was I charged this" panel: an operator needs to see the
    // rows the winner beat.
    const resolver = build([
      row({ id: '00000000-2626-4626-8626-00000000000a', value: 500 }),
      row({ id: '00000000-2626-4626-8626-00000000000b', region: 'US', value: 400 }),
      row({ id: '00000000-2626-4626-8626-00000000000c', planId: PLAN, value: 300 }),
    ]);

    const ladder = await resolver.explain({
      stream: 'commission_gift',
      region: 'US',
      planId: PLAN,
    });
    expect(ladder.map((entry) => entry.value)).toEqual([300, 400, 500]);
  });

  it('applies a fee’s bounds through to the answer', async () => {
    const resolver = build([row({ feeType: 'pct', value: 500, min: 100, max: 250 })]);

    expect((await resolver.resolveFee({ stream: 'commission_gift' }, 100, 'USD')).feeAmount).toBe(
      100,
    );
    expect(
      (await resolver.resolveFee({ stream: 'commission_gift' }, 100_000, 'USD')).feeAmount,
    ).toBe(250);
  });
});
