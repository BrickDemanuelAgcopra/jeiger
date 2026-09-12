/* oxlint-disable no-await-in-loop -- the loops here write to PostgreSQL in an
   order the assertions depend on; running them together would make the version
   numbers and the aggregate totals nondeterministic. */
/**
 * `modules/ai` against a real PostgreSQL — `AI-1` (P27 · TASK-027).
 *
 * The four acceptance criteria are unit tests, because all four are statements
 * about the *rules* around a model and none of them needs a database. What
 * needs one is the set of properties a fake cannot have:
 *
 * 1. **`ai_prompts_one_active_per_key`** — a partial unique index makes "two
 *    live versions of one prompt" unexpressible, rather than something a
 *    service is trusted to avoid. Asserted directly, and then through
 *    `PromptStore.activate`, which has to deactivate before it activates
 *    *because* of it.
 * 2. **`ai_prompts_key_version_unique`** — a version is never rewritten, and
 *    `createVersion`'s `pessimistic_write` lock is what makes two concurrent
 *    writers get versions 2 and 3 rather than one 500.
 * 3. **The daily upsert adds under concurrency.** `INSERT … ON CONFLICT … DO
 *    UPDATE SET calls = calls + 1` against the *expression* index, which is the
 *    only form that works when `user_id` is nullable — two NULLs are distinct
 *    in a unique index, so an unattributed call would otherwise insert a new
 *    row every time. Ten concurrent calls must produce one row with ten.
 * 4. **`errors <= calls`** and the non-negative CHECKs — invariants the
 *    console's error *rate* is computed from.
 * 5. **The erasure detach merges** rather than nulls. Nulling would collide on
 *    the expression index with an existing unattributed row for the same day,
 *    prompt and model; the merge is what both detaches and keeps the totals
 *    right. This is the one that a unit test genuinely cannot check.
 * 6. **A freshly migrated database refuses every call** — `ai_prompts` ships
 *    empty, which is the reversible direction and what makes `ai.enabled`
 *    defaulting to true safe.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateAiTables1789002000000 } from '../../src/migrations/1789002000000-CreateAiTables.js';
import { AiPromptRow, AiUsageDailyRow } from '../../src/modules/ai/entities/ai.entity.js';
import { PromptStore } from '../../src/modules/ai/prompts/prompt.store.js';
import { UsageStore } from '../../src/modules/ai/usage/usage.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000027a';
const BOB = 'bbbbbbbb-0000-4000-8000-00000000027b';
const ADMIN = 'cccccccc-0000-4000-8000-00000000027c';
const DAY = '2026-09-10';

let dataSource: DataSource;
let prompts: PromptStore;
let usage: UsageStore;

const promptInput = {
  capability: 'chat' as const,
  template: 'Summarise: {{text}}',
  params: { stopSequences: [] },
  guardrails: { scrubPii: [], denyInput: [], denyOutput: [] },
  featureKey: 'ai.assistant' as const,
};

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();

  // Each integration file owns the database while it runs (`fileParallelism`
  // is off), so it starts from an empty schema.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');

  const runner = dataSource.createQueryRunner();
  // `modules/ai` references no other module's table, which is why this is the
  // only migration the file needs. That is the module boundary showing up as a
  // property of the schema.
  await new CreateAiTables1789002000000().up(runner);
  await runner.release();

  prompts = new PromptStore(dataSource.getRepository(AiPromptRow));
  usage = new UsageStore(dataSource.getRepository(AiUsageDailyRow), dataSource);
});

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  // `DELETE` rather than `TRUNCATE`: the P26 lesson about tables with triggers,
  // and it costs nothing at this size.
  await dataSource.query('DELETE FROM ai_usage_daily');
  await dataSource.query('DELETE FROM ai_prompts');
});

describe('a freshly migrated database', () => {
  it('ships `ai_prompts` empty, so every call refuses before a provider', async () => {
    // Property 6. The reversible direction: nothing runs until somebody writes
    // a prompt and turns it on.
    expect(await prompts.findActive('anything')).toBeNull();
    expect(await prompts.listActive()).toEqual([]);
  });
});

describe('ai_prompts', () => {
  it('assigns versions in sequence', async () => {
    for (let index = 0; index < 3; index += 1) {
      await dataSource.transaction((manager) =>
        prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
      );
    }

    expect((await prompts.history('test.summarise')).map((row) => row.version)).toEqual([3, 2, 1]);
  });

  it('assigns distinct versions to two concurrent writers', async () => {
    // Property 2. Without the `pessimistic_write` lock on `MAX(version)` both
    // would read 0 and both would try to write 1 — and one would lose to the
    // unique index with a 500 rather than getting version 2.
    const [first, second] = await Promise.all([
      dataSource.transaction((manager) =>
        prompts.createVersion(manager, 'test.race', promptInput, ADMIN),
      ),
      dataSource.transaction((manager) =>
        prompts.createVersion(manager, 'test.race', promptInput, ADMIN),
      ),
    ]);

    expect([first.version, second.version].toSorted()).toEqual([1, 2]);
  });

  it('refuses a second row with the same key and version', async () => {
    await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );

    await expect(
      dataSource.query(
        `INSERT INTO ai_prompts (key, version, capability, template, params, guardrails_json, feature_key)
         VALUES ('test.summarise', 1, 'chat', 'x', '{}'::jsonb, '{}'::jsonb, 'ai.assistant')`,
      ),
    ).rejects.toThrow(/ai_prompts_key_version_unique/u);
  });

  it('writes a version inactive, so a typo is not a production change', async () => {
    const created = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );

    expect(created.active).toBe(false);
    expect(await prompts.findActive('test.summarise')).toBeNull();
  });

  it('makes two live versions of one key unexpressible', async () => {
    // Property 1, asserted against the index itself rather than through the
    // service that respects it.
    const first = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );
    const second = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );

    await dataSource.query('UPDATE ai_prompts SET active = true WHERE id = $1', [first.id]);

    await expect(
      dataSource.query('UPDATE ai_prompts SET active = true WHERE id = $1', [second.id]),
    ).rejects.toThrow(/ai_prompts_one_active_per_key/u);
  });

  it('permits many *inactive* versions of one key, which is the whole history', async () => {
    // The index is partial — `WHERE active` — so it constrains only the live
    // row. A plain unique index on `key` would make version history impossible.
    for (let index = 0; index < 5; index += 1) {
      await dataSource.transaction((manager) =>
        prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
      );
    }

    expect(await prompts.history('test.summarise')).toHaveLength(5);
  });

  it('activates by deactivating first, in one transaction', async () => {
    const first = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );
    const second = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );

    await dataSource.transaction((manager) => prompts.activate(manager, first.id, ADMIN));
    await dataSource.transaction((manager) => prompts.activate(manager, second.id, ADMIN));

    const active = await prompts.findActive('test.summarise');
    expect(active?.id).toBe(second.id);
    expect(await prompts.listActive()).toHaveLength(1);
  });

  it('turns a key off entirely, which is the per-prompt kill switch', async () => {
    const created = await dataSource.transaction((manager) =>
      prompts.createVersion(manager, 'test.summarise', promptInput, ADMIN),
    );
    await dataSource.transaction((manager) => prompts.activate(manager, created.id, ADMIN));

    const affected = await dataSource.transaction((manager) =>
      prompts.deactivateKey(manager, 'test.summarise', ADMIN),
    );

    expect(affected).toBe(1);
    expect(await prompts.findActive('test.summarise')).toBeNull();
    // The version is still there. Nothing is ever destroyed.
    expect(await prompts.history('test.summarise')).toHaveLength(1);
  });

  it('refuses a capability outside the contract’s closed list', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO ai_prompts (key, version, capability, template, params, guardrails_json, feature_key)
         VALUES ('test.bad', 1, 'telepathy', 'x', '{}'::jsonb, '{}'::jsonb, 'ai.assistant')`,
      ),
    ).rejects.toThrow(/capability/u);
  });
});

describe('ai_usage_daily', () => {
  const increment = (overrides: Partial<Parameters<UsageStore['increment']>[0]> = {}) => ({
    day: DAY,
    userId: ALICE as string | null,
    promptKey: 'test.summarise',
    model: 'model-1',
    inputTokens: 100,
    outputTokens: 50,
    costMicros: 1_000,
    currency: 'USD' as const,
    failed: false,
    ...overrides,
  });

  it('adds ten concurrent calls onto one row', async () => {
    // Property 3. A read-modify-write would lose some of these silently, which
    // is the worst failure a counter can have: nothing downstream can tell an
    // undercount from low usage.
    await Promise.all(Array.from({ length: 10 }, () => usage.increment(increment())));

    const rows = await usage.listBetween(DAY, DAY);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.calls).toBe(10);
    expect(Number(rows[0]?.inputTokens)).toBe(1_000);
    expect(Number(rows[0]?.costMicros)).toBe(10_000);
  });

  it('collapses unattributed calls onto one row rather than one row each', async () => {
    // The reason the conflict target is `COALESCE(user_id, '000…')` and not
    // `user_id`: two NULLs are distinct in a unique index.
    await Promise.all(
      Array.from({ length: 5 }, () => usage.increment(increment({ userId: null }))),
    );

    const rows = await usage.listBetween(DAY, DAY);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBeNull();
    expect(rows[0]?.calls).toBe(5);
  });

  it('keeps two accounts, two prompts and two models apart', async () => {
    await usage.increment(increment());
    await usage.increment(increment({ userId: BOB }));
    await usage.increment(increment({ promptKey: 'test.other' }));
    await usage.increment(increment({ model: 'model-2' }));

    expect(await usage.listBetween(DAY, DAY)).toHaveLength(4);
  });

  it('counts a failure in both `calls` and `errors`', async () => {
    await usage.increment(increment());
    await usage.increment(increment({ failed: true }));

    const [row] = await usage.listBetween(DAY, DAY);
    expect(row).toMatchObject({ calls: 2, errors: 1 });
  });

  it('makes more errors than calls unexpressible', async () => {
    // Property 4. Otherwise the console's error *rate* could exceed 1.
    await usage.increment(increment());

    await expect(
      dataSource.query(`UPDATE ai_usage_daily SET errors = 5 WHERE prompt_key = 'test.summarise'`),
    ).rejects.toThrow(/ai_usage_daily_errors_check/u);
  });

  it('makes a negative counter unexpressible', async () => {
    await usage.increment(increment());

    await expect(dataSource.query(`UPDATE ai_usage_daily SET cost_micros = -1`)).rejects.toThrow(
      /ai_usage_daily_counts_check/u,
    );
  });

  it('counts only today’s calls for one account and prompt', async () => {
    await usage.increment(increment());
    await usage.increment(increment());
    await usage.increment(increment({ day: '2026-09-09' }));
    await usage.increment(increment({ userId: BOB }));

    expect(await usage.callsToday(DAY, ALICE, 'test.summarise')).toBe(2);
    expect(await usage.callsToday(DAY, BOB, 'test.summarise')).toBe(1);
    expect(await usage.callsToday(DAY, null, 'test.summarise')).toBe(0);
  });
});

describe('the AUTH-6 detach', () => {
  const increment = (overrides: Record<string, unknown> = {}) =>
    usage.increment({
      day: DAY,
      userId: ALICE,
      promptKey: 'test.summarise',
      model: 'model-1',
      inputTokens: 100,
      outputTokens: 50,
      costMicros: 1_000,
      currency: 'USD',
      failed: false,
      ...overrides,
    } as Parameters<UsageStore['increment']>[0]);

  it('detaches the account and keeps the counters', async () => {
    await increment();
    await increment();

    const detached = await usage.detachFrom(ALICE);

    expect(detached).toBe(1);
    expect(await usage.listFor(ALICE)).toEqual([]);

    const [row] = await usage.listBetween(DAY, DAY);
    expect(row?.userId).toBeNull();
    expect(row?.calls).toBe(2);
  });

  it('merges onto an existing unattributed row rather than colliding with it', async () => {
    // Property 5, and the one a unit test cannot reach. A plain
    // `SET user_id = NULL` would violate the expression index here.
    await increment({ userId: null });
    await increment();
    await increment();

    await usage.detachFrom(ALICE);

    const rows = await usage.listBetween(DAY, DAY);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: null, calls: 3 });
    expect(Number(rows[0]?.costMicros)).toBe(3_000);
  });

  it('leaves other accounts untouched', async () => {
    await increment();
    await increment({ userId: BOB });

    await usage.detachFrom(ALICE);

    expect(await usage.listFor(BOB)).toHaveLength(1);
  });

  it('is idempotent, because a redelivered erasure must succeed', async () => {
    await increment();

    expect(await usage.detachFrom(ALICE)).toBe(1);
    expect(await usage.detachFrom(ALICE)).toBe(0);
  });
});

describe('the retention sweep', () => {
  it('drops aggregates older than the cutoff and keeps the rest', async () => {
    for (const day of ['2024-01-01', '2026-09-09', DAY]) {
      await usage.increment({
        day,
        userId: ALICE,
        promptKey: 'test.summarise',
        model: 'model-1',
        inputTokens: 1,
        outputTokens: 0,
        costMicros: 0,
        currency: 'USD',
        failed: false,
      });
    }

    expect(await usage.deleteBefore('2026-01-01')).toBe(1);
    expect(await usage.listBetween('2000-01-01', '2030-01-01')).toHaveLength(2);
  });
});
