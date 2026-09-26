/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * The Revenue Streams read and the staging fee fixtures against PostgreSQL
 * (TASK-092d · `MON-1`, `MON-2`; PRD §12 q789).
 *
 * TASK-092d's acceptance — **every launch stream listed with its rows or as
 * unpriced; the staging seed is idempotent and writes nothing in production**:
 *
 * - every migration applied leaves `fee_schedule` empty, and the read lists all
 *   eighteen streams, every launch stream `unpriced`;
 * - the staging contributor writes a `CA` row for each launch stream and two
 *   plan variants, each with an audit row, and a rerun writes nothing;
 * - the fixtures charge what they say through the real resolver, and nothing
 *   outside `CA`;
 * - a fixture an operator deactivated stays deactivated across a rerun, and its
 *   stream reads `unpriced` again.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FEE_STREAMS } from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { StagingSeedLedger } from '../../src/infra/staging-seed/staging-seed.ledger.js';
import type { StagingSeedRegistry } from '../../src/infra/staging-seed/staging-seed.registry.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { SEED_PLAN_KIND } from '../../src/modules/entitlement/staging-seed.contributor.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeService } from '../../src/modules/monetization/fees/fee.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { MonetizationStagingSeedContributor } from '../../src/modules/monetization/staging-seed.contributor.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const AT = new Date('2026-09-26T12:00:00.000Z');

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

let dataSource: DataSource;
let fees: FeeService;
let resolver: FeeResolverService;
let contributor: MonetizationStagingSeedContributor;
const planIds: Record<string, string> = {};

function ledgerWithPlans(): StagingSeedLedger {
  const ledger = new StagingSeedLedger();
  for (const [slug, id] of Object.entries(planIds)) ledger.put(SEED_PLAN_KIND, slug, id);
  return ledger;
}

async function seedAuditRows(): Promise<number> {
  const [row] = (await dataSource.query(
    `SELECT count(*)::int AS n FROM admin_audit WHERE action = 'fee_schedule.seed'`,
  )) as { n: number }[];
  return row?.n ?? 0;
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }

  const plans = dataSource.getRepository(Plan);
  for (const [slug, audience] of [
    ['premium', 'consumer'],
    ['organizer_pro', 'organizer'],
  ] as const) {
    const existing = await plans.findOne({ where: { slug } });
    planIds[slug] =
      existing?.id ??
      (
        await plans.save(
          plans.create({ slug, audience, name: slug, interval: 'monthly', status: 'active' }),
        )
      ).id;
  }

  const store = new FeeStore(dataSource.getRepository(FeeScheduleRowEntity));
  fees = new FeeService(dataSource, store, new AuditService(dataSource));
  resolver = new FeeResolverService(store, new FakeConfigStore() as unknown as ConfigStore);
  contributor = new MonetizationStagingSeedContributor(
    { register: vi.fn() } as unknown as StagingSeedRegistry,
    fees,
  );
}, 180_000);

afterAll(async () => {
  await dataSource.destroy();
});

describe('Revenue Streams (TASK-092d)', () => {
  it('ships an empty schedule: every stream listed, every launch stream unpriced', async () => {
    const [row] = (await dataSource.query(`SELECT count(*)::int AS n FROM fee_schedule`)) as {
      n: number;
    }[];
    expect(row?.n).toBe(0);

    const read = await fees.streams(AT);
    expect(read.streams.map((stream) => stream.stream)).toEqual([...FEE_STREAMS]);
    expect(read.streams.every((stream) => stream.status === 'unpriced')).toBe(true);
    expect(read.launch).toEqual({ total: 13, priced: 0, scheduled: 0, unpriced: 13 });
  });

  it('seeds a CA row per launch stream and two plan variants, audited, once', async () => {
    const first = await contributor.seed(ledgerWithPlans());
    expect(first.written).toEqual({ fee_schedule: 15 });
    expect(Object.keys(first.deferred ?? {})).toEqual(['fee_schedule:global']);
    expect(await seedAuditRows()).toBe(15);

    const read = await fees.streams(AT);
    expect(read.launch).toEqual({ total: 13, priced: 13, scheduled: 0, unpriced: 0 });
    for (const stream of read.streams.filter((entry) => entry.wave === 'launch')) {
      expect(stream.coverage.regions, stream.stream).toEqual(['CA']);
      expect(stream.coverage.global, stream.stream).toBe(false);
    }
    const ticket = read.streams.find((stream) => stream.stream === 'ticket_fee');
    expect(ticket?.coverage.planIds).toEqual([planIds['premium']]);
    // Both in force, same instant: the smaller (region) fixture id first.
    expect(ticket?.rows.map((entry) => [entry.dimension, entry.state])).toEqual([
      ['region', 'in_force'],
      ['plan', 'in_force'],
    ]);
    // Streams MON-2 does not name stay unpriced.
    for (const name of ['api_overage', 'virtual_goods', 'boost'] as const) {
      expect(read.streams.find((stream) => stream.stream === name)?.status).toBe('unpriced');
    }

    const rerun = await contributor.seed(ledgerWithPlans());
    expect(rerun.written).toEqual({ fee_schedule: 0 });
    expect(await seedAuditRows()).toBe(15);
    const [count] = (await dataSource.query(`SELECT count(*)::int AS n FROM fee_schedule`)) as {
      n: number;
    }[];
    expect(count?.n).toBe(15);
  });

  it('charges what the fixtures say through the real resolver, and nothing outside CA', async () => {
    // The ladder: 5% + 0.50 on the first 50.00, 3% above it.
    const ca = await resolver.resolveFee(
      { stream: 'ticket_fee', region: 'CA', at: AT },
      6_000,
      'CAD',
    );
    expect(ca.feeAmount).toBe(250 + 50 + 30);
    // `premium` pays no ticket fee — the plan row outranks the region row.
    const premium = await resolver.resolveFee(
      { stream: 'ticket_fee', region: 'CA', planId: planIds['premium'], at: AT },
      6_000,
      'CAD',
    );
    expect(premium.feeAmount).toBe(0);
    const pro = await resolver.resolveFee(
      {
        stream: 'commission_venue_booking',
        region: 'CA',
        planId: planIds['organizer_pro'],
        at: AT,
      },
      10_000,
      'CAD',
    );
    expect(pro.feeAmount).toBe(750);
    // Outside CA, no row applies — and a charge in another currency is not refused.
    const us = await resolver.resolveFee(
      { stream: 'ticket_fee', region: 'US', at: AT },
      6_000,
      'USD',
    );
    expect(us).toMatchObject({ feeAmount: 0, row: null });
  });

  it('keeps an operator’s deactivation across a rerun, and says unpriced again', async () => {
    const read = await fees.streams(AT);
    const giftFee = read.streams.find((stream) => stream.stream === 'gift_fee');
    const rowId = giftFee?.rows[0]?.row.id ?? '';
    await fees.deactivate(rowId, null);

    await contributor.seed(ledgerWithPlans());

    const after = await fees.streams(AT);
    const again = after.streams.find((stream) => stream.stream === 'gift_fee');
    expect(again?.status).toBe('unpriced');
    expect(again?.rows.map((entry) => entry.state)).toEqual(['inactive']);
    expect(after.launch).toEqual({ total: 13, priced: 12, scheduled: 0, unpriced: 1 });
  });
});
