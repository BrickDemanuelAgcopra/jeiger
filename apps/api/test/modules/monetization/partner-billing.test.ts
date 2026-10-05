/**
 * TASK-106b · partner billing's edges with fakes: the payment listener, the
 * worker's job and schedule, a run that keeps going past one failure, the
 * billing member's permission, and the controller's refusals. The arithmetic,
 * the ledger and the webhook path are `partner-billing.integration.test.ts`'s.
 */

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { PartnerBillingAccountService } from '../../../src/modules/monetization/partners/billing/partner-billing-account.service.js';
import { PartnerBillingAnnouncer } from '../../../src/modules/monetization/partners/billing/partner-billing.announcer.js';
import type { StatementRow } from '../../../src/modules/monetization/partners/billing/partner-billing.store.js';
import { PartnerPaymentListener } from '../../../src/modules/monetization/partners/billing/partner-payment.listener.js';
import { PartnerStatementsService } from '../../../src/modules/monetization/partners/billing/partner-statements.service.js';
import {
  PartnersProcessor,
  PartnersScheduler,
} from '../../../src/modules/monetization/partners/partners-jobs.module.js';
import {
  PARTNER_BILLING_JOB,
  PARTNER_BILLING_SCHEDULER_ID,
} from '../../../src/modules/monetization/partners/partners.constants.js';
import { run } from '../../../src/modules/monetization/partners/partners.http.js';
import { PartnerRejectedError } from '../../../src/modules/monetization/partners/partners.types.js';

function statement(overrides: Partial<StatementRow> = {}): StatementRow {
  return {
    id: 'statement-1',
    certificationId: 'certification-1',
    programId: 'program-1',
    businessId: 'business-1',
    month: '2026-10',
    currency: 'CAD',
    membershipMinor: 4_900,
    membershipFeeScheduleId: 'row-1',
    commissionMinor: 0,
    creditBroughtMinor: 0,
    amountMinor: 4_900,
    creditCarriedMinor: 0,
    billingUserId: 'payer',
    status: 'pending',
    attempts: 0,
    transactionId: null,
    lastError: null,
    paidAt: null,
    createdAt: new Date('2026-10-01T00:35:00Z'),
    updatedAt: new Date('2026-10-01T00:35:00Z'),
    ...overrides,
  };
}

function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return {
    id: 'event-1',
    version: 1,
    name: 'partner.payment.updated',
    occurredAt: '2026-10-01T00:00:00Z',
    actor: { type: 'system' },
    subject: { type: 'transaction', id: 'tx-1' },
    payload,
  } as DomainEventEnvelope;
}

describe('PartnerPaymentListener', () => {
  it('settles the statement the payment names, and ignores a malformed envelope', async () => {
    const settled: unknown[] = [];
    const listener = new PartnerPaymentListener({
      settled: async (...args: unknown[]) => {
        settled.push(args);
      },
    } as never);
    await listener.onPayment(
      envelope({ transactionId: 'tx-1', status: 'succeeded', reference: 'statement-1' }),
    );
    await listener.onPayment(envelope({ transactionId: 'tx-1', status: 'succeeded' }));
    await listener.onPayment({ ...envelope({}), payload: undefined } as never);
    expect(settled).toEqual([['statement-1', 'succeeded', 'tx-1']]);
  });

  it('rethrows, so a lost success is redelivered rather than dropped', async () => {
    const listener = new PartnerPaymentListener({
      settled: async () => {
        throw new Error('database down');
      },
    } as never);
    await expect(
      listener.onPayment(envelope({ transactionId: 't', status: 'failed', reference: 's' })),
    ).rejects.toThrow('database down');
  });
});

