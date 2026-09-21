/**
 * The AI console's read models, and the erasure contributor.
 *
 * The assertion that matters most here is an **absence**: the confirmed P27
 * decision is that the call log holds metadata and never the prompt or response
 * text, and the only way to hold that over time is to assert that no shape this
 * module returns carries any.
 *
 * The erasure contributor is here rather than in an integration test for its
 * *policy* — detach rather than delete, and drop the account from the export —
 * which is a decision, not a SQL statement. The statement itself (the merge
 * onto the unattributed row, which the expression index makes necessary) is the
 * integration suite's.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { AI_USAGE_DIMENSIONS } from '@jeiger/contracts';

import { AiDataRightsContributor } from '../../../src/modules/ai/ai-data-rights.contributor.js';
import {
  OTHER_ACCOUNTS_KEY,
  PLATFORM_ACCOUNT_KEY,
  SLICE_KEYS,
  USAGE_TOP_ACCOUNTS,
  UsageReportService,
} from '../../../src/modules/ai/usage/usage-report.service.js';
import { UsageService } from '../../../src/modules/ai/usage/usage.service.js';
import { ALICE, FakeAnalytics, FakeUsageStore } from './support/ai-fakes.js';

/** Three days of traffic across two prompts and two models. */
async function seed(store: FakeUsageStore): Promise<void> {
  await store.increment({
    day: '2026-09-01',
    userId: ALICE,
    promptKey: 'a.summarise',
    model: 'model-1',
    inputTokens: 1_000,
    outputTokens: 500,
    costMicros: 10_500,
    currency: 'USD',
    failed: false,
  });
  await store.increment({
    day: '2026-09-01',
    userId: ALICE,
    promptKey: 'a.summarise',
    model: 'model-1',
    inputTokens: 1_000,
    outputTokens: 0,
    costMicros: 3_000,
    currency: 'USD',
    failed: true,
  });
  await store.increment({
    day: '2026-09-02',
    userId: null,
    promptKey: 'b.embed',
    model: 'model-2',
    inputTokens: 200,
    outputTokens: 0,
    costMicros: 40,
    currency: 'USD',
    failed: false,
  });
}

