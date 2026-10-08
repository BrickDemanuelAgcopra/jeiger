/**
 * TASK-107i · a brand operator's rev-share, with fakes: the `brand-rev-share`
 * queue's one job and its scheduler, a run that decides nothing while the hold
 * is unset, a root without `BRAND_OPERATORS` that pays nobody, and the routes —
 * the operator's read through `operatedBy` (another business's brand is a
 * 404), the console's list filter, and the port's refusals as 404 / 409. The
 * arithmetic is the contracts suite's; the tables, the ledger and the races are
 * `brand-rev-share.integration.test.ts`'s.
 */

import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  BRAND_REV_SHARE_JOB,
  BRAND_REV_SHARE_SCHEDULER_ID,
  BrandRevShareProcessor,
  BrandRevShareScheduler,
} from '../../../src/modules/commerce/brand-rev-share/brand-rev-share.jobs.js';
import {
  BrandPayoutNotFoundError,
  BrandPayoutNotRetryableError,
} from '../../../src/modules/commerce/brand-rev-share/brand-rev-share.port.js';
import { BrandRevShareService } from '../../../src/modules/commerce/brand-rev-share/brand-rev-share.service.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { AdminBrandPayoutsController } from '../../../src/modules/monetization/brands/admin-brand-payouts.controller.js';
import { BusinessBrandsController } from '../../../src/modules/monetization/brands/business-brands.controller.js';
import { BrandRejectedError } from '../../../src/modules/monetization/brands/brands.types.js';

describe('the brand-rev-share queue', () => {
  const queues = { add: async () => undefined } as never;

  it('runs the whole run for its one job and refuses a name it does not know', async () => {
    const runs: Date[] = [];
    const processor = new BrandRevShareProcessor(queues, {
      run: async (now: Date) => {
        runs.push(now);
        return { accrued: 4, reversed: 1, made: 2, paid: 2 };
      },
    } as never);
    const handle = (name: string) =>
      (processor as unknown as { handle(job: { name: string }): Promise<unknown> }).handle({
        name,
      });
    await expect(handle(BRAND_REV_SHARE_JOB)).resolves.toEqual({
      accrued: 4,
      reversed: 1,
      made: 2,
      paid: 2,
    });
    expect(runs).toHaveLength(1);
    await expect(handle('brand-mystery')).rejects.toThrow(/unknown job name/u);
  });

  it('schedules the run from brand.rev_share_cron, and survives a boot that cannot', async () => {
    const upserts: unknown[] = [];
    const scheduler = new BrandRevShareScheduler(
      {
        queueFor: () => ({
          upsertJobScheduler: async (...args: unknown[]) => {
            upserts.push(args);
          },
        }),
      } as never,
      {
        get: async (key: string) => (key === 'brand.rev_share_cron' ? '55 * * * *' : null),
      } as never,
    );
    await scheduler.onApplicationBootstrap();
    expect(upserts).toEqual([
      [
        BRAND_REV_SHARE_SCHEDULER_ID,
        { pattern: '55 * * * *', tz: 'UTC' },
        { name: BRAND_REV_SHARE_JOB },
      ],
    ]);
    const broken = new BrandRevShareScheduler(
      {} as never,
      {
        get: async () => {
          throw new Error('config unavailable');
        },
      } as never,
    );
    await expect(broken.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

/** A store that has nothing to accrue, and `failed` records each failure. */
function storeWith(over: Record<string, unknown>, failed: [string, string][] = []) {
  return {
    unaccruedCharges: async () => [],
    unreversedReturns: async () => [],
    candidates: async () => {
      throw new Error('candidates must not be asked');
    },
    unpaid: async () => [],
    markFailed: async (id: string, reason: string) => {
      failed.push([id, reason]);
    },
    ...over,
  } as never;
}

describe('BrandRevShareService', () => {
  it('accrues, but decides nothing while the hold is unset, and still tries what is owed', async () => {
    const tried: string[] = [];
    const service = new BrandRevShareService(
      storeWith({
        unpaid: async () => [{ id: 'payout-1' }],
        payout: async (id: string) => {
          tried.push(id);
          return null;
        },
      }),
      {
        get: async (key: string) => {
          if (key === 'brand.rev_share_hold_days') throw new ConfigValueUnavailableError(key);
          return {};
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.run(new Date('2026-10-08T00:00:00Z'))).resolves.toEqual({
      accrued: 0,
      reversed: 0,
      made: 0,
      paid: 0,
    });
    expect(tried).toEqual(['payout-1']);
  });

  it('pays nobody, and decides nothing, in a root without BRAND_OPERATORS', async () => {
    const failed: [string, string][] = [];
    const service = new BrandRevShareService(
      storeWith(
        {
          payout: async () => ({ id: 'payout-1', brandId: 'b', status: 'pending' }),
          transaction: async () => {
            throw new Error('no decision may be written');
          },
        },
        failed,
      ),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.execute('payout-1')).resolves.toBe(false);
    expect(failed).toEqual([['payout-1', 'operator_not_active']]);
    await expect(
      service.make('b', 'GBP', { holdDays: 0, minimumMinor: 1, now: new Date() }),
    ).resolves.toBeNull();
  });
});

describe('the routes', () => {
  const page = { after: undefined, limit: undefined };

  it('reads the operator’s own brand through operatedBy, so another business’s is a 404', async () => {
    const asked: unknown[] = [];
    const controller = new BusinessBrandsController(
      {
        operatedBy: async (businessId: string, brandId: string) => {
          if (businessId !== 'biz-1') throw new BrandRejectedError('not_found', 'No such brand.');
          return { id: brandId };
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {
        ofBrand: async (brandId: string, query: unknown) => {
          asked.push(brandId, query);
          return { brandId };
        },
      } as never,
    );
    await expect(
      controller.revShareOf({ businessId: 'biz-1', brandId: 'brand-1' }, page),
    ).resolves.toEqual({ brandId: 'brand-1' });
    expect(asked).toEqual(['brand-1', { after: null, limit: 25 }]);
    await expect(
      controller.revShareOf({ businessId: 'biz-2', brandId: 'brand-1' }, page),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(asked).toHaveLength(2);
  });

  it('lists by brand and status, and answers the port’s refusals as 404 and 409', async () => {
    const filters: unknown[] = [];
    let audited = 0;
    const controller = new AdminBrandPayoutsController(
      {
        list: async (filter: unknown) => {
          filters.push(filter);
          return { items: [], nextAfter: null };
        },
        retry: async (id: string) => {
          throw id === 'gone'
            ? new BrandPayoutNotFoundError(id)
            : new BrandPayoutNotRetryableError(id);
        },
      } as never,
      {
        record: async () => {
          audited += 1;
        },
      } as never,
    );
    await controller.list({ brandId: 'brand-1', status: 'failed', limit: 5 });
    expect(filters).toEqual([{ brandId: 'brand-1', status: 'failed', after: null, limit: 5 }]);
    const admin = { id: 'finance-1' } as Principal;
    await expect(controller.retry(admin, { payoutId: 'gone' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(controller.retry(admin, { payoutId: 'paid' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    // A refused retry changed nothing, so nothing is audited.
    expect(audited).toBe(0);
  });
});
