/**
 * TASK-106i · affiliate payouts and the ordering reconciliation, with fakes:
 * the `affiliates` queue's one job and its scheduler, the new refusals'
 * statuses, a payout that is never sent while the hold is unset, and the
 * statement route handing a plain body to the service. The arithmetic is the
 * contracts suite's; the tables, the ledger and the races are the integration
 * suites' (`affiliate-payouts`, `restaurant-ordering`).
 */

import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import {
  AffiliatesProcessor,
  AffiliatesScheduler,
} from '../../../src/modules/monetization/affiliates/affiliates-jobs.module.js';
import {
  AFFILIATE_PAYOUT_JOB,
  AFFILIATE_PAYOUT_SCHEDULER_ID,
} from '../../../src/modules/monetization/affiliates/affiliates.constants.js';
import { AffiliatePayoutsService } from '../../../src/modules/monetization/affiliates/affiliate-payouts.service.js';
import { run } from '../../../src/modules/monetization/affiliates/affiliates.http.js';
import { AffiliateRejectedError } from '../../../src/modules/monetization/affiliates/affiliates.types.js';
import {
  AdminOrderingStatementsController,
  RecordOrderingStatementDto,
} from '../../../src/modules/restaurant/ordering/admin-ordering-statements.controller.js';
import {
  mapRestaurantError,
  RestaurantRejectedError,
} from '../../../src/modules/restaurant/restaurant.errors.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

describe('the affiliates queue', () => {
  const queues = { add: async () => undefined } as never;

  it('runs the payout run for its one job and refuses a name it does not know', async () => {
    const runs: Date[] = [];
    const processor = new AffiliatesProcessor(queues, {
      run: async (now: Date) => {
        runs.push(now);
        return { made: 2, paid: 3 };
      },
    } as never);
    const handle = (name: string) =>
      (processor as unknown as { handle(job: { name: string }): Promise<unknown> }).handle({
        name,
      });
    await expect(handle(AFFILIATE_PAYOUT_JOB)).resolves.toEqual({
      job: AFFILIATE_PAYOUT_JOB,
      count: 5,
    });
    expect(runs).toHaveLength(1);
    await expect(handle('affiliate-mystery')).rejects.toThrow(/unknown job name/u);
  });

  it('schedules the run from affiliates.payout_cron, and survives a boot that cannot', async () => {
    const upserts: unknown[] = [];
    const scheduler = new AffiliatesScheduler(
      {
        queueFor: () => ({
          upsertJobScheduler: async (...args: unknown[]) => {
            upserts.push(args);
          },
        }),
      } as never,
      {
        get: async (key: string) => (key === 'affiliates.payout_cron' ? '50 * * * *' : null),
      } as never,
    );
    await scheduler.onApplicationBootstrap();
    expect(upserts).toEqual([
      [
        AFFILIATE_PAYOUT_SCHEDULER_ID,
        { pattern: '50 * * * *', tz: 'UTC' },
        { name: AFFILIATE_PAYOUT_JOB },
      ],
    ]);
    const broken = new AffiliatesScheduler(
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

describe('AffiliatePayoutsService.run', () => {
  it('decides nothing while the hold is unset, and still tries what is already owed', async () => {
    const asked: string[] = [];
    const tried: string[] = [];
    const service = new AffiliatePayoutsService(
      {
        candidates: async () => {
          asked.push('candidates');
          return [];
        },
        unpaid: async () => [{ id: 'payout-1' }],
        payout: async (id: string) => {
          tried.push(id);
          return null;
        },
      } as never,
      {} as never,
      {
        get: async (key: string) => {
          if (key === 'affiliates.payout_hold_days') throw new ConfigValueUnavailableError(key);
          return {};
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.run(new Date('2026-10-06T00:00:00Z'))).resolves.toEqual({
      made: 0,
      paid: 0,
    });
    expect(asked).toEqual([]);
    expect(tried).toEqual(['payout-1']);
  });
});

describe('the new refusals', () => {
  it('maps the affiliate refusals to 409 and the reconciliation’s to 409 / 404', async () => {
    for (const reason of ['ordering_provider_taken', 'not_retryable'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      const error = await run(async () =>
        Promise.reject(new AffiliateRejectedError(reason, 'x')),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
    }
    for (const reason of ['no_ordering_partner', 'duplicate_statement'] as const) {
      expect(mapRestaurantError(new RestaurantRejectedError(reason, 'x'))).toBeInstanceOf(
        ConflictException,
      );
    }
    expect(mapRestaurantError(new RestaurantRejectedError('not_found', 'x'))).toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('the statement route', () => {
  it('hands the service a plain body and the recording account', async () => {
    const seen: unknown[] = [];
    const controller = new AdminOrderingStatementsController({
      record: async (body: unknown, actorId: string) => {
        seen.push(body, actorId);
        return { id: 'statement-1' };
      },
    } as never);
    const body = Object.assign(new RecordOrderingStatementDto(), {
      provider: 'courier',
      reference: 'ST-1',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
      lines: [
        {
          providerOrderId: 'o-1',
          verdict: 'accepted',
          commissionMinor: 1,
          currency: 'USD',
          note: undefined,
        },
      ],
    });
    await controller.record({ id: 'finance-1' } as Principal, body);
    expect(seen).toEqual([
      {
        provider: 'courier',
        reference: 'ST-1',
        periodStart: '2026-09-01',
        periodEnd: '2026-09-30',
        lines: [
          { providerOrderId: 'o-1', verdict: 'accepted', commissionMinor: 1, currency: 'USD' },
        ],
      },
      'finance-1',
    ]);
    expect(Object.getPrototypeOf(seen[0])).toBe(Object.prototype);
  });
});
