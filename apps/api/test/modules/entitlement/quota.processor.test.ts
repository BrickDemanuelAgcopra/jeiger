/**
 * The `quota` queue's two jobs, and the schedules that fire them (`PLAN-2`,
 * PDD §6, CLAUDE.md "nightly quota reconciliation").
 *
 * Neither job is on the correctness path — a quota counter's Redis key embeds
 * its period start, so allowances refill whether or not the worker ever runs —
 * so what these tests establish is that the *bookkeeping* is right: that credit
 * expiry reaches the durable table, that the reconciliation writes what Redis
 * says, and that a backlog larger than one batch asks for another run rather
 * than waiting for tomorrow.
 */

import { describe, expect, it, vi } from 'vitest';

import { QuotaProcessor } from '../../../src/modules/entitlement/quota/quota.processor.js';
import {
  QUOTA_RECONCILE_JOB,
  QUOTA_RESET_JOB,
} from '../../../src/modules/entitlement/quota/quota.jobs.js';
import {
  QUOTA_RECONCILE_SCHEDULER_ID,
  QUOTA_RESET_SCHEDULER_ID,
  QuotaScheduler,
} from '../../../src/modules/entitlement/quota/quota.scheduler.js';
import type { DirtyCounter } from '../../../src/modules/entitlement/quota/quota.service.js';
import { FakeConfigStore } from './support/fakes.js';

const USER = '11111111-1111-4111-8111-111111111111';

/** `QueueService`, narrowed to what the processor and the scheduler use. */
class FakeQueues {
  readonly added: { queue: string; name: string; options: unknown }[] = [];
  readonly schedulers: { id: string; repeat: unknown; template: unknown }[] = [];
  /** Set to make `queueFor` throw, standing in for a Redis outage at boot. */
  failing = false;

  async add(queue: string, name: string, _data: unknown, options: unknown): Promise<unknown> {
    this.added.push({ queue, name, options });
    return {};
  }

  queueFor(): {
    upsertJobScheduler: (id: string, repeat: unknown, template: unknown) => Promise<unknown>;
  } {
    if (this.failing) throw new Error('redis is down');
    return {
      upsertJobScheduler: async (id, repeat, template) => {
        this.schedulers.push({ id, repeat, template });
        return {};
      },
    };
  }

  async deadLetter(): Promise<void> {}
}

/** The `quotas` repository, narrowed to the one `manager.query` each job makes. */
class FakeQuotaRepository {
  readonly statements: { sql: string; parameters: unknown[] }[] = [];
  deleted: unknown[] = [];

  readonly manager = {
    query: async (sql: string, parameters: unknown[] = []): Promise<unknown[]> => {
      this.statements.push({ sql, parameters });
      return /^\s*WITH expired/u.test(sql) ? this.deleted : [];
    },
  };
}

/** `QuotaService`, narrowed to the two methods the reconciliation calls. */
class FakeQuotaService {
  dirty: DirtyCounter[] = [];
  used = 0;

  async takeDirty(count: number): Promise<DirtyCounter[]> {
    return this.dirty.splice(0, count);
  }

  async usedOf(): Promise<number> {
    return this.used;
  }
}

function build(): {
  processor: QuotaProcessor;
  queues: FakeQueues;
  quotas: FakeQuotaRepository;
  service: FakeQuotaService;
  config: FakeConfigStore;
} {
  const queues = new FakeQueues();
  const quotas = new FakeQuotaRepository();
  const service = new FakeQuotaService();
  const config = new FakeConfigStore();

  return {
    processor: new QuotaProcessor(
      queues as never,
      quotas as never,
      service as never,
      config as never,
    ),
    queues,
    quotas,
    service,
    config,
  };
}

/** The BullMQ job shape the host passes through to `handle`. */
function job(name: string): never {
  return { name, data: {}, attemptsMade: 0, opts: {} } as never;
}

describe('QuotaProcessor — quota-reset', () => {
  it('deletes rows whose period has ended, in a bounded batch', async () => {
    const { processor, quotas, config } = build();
    config.overrides.set('quota.reconcile_batch_size', 100);

    const result = await processor.process(job(QUOTA_RESET_JOB));

    expect(result).toEqual({ processed: 0, more: false });
    expect(quotas.statements[0]?.sql).toContain('resets_at <= now()');
    expect(quotas.statements[0]?.parameters).toEqual([100]);
  });

  it('deletes rather than rolling — credit expiry, made durable', async () => {
    // A row for a period the account has not touched is not information, and
    // rolling it forward would need this job to know each grant's cadence,
    // which lives in the plan rather than in the row.
    const { processor, quotas } = build();

    await processor.process(job(QUOTA_RESET_JOB));
    expect(quotas.statements[0]?.sql).toContain('DELETE FROM quotas');
    expect(quotas.statements[0]?.sql).not.toContain('UPDATE');
  });

  it('asks for another run when the batch was full', async () => {
    const { processor, quotas, queues, config } = build();
    config.overrides.set('quota.reconcile_batch_size', 2);
    quotas.deleted = [{}, {}];

    const result = await processor.process(job(QUOTA_RESET_JOB));

    expect(result).toEqual({ processed: 2, more: true });
    expect(queues.added).toHaveLength(1);
    expect(queues.added[0]).toMatchObject({ queue: 'quota', name: QUOTA_RESET_JOB });
  });

  it('does not re-enqueue when the backlog is cleared', async () => {
    const { processor, quotas, queues, config } = build();
    config.overrides.set('quota.reconcile_batch_size', 5);
    quotas.deleted = [{}];

    await processor.process(job(QUOTA_RESET_JOB));
    expect(queues.added).toEqual([]);
  });

  it('keys the continuation on the minute, so two redeliveries are one job', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T03:30:00.000Z'));

    const { processor, quotas, queues, config } = build();
    config.overrides.set('quota.reconcile_batch_size', 1);
    quotas.deleted = [{}];

    await processor.process(job(QUOTA_RESET_JOB));
    await processor.process(job(QUOTA_RESET_JOB));

    const keys = queues.added.map(
      (entry) => (entry.options as { idempotencyKey: string }).idempotencyKey,
    );
    expect(new Set(keys).size).toBe(1);
    vi.useRealTimers();
  });
});