describe('the partners queue', () => {
  const queues = { add: async () => undefined } as never;

  it('runs the billing run for its one job and refuses a name it does not know', async () => {
    const runs: Date[] = [];
    const processor = new PartnersProcessor(queues, {
      run: async (now: Date) => {
        runs.push(now);
        return { raised: 2, charged: 1, failed: 0, reconciled: 1 };
      },
    } as never);
    const handle = (name: string) =>
      (processor as unknown as { handle(job: { name: string }): Promise<unknown> }).handle({
        name,
      });
    await expect(handle(PARTNER_BILLING_JOB)).resolves.toEqual({
      job: PARTNER_BILLING_JOB,
      count: 4,
    });
    expect(runs).toHaveLength(1);
    await expect(handle('partner-mystery')).rejects.toThrow(/unknown job name/u);
  });

  it('schedules the run from partners.billing_cron, and survives a boot that cannot', async () => {
    const upserts: unknown[] = [];
    const scheduler = new PartnersScheduler(
      {
        queueFor: () => ({
          upsertJobScheduler: async (...args: unknown[]) => {
            upserts.push(args);
          },
        }),
      } as never,
      {
        get: async (key: string) => (key === 'partners.billing_cron' ? '35 * * * *' : null),
      } as never,
    );
    await scheduler.onApplicationBootstrap();
    expect(upserts).toEqual([
      [
        PARTNER_BILLING_SCHEDULER_ID,
        { pattern: '35 * * * *', tz: 'UTC' },
        { name: PARTNER_BILLING_JOB },
      ],
    ]);

    const broken = new PartnersScheduler(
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

describe('PartnerStatementsService.run', () => {
  it('charges every other statement when one fails, then fails the job so the retry sees it', async () => {
    const charged: string[] = [];
    const store = {
      certificationsToBill: async () => ['certification-1'],
      pendingStatements: async () => [
        statement({ id: 'boom' }),
        statement({ id: 'fine' }),
        // An attempt in flight is reconciled, not charged again.
        statement({ id: 'inflight', attempts: 1, transactionId: 'tx-9', updatedAt: new Date() }),
      ],
      claimAttempt: async (id: string) => {
        if (id === 'boom') throw new Error('lock timeout');
        charged.push(id);
        return null;
      },
    };
    const reconciled: string[] = [];
    const service = new PartnerStatementsService(
      store as never,
      { certification: async () => null } as never,
      {} as never,
      {} as never,
      {
        statusOf: async (id: string) => {
          reconciled.push(id);
          return 'pending';
        },
      } as never,
      {} as never,
      {} as never,
    );
    await expect(service.run(new Date('2026-10-01T00:35:00Z'))).rejects.toThrow(
      /failed for 1 item/u,
    );
    expect(charged).toEqual(['fine']);
    expect(reconciled).toEqual(['tx-9']);
  });

  it('charges a claimed attempt that never reached the provider again after a day', async () => {
    const claimed: string[] = [];
    const service = new PartnerStatementsService(
      {
        certificationsToBill: async () => [],
        pendingStatements: async () => [
          statement({
            id: 'stale',
            attempts: 1,
            transactionId: null,
            updatedAt: new Date('2026-09-29T00:00:00Z'),
          }),
          statement({
            id: 'fresh',
            attempts: 1,
            transactionId: null,
            updatedAt: new Date('2026-10-01T00:00:00Z'),
          }),
        ],
        claimAttempt: async (id: string) => {
          claimed.push(id);
          return null;
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await service.run(new Date('2026-10-01T00:35:00Z'));
    expect(claimed).toEqual(['stale']);
  });
});

describe('PartnerBillingAccountService', () => {
  it('refuses a billing member who may not commit the business’s money', async () => {
    const upserts: unknown[] = [];
    const service = new PartnerBillingAccountService(
      {
        upsertAccount: async (...args: unknown[]) => upserts.push(args),
      } as never,
      { can: async () => false } as never,
      {} as never,
    );
    await expect(service.setBillingMember('business-1', 'intern')).rejects.toMatchObject({
      reason: 'billing_member_not_allowed',
    });
    expect(upserts).toEqual([]);
  });

  it('reads another business’s statement as not found', async () => {
    const service = new PartnerBillingAccountService(
      { statement: async () => statement({ businessId: 'business-2' }) } as never,
      {} as never,
      {} as never,
    );
    await expect(service.statementOf('business-1', 'statement-1')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('PartnerBillingAnnouncer', () => {
  it('tells nobody when the statement has no billing member, and never throws', async () => {
    const triggers: unknown[] = [];
    const notifications = {
      trigger: async (trigger: unknown) => {
        triggers.push(trigger);
        throw new Error('queue down');
      },
    };
    const announcer = new PartnerBillingAnnouncer(
      notifications as never,
      { program: async () => null } as never,
      { describe: async () => new Map() } as never,
    );
    await announcer.paymentFailed(statement({ billingUserId: null }));
    expect(triggers).toEqual([]);
    await expect(announcer.paymentFailed(statement())).resolves.toBeUndefined();
    expect(triggers).toEqual([
      expect.objectContaining({
        templateKey: 'business.partner_payment_failed',
        variables: {
          businessName: 'Your business',
          programName: 'the certified partner program',
          month: '2026-10',
          amount: 'CA$49.00',
        },
        idempotencyKey: 'partner-payment-failed:statement-1:0',
      }),
    ]);
  });
});

/** What `run` turns a refusal with `reason` into. */
async function statusOf(reason: PartnerRejectedError['reason']): Promise<unknown> {
  return run(async () => {
    throw new PartnerRejectedError(reason, reason);
  }).catch((error: unknown) => error);
}

describe('partner refusals over HTTP', () => {
  it('answers each billing refusal with its status', async () => {
    expect(await statusOf('unknown_method')).toBeInstanceOf(NotFoundException);
    expect(await statusOf('billing_member_not_allowed')).toBeInstanceOf(ForbiddenException);
    expect(await statusOf('payments_frozen')).toBeInstanceOf(ForbiddenException);
    expect(await statusOf('not_configured')).toBeInstanceOf(ServiceUnavailableException);
    expect(await statusOf('not_payable')).toBeInstanceOf(ConflictException);
  });
});
