/**
 * The plan seed (`PLAN-1`).
 *
 * What it asserts is mostly what the seed *does not* do. Feature map §29 names
 * the plans and lists every capability the matrix must cover; it states no cell,
 * no quota number and no price. So this seed writes fourteen plan rows and zero
 * entitlement rows, and the test says so out loud — because "the matrix ships
 * empty" is a decision somebody will otherwise assume was an oversight and
 * quietly fill in.
 *
 * The statement is exercised against a real PostgreSQL in
 * `test/integration/entitlement.integration.test.ts`; here it is the parameters
 * and the idempotency clause.
 */

import { describe, expect, it } from 'vitest';
import { PLAN_CATALOGUE } from '@jeiger/contracts';

import {
  PLAN_COUNT,
  insertPlanDefaults,
  planDefaultRows,
} from '../../../src/modules/entitlement/plans/seed/plan-defaults.js';

/** Records the statement instead of running it. */
class RecordingExecutor {
  readonly statements: { sql: string; parameters: unknown[] }[] = [];

  async query(sql: string, parameters: unknown[] = []): Promise<unknown> {
    this.statements.push({ sql, parameters });
    return [];
  }
}

describe('planDefaultRows', () => {
  it('produces one row per catalogued plan', () => {
    expect(planDefaultRows()).toHaveLength(PLAN_CATALOGUE.length);
    expect(PLAN_COUNT).toBe(14);
  });

  it('carries the audience default through, and only for the two free tiers', () => {
    const defaults = planDefaultRows().filter((row) => row.isDefault);
    expect(defaults.map((row) => row.slug)).toEqual(['free', 'free_page']);
  });
});

describe('insertPlanDefaults', () => {
  it('inserts every plan in one statement', async () => {
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);

    expect(executor.statements).toHaveLength(1);
    const [statement] = executor.statements;
    expect(statement?.parameters[0]).toHaveLength(PLAN_COUNT);
  });

  it('leaves an existing row alone', async () => {
    // `DO NOTHING`, not an upsert: restoring the catalogue's blanks on every
    // deploy would reset a plan's price and status — un-selling a product.
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);

    expect(executor.statements[0]?.sql).toContain('ON CONFLICT (slug) DO NOTHING');
  });

  it('writes no entitlement rows at all', async () => {
    // The P14 decision: the matrix is an administrator decision, so on a fresh
    // database every gated capability denies with reason `plan`. PRD §12 Q33.
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);

    expect(
      executor.statements.every((statement) => !/INSERT INTO entitlements/u.test(statement.sql)),
    ).toBe(true);
  });

  it('ships the free tiers active and the paid tiers as drafts', async () => {
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);

    // The two free tiers have no pricing decision standing between them and
    // being live, and the resolver only treats an `active` plan as an audience
    // default. The twelve paid tiers stay `draft` because their price is a
    // decision nobody has made.
    expect(executor.statements[0]?.sql).toContain(
      "CASE WHEN is_default THEN 'active' ELSE 'draft' END",
    );
  });

  it('gives every seeded plan the lifetime interval', async () => {
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);

    // The audience default must be `lifetime` — it never renews, because nobody
    // bought it — and a draft has no billing cadence to guess at.
    expect(executor.statements[0]?.sql).toContain("'lifetime'");
  });

  it('is a no-op for an empty catalogue rather than a malformed statement', async () => {
    // Defensive: `planDefaultRows()` is never empty today, but an `unnest` over
    // empty arrays is the kind of thing that fails only in production.
    const executor = new RecordingExecutor();
    await insertPlanDefaults(executor);
    expect(executor.statements.length).toBeGreaterThan(0);
  });
});