describe('QuotaProcessor — quota-reconcile', () => {
  it('upserts one row per counter that moved', async () => {
    const { processor, quotas, service } = build();
    service.dirty = [
      {
        userId: USER,
        featureKey: 'dating.superswipe',
        periodKey: 'w2026-09-07',
        resetsAt: '2026-09-14T00:00:00.000Z',
      },
    ];
    service.used = 4;

    const result = await processor.process(job(QUOTA_RECONCILE_JOB));

    expect(result).toEqual({ processed: 1, more: false });
    expect(quotas.statements[0]?.sql).toContain('INSERT INTO quotas');
    expect(quotas.statements[0]?.parameters).toEqual([
      USER,
      'dating.superswipe',
      4,
      '2026-09-14T00:00:00.000Z',
    ]);
  });

  it('takes the higher count when two runs for one period race', async () => {
    // A lower one would be a reconciliation that undid itself.
    const { processor, quotas, service } = build();
    service.dirty = [
      {
        userId: USER,
        featureKey: 'dating.superswipe',
        periodKey: 'w2026-09-07',
        resetsAt: '2026-09-14T00:00:00.000Z',
      },
    ];

    await processor.process(job(QUOTA_RECONCILE_JOB));

    expect(quotas.statements[0]?.sql).toContain('GREATEST(quotas.used, EXCLUDED.used)');
  });

  it('writes nothing when no counter moved', async () => {
    const { processor, quotas } = build();

    const result = await processor.process(job(QUOTA_RECONCILE_JOB));
    expect(result).toEqual({ processed: 0, more: false });
    expect(quotas.statements).toEqual([]);
  });

  it('asks for another run when the batch was full', async () => {
    const { processor, service, queues, config } = build();
    config.overrides.set('quota.reconcile_batch_size', 2);
    service.dirty = [
      { userId: USER, featureKey: 'a', periodKey: 'w1', resetsAt: '2026-09-14T00:00:00.000Z' },
      { userId: USER, featureKey: 'b', periodKey: 'w1', resetsAt: '2026-09-14T00:00:00.000Z' },
    ];

    const result = await processor.process(job(QUOTA_RECONCILE_JOB));

    expect(result.more).toBe(true);
    expect(queues.added[0]).toMatchObject({ name: QUOTA_RECONCILE_JOB });
  });
});

describe('QuotaProcessor — an unknown job', () => {
  it('throws, so a producer bug reaches the dead-letter queue rather than being ignored', async () => {
    const { processor } = build();

    await expect(processor.process(job('quota-something-else'))).rejects.toThrow(
      /Unknown job "quota-something-else"/u,
    );
  });
});

describe('QuotaScheduler', () => {
  it('upserts both schedules under stable ids', async () => {
    const { queues, config } = build();
    const scheduler = new QuotaScheduler(queues as never, config as never);

    await scheduler.onApplicationBootstrap();

    expect(queues.schedulers.map((entry) => entry.id)).toEqual([
      QUOTA_RESET_SCHEDULER_ID,
      QUOTA_RECONCILE_SCHEDULER_ID,
    ]);
  });

  it('reads the patterns and the timezone from config, never from a constant', async () => {
    const { queues, config } = build();
    config.overrides.set('quota.reset_cron', '5 1 * * *');
    config.overrides.set('quota.reconcile_cron', '45 4 * * *');
    config.overrides.set('quota.reset_timezone', 'Europe/Berlin');

    await new QuotaScheduler(queues as never, config as never).onApplicationBootstrap();

    expect(queues.schedulers[0]?.repeat).toEqual({ pattern: '5 1 * * *', tz: 'Europe/Berlin' });
    expect(queues.schedulers[1]?.repeat).toEqual({ pattern: '45 4 * * *', tz: 'Europe/Berlin' });
  });

  it('names the job each schedule fires', async () => {
    const { queues, config } = build();
    await new QuotaScheduler(queues as never, config as never).onApplicationBootstrap();

    expect(queues.schedulers[0]?.template).toEqual({ name: QUOTA_RESET_JOB });
    expect(queues.schedulers[1]?.template).toEqual({ name: QUOTA_RECONCILE_JOB });
  });

  it('does not stop boot when Redis is unreachable', async () => {
    // A Redis blip at start-up must not turn one pod's restart into a pod that
    // will not start. The cost here is unusually low: neither job is on the
    // correctness path.
    const { queues, config } = build();
    queues.failing = true;

    await expect(
      new QuotaScheduler(queues as never, config as never).onApplicationBootstrap(),
    ).resolves.toBeUndefined();
  });
});