describe('UsageReportService', () => {
  let store: FakeUsageStore;
  let service: UsageReportService;

  beforeEach(async () => {
    store = new FakeUsageStore();
    await seed(store);
    service = new UsageReportService(store as never);
  });

  it('totals the window', async () => {
    const report = await service.report('2026-09-01', '2026-09-30');

    expect(report.totals).toMatchObject({
      calls: 3,
      errors: 1,
      inputTokens: 2_200,
      outputTokens: 500,
      costMicros: 13_540,
    });
  });

  it('slices by day, prompt and model', async () => {
    const report = await service.report('2026-09-01', '2026-09-30');

    expect(report.byDay.map((bucket) => bucket.key).toSorted()).toEqual([
      '2026-09-01',
      '2026-09-02',
    ]);
    expect(report.byPrompt.map((bucket) => bucket.key).toSorted()).toEqual([
      'a.summarise',
      'b.embed',
    ]);
    expect(report.byModel.map((bucket) => bucket.key).toSorted()).toEqual(['model-1', 'model-2']);
  });

  /*
   * P84c gave `AI_USAGE_DIMENSIONS` its first reader. The three slices above
   * had been hard-coded and the fourth — `user` — did not exist, so the
   * catalogue named a column nobody had built.
   */
  describe('byUser (P84c)', () => {
    it('slices by account, and keeps callers with none under their own key', async () => {
      const report = await service.report('2026-09-01', '2026-09-30');

      // `(platform)` is every job, the indexer and every prompt whose
      // `feature_key` is null — which on a deployment running the unattended
      // prompts is most of the bill, so omitting it would make the platform's
      // own spend invisible.
      expect(report.byUser.map((bucket) => bucket.key).toSorted()).toEqual([
        PLATFORM_ACCOUNT_KEY,
        ALICE,
      ]);
      expect(report.byUser.find((bucket) => bucket.key === ALICE)).toMatchObject({
        calls: 2,
        errors: 1,
        costMicros: 13_500,
      });
    });

    it('covers every catalogued dimension, so a fifth is a compile error not an empty column', () => {
      expect(Object.keys(SLICE_KEYS).toSorted()).toEqual([...AI_USAGE_DIMENSIONS].toSorted());
    });

    it('names the costliest accounts and sums the rest, so the column still reconciles', async () => {
      const many = new FakeUsageStore();
      for (let index = 0; index < USAGE_TOP_ACCOUNTS + 20; index += 1) {
        // Descending cost, so the cut falls in a known place.
        // oxlint-disable-next-line no-await-in-loop -- a fixture, written in order.
        await many.increment({
          day: '2026-09-01',
          userId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          promptKey: 'a.summarise',
          model: 'model-1',
          inputTokens: 1,
          outputTokens: 1,
          costMicros: 1_000 - index,
          currency: 'USD',
          failed: false,
        });
      }
      const report = await new UsageReportService(many as never).report('2026-09-01', '2026-09-30');

      expect(report.byUser).toHaveLength(USAGE_TOP_ACCOUNTS + 1);
      expect(report.byUser.at(-1)?.key).toBe(OTHER_ACCOUNTS_KEY);
      // A column of costs that does not add up to the total on the same screen
      // is a dashboard nobody can reconcile against an invoice.
      const summed = report.byUser.reduce((total, bucket) => total + bucket.costMicros, 0);
      expect(summed).toBe(report.totals.costMicros);
    });

    it('adds no remainder bucket when nothing was cut', async () => {
      const report = await service.report('2026-09-01', '2026-09-30');

      expect(report.byUser.map((bucket) => bucket.key)).not.toContain(OTHER_ACCOUNTS_KEY);
    });
  });

  it('sorts buckets by cost, because that is what a cost console is read for', async () => {
    const report = await service.report('2026-09-01', '2026-09-30');

    expect(report.byPrompt[0]?.key).toBe('a.summarise');
  });

  it('names every currency in the window, so a mixed total is visibly indicative', async () => {
    const report = await service.report('2026-09-01', '2026-09-30');

    expect(report.currencies).toEqual(['USD']);
  });

  it('excludes rows outside the window', async () => {
    const report = await service.report('2026-09-02', '2026-09-02');

    expect(report.totals.calls).toBe(1);
  });

  it('reports an error rate per prompt, worst first', async () => {
    const errors = await service.errors('2026-09-01', '2026-09-30');

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ key: 'a.summarise', errors: 1, calls: 2, errorRate: 0.5 });
  });

  it('answers an empty window with zeros rather than nothing', async () => {
    const report = await service.report('2026-01-01', '2026-01-31');

    expect(report.totals.calls).toBe(0);
    expect(report.byDay).toEqual([]);
  });

  it('returns a log of metadata and no text', async () => {
    const rows = await service.log('2026-09-01', '2026-09-30', 100);

    // Two rows for three calls: the grain is the day, account, prompt and
    // model, so the two `a.summarise` calls are one row with `calls: 2`.
    expect(rows).toHaveLength(2);
    // The claim, asserted as an absence. No key of any row is a text field.
    for (const row of rows) {
      expect(Object.keys(row).toSorted()).toEqual([
        'calls',
        'costMicros',
        'currency',
        'day',
        'errors',
        'inputTokens',
        'model',
        'outputTokens',
        'promptKey',
        'userId',
      ]);
    }
  });

  it('honours the log limit', async () => {
    expect(await service.log('2026-09-01', '2026-09-30', 1)).toHaveLength(1);
  });
});

