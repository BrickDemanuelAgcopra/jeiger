/**
 * The SDK queue, the rollup's failure path, the licensee's empty list, and the
 * refusals as HTTP (TASK-107c). The rules that need a database — the CHECKs,
 * the cap under its lock, isolation, metering end to end — are
 * `sdk-licensing.integration.test.ts`'s.
 */

import { HttpException } from '@nestjs/common';
import { SDK_GATEWAY_REFUSALS, SDK_REJECTIONS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import type { AuditService } from '../../../../src/modules/config/audit.service.js';
import type { FlagsService } from '../../../../src/modules/flags/flags.service.js';
import type { SdkLicenseesPort } from '../../../../src/modules/monetization/affiliates/sdk-licensees.port.js';
import {
  SdkProcessor,
  SdkScheduler,
} from '../../../../src/modules/monetization/sdk/sdk-jobs.module.js';
import {
  SdkLicencesService,
  mayHoldLicence,
} from '../../../../src/modules/monetization/sdk/sdk-licences.service.js';
import { SdkUsageService } from '../../../../src/modules/monetization/sdk/sdk-usage.service.js';
import {
  SDK_BILLING_JOB,
  SDK_BILLING_SCHEDULER_ID,
  SDK_FLUSH_JOB,
  SDK_FLUSH_SCHEDULER_ID,
  SDK_ROLLUP_JOB,
  SDK_ROLLUP_SCHEDULER_ID,
  parseSdkDirtyMember,
} from '../../../../src/modules/monetization/sdk/sdk.constants.js';
import { gatewayHttpException, run } from '../../../../src/modules/monetization/sdk/sdk.http.js';
import type { SdkStore } from '../../../../src/modules/monetization/sdk/sdk.store.js';
import {
  SdkGatewayError,
  SdkRejectedError,
} from '../../../../src/modules/monetization/sdk/sdk.types.js';

describe('the sdk queue', () => {
  it('flushes, drains then rolls up, re-enqueues a full flush, and refuses a name it does not know', async () => {
    const added: unknown[] = [];
    const flushes = [
      { flushed: 500, more: true },
      { flushed: 2, more: false },
    ];
    let flushCalls = 0;
    const processor = new SdkProcessor(
      { add: async (...args: unknown[]) => void added.push(args) } as never,
      {
        flush: async () => {
          const answer = flushes[Math.min(flushCalls, flushes.length - 1)];
          flushCalls += 1;
          return answer;
        },
      } as never,
      { run: async () => ({ months: ['2026-10'], written: 3, failed: 0 }) } as never,
      { run: async () => ({ raised: 2, charged: 1, failed: 0, reconciled: 1 }) } as never,
    );
    const handle = (name: string) =>
      (processor as unknown as { handle(job: { name: string }): Promise<unknown> }).handle({
        name,
      });

    await expect(handle(SDK_FLUSH_JOB)).resolves.toEqual({ job: SDK_FLUSH_JOB, count: 500 });
    expect(added).toHaveLength(1);
    flushCalls = 0;
    await expect(handle(SDK_ROLLUP_JOB)).resolves.toEqual({ job: SDK_ROLLUP_JOB, count: 3 });
    expect(flushCalls).toBe(2);
    // TASK-107d: the billing run counts what it raised, charged and reconciled.
    await expect(handle(SDK_BILLING_JOB)).resolves.toEqual({ job: SDK_BILLING_JOB, count: 4 });
    await expect(handle('sdk-mystery')).rejects.toThrow(/unknown job name/u);
  });

  it('schedules every job from its key, and survives a boot that cannot', async () => {
    const upserts: unknown[] = [];
    const scheduler = new SdkScheduler(
      {
        queueFor: () => ({
          upsertJobScheduler: async (...args: unknown[]) => void upserts.push(args),
        }),
      } as never,
      {
        get: async (key: string) =>
          ({ 'sdk.flush_cron': '* * * * *', 'sdk.rollup_cron': '15 * * * *' })[key] ?? '25 * * * *',
      } as never,
    );
    await scheduler.onApplicationBootstrap();
    expect(upserts).toEqual([
      [SDK_FLUSH_SCHEDULER_ID, { pattern: '* * * * *', tz: 'UTC' }, { name: SDK_FLUSH_JOB }],
      [SDK_ROLLUP_SCHEDULER_ID, { pattern: '15 * * * *', tz: 'UTC' }, { name: SDK_ROLLUP_JOB }],
      [SDK_BILLING_SCHEDULER_ID, { pattern: '25 * * * *', tz: 'UTC' }, { name: SDK_BILLING_JOB }],
    ]);
    const broken = new SdkScheduler(
      {} as never,
      {
        get: async () => {
          throw new Error('config unavailable');
        },
      } as never,
    );
    await expect(broken.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('reads only well-formed dirty members', () => {
    expect(parseSdkDirtyMember('2026-10-08|abc')).toEqual({ day: '2026-10-08', licenceId: 'abc' });
    for (const member of ['2026-10-08', '2026-10-08|a|b', 'yesterday|abc', '2026-10-08|']) {
      expect(parseSdkDirtyMember(member)).toBeNull();
    }
  });
});

describe('the rollup', () => {
  it('rolls every licence of the open months, keeps going past a failure, then fails the job', async () => {
    const rolled: string[] = [];
    const store = {
      openMonthsBefore: async () => ['2026-08'],
      licencesToRoll: async (month: string) => (month === '2026-09' ? [] : ['good', 'bad']),
      dailyBetween: async (licenceId: string, from: string) => {
        if (licenceId === 'bad') throw new Error('db down');
        rolled.push(`${licenceId}:${from}`);
        return [{ licenceId, day: from, engine: 'rps' as const, calls: 1 }];
      },
      transaction: async (work: (manager: unknown) => Promise<number>) => work({}),
      lockMonth: async () => [],
      writeMonth: async () => undefined,
    } as unknown as SdkStore;
    await expect(new SdkUsageService(store).run(new Date('2026-10-08T12:00:00Z'))).rejects.toThrow(
      /failed for 2 licence-month/u,
    );
    expect(rolled).toEqual(['good:2026-08-01', 'good:2026-10-01']);
  });

  it('writes nothing over a closed month, and zeroes an engine whose days are gone', async () => {
    const written: unknown[] = [];
    const storeFor = (existing: unknown[]) =>
      ({
        dailyBetween: async () => [],
        transaction: async (work: (manager: unknown) => Promise<number>) => work({}),
        lockMonth: async () => existing,
        writeMonth: async (_manager: unknown, row: unknown) => void written.push(row),
      }) as unknown as SdkStore;
    const now = new Date('2026-10-08T12:00:00Z');
    expect(
      await new SdkUsageService(storeFor([{ engine: 'rps', status: 'closed' }])).rollOne(
        'l1',
        '2026-09',
        'closed',
        now,
      ),
    ).toBe(0);
    expect(written).toEqual([]);
    expect(
      await new SdkUsageService(storeFor([{ engine: 'rps', status: 'open' }])).rollOne(
        'l1',
        '2026-10',
        'open',
        now,
      ),
    ).toBe(1);
    expect(written).toEqual([
      {
        licenceId: 'l1',
        month: '2026-10',
        engine: 'rps',
        calls: 0,
        status: 'open',
        computedAt: now,
      },
    ]);
  });
});

describe('the licensee', () => {
  it('is a live business integration partner and nothing else', () => {
    const base = {
      partnerId: 'p',
      kind: 'integration' as const,
      state: 'active' as const,
      name: 'x',
      businessId: 'b',
    };
    expect(mayHoldLicence(base)).toBe(true);
    expect(mayHoldLicence({ ...base, state: 'pending' })).toBe(true);
    expect(mayHoldLicence({ ...base, state: 'terminated' })).toBe(false);
    expect(mayHoldLicence({ ...base, kind: 'brand' })).toBe(false);
    expect(mayHoldLicence({ ...base, businessId: null })).toBe(false);
    expect(mayHoldLicence(null)).toBe(false);
  });

  it('lists nothing for a business that is no licensee, without reading licences', async () => {
    const licensees: SdkLicenseesPort = {
      partner: async () => null,
      partnerOfBusiness: async () => ({
        partnerId: 'p',
        kind: 'affiliate',
        state: 'active',
        name: 'x',
        businessId: 'b',
      }),
    };
    const store = {
      licences: async () => {
        throw new Error('must not be read');
      },
    } as unknown as SdkStore;
    const service = new SdkLicencesService(
      store,
      {} as AuditService,
      {} as FlagsService,
      licensees,
    );
    await expect(service.heldList('b', { after: null, limit: 10 })).resolves.toEqual({
      items: [],
      nextAfter: null,
    });
  });
});

describe('refusals as HTTP', () => {
  it('maps every licence-manager refusal', async () => {
    const statuses = Object.fromEntries(
      await Promise.all(
        SDK_REJECTIONS.map(async (reason) => {
          const error = await run(async () => {
            throw new SdkRejectedError(reason, 'no');
          }).catch((caught: unknown) => caught);
          return [reason, (error as HttpException).getStatus()];
        }),
      ),
    );
    expect(statuses).toEqual({
      not_found: 404,
      invalid: 400,
      invalid_transition: 409,
      reason_required: 400,
      switched_off: 403,
      not_licensee: 409,
      licensee_not_active: 409,
      licence_ended: 409,
      too_many_keys: 409,
      already_revoked: 409,
      // TASK-107d: billing.
      no_payment_method: 409,
      not_billing_member: 409,
      not_payable: 409,
      already_declared: 409,
      month_not_billable: 409,
      payments_frozen: 409,
      unknown_method: 409,
      payments_unavailable: 503,
    });
    await expect(
      run(async () => {
        throw new Error('not ours');
      }),
    ).rejects.toThrow('not ours');
  });

  it('maps every gateway refusal, the switch as `flag`', () => {
    const answers = Object.fromEntries(
      SDK_GATEWAY_REFUSALS.map((reason) => {
        const exception = gatewayHttpException(new SdkGatewayError(reason, 'no'));
        return [
          reason,
          [exception.getStatus(), (exception.getResponse() as { reason: string }).reason],
        ];
      }),
    );
    expect(answers).toEqual({
      switched_off: [403, 'flag'],
      invalid_credential: [401, 'invalid_credential'],
      licence_not_in_force: [403, 'licence_not_in_force'],
      past_due: [402, 'past_due'],
      licensee_not_active: [403, 'licensee_not_active'],
      engine_not_licensed: [403, 'engine_not_licensed'],
      address_not_allowed: [403, 'address_not_allowed'],
      rate_limited: [429, 'rate_limited'],
      unmetered: [503, 'unmetered'],
    });
  });
});