describe('UsageService', () => {
  let store: FakeUsageStore;
  let analytics: FakeAnalytics;
  let service: UsageService;

  const record = {
    promptKey: 'a.summarise',
    promptVersion: 1,
    capability: 'chat' as const,
    provider: 'openai' as const,
    model: 'model-1',
    userId: ALICE,
    region: 'DE',
    usage: { inputTokens: 1_000, outputTokens: 500 },
    costMicros: 10_500,
    currency: 'USD' as const,
    latencyMs: 812,
    redactions: { email: 2 },
  };

  beforeEach(() => {
    store = new FakeUsageStore();
    analytics = new FakeAnalytics();
    service = new UsageService(store as never, analytics as never);
  });

  it('writes both sinks for one call', async () => {
    await service.recordCall(record);

    expect(store.increments).toHaveLength(1);
    expect(analytics.ofType('ai.completion')).toHaveLength(1);
  });

  it('writes no account into the population stream', async () => {
    // P21's rule: `analytics_events` carries no `user_id` until P89 owns an
    // erasure contributor for it. A module that wrote one anyway would be a
    // module whose rows survive an erasure, silently.
    await service.recordCall(record);

    const event = analytics.ofType('ai.completion')[0];
    expect(JSON.stringify(event)).not.toContain(ALICE);
  });

  it('publishes the redaction count and never the redacted text', async () => {
    await service.recordCall(record);

    expect(analytics.ofType('ai.completion')[0]?.properties.piiRedacted).toBe('2');
  });

  it('stringifies every property, because the column is `map<text, text>`', async () => {
    await service.recordCall(record);

    for (const value of Object.values(analytics.ofType('ai.completion')[0]?.properties ?? {})) {
      expect(typeof value).toBe('string');
    }
  });

  it('records a failed call as an error event and counts it in both columns', async () => {
    await service.recordCall({ ...record, error: 'provider_500' });

    expect(analytics.ofType('ai.error')).toHaveLength(1);
    expect(store.increments[0]?.failed).toBe(true);
  });

  it('never fails the call it is recording', async () => {
    const broken = {
      increment: async () => {
        throw new Error('postgres unreachable');
      },
    };
    service = new UsageService(broken as never, analytics as never);

    await expect(service.recordCall(record)).resolves.toBeUndefined();
    // The other sink still got it.
    expect(analytics.ofType('ai.completion')).toHaveLength(1);
  });

  it('records a refusal in the stream and not in the aggregate', async () => {
    // Nothing was spent. Counting it would put people who were correctly told
    // no into the error rate on the cost dashboard.
    await service.recordRefusal({
      promptKey: 'a.summarise',
      reason: 'prompt_limit',
      userId: ALICE,
      region: 'DE',
    });

    expect(analytics.ofType('ai.refusal')).toHaveLength(1);
    expect(store.increments).toEqual([]);
  });
});

describe('AiDataRightsContributor', () => {
  let store: FakeUsageStore;
  let registered: {
    name: string;
    erase: (userId: string) => Promise<unknown>;
    exportFor: (userId: string) => Promise<Record<string, unknown>>;
  };

  beforeEach(async () => {
    store = new FakeUsageStore();
    await seed(store);

    const registry = {
      register: (contributor: typeof registered) => {
        registered = contributor;
      },
    };
    new AiDataRightsContributor(registry as never, store as never).onModuleInit();
  });

  it('registers itself under a name the erasure job can report', () => {
    expect(registered.name).toBe('ai');
  });

  it('detaches rather than deletes, and says so in the outcome', async () => {
    // The platform still has to be able to say what it spent last quarter.
    const outcome = (await registered.erase(ALICE)) as {
      removed: Record<string, number>;
      retained: Record<string, number>;
    };

    expect(outcome.removed).toEqual({});
    expect(outcome.retained.ai_usage_daily_detached).toBe(1);
  });

  it('leaves nothing attributed to the erased account', async () => {
    await registered.erase(ALICE);

    expect(await store.listFor(ALICE)).toEqual([]);
  });

  it('is idempotent, because a redelivered erasure must succeed', async () => {
    await registered.erase(ALICE);
    const second = (await registered.erase(ALICE)) as { retained: Record<string, number> };

    expect(second.retained.ai_usage_daily_detached).toBe(0);
  });

  it('exports what the account used, without repeating its own id back at it', async () => {
    const exported = (await registered.exportFor(ALICE)) as {
      aiUsageDaily: Record<string, unknown>[];
    };

    expect(exported.aiUsageDaily).toHaveLength(1);
    expect(exported.aiUsageDaily[0]).not.toHaveProperty('userId');
    // The cost is included: it is a fact about calls they made.
    expect(exported.aiUsageDaily[0]).toHaveProperty('costMicros');
  });
});
