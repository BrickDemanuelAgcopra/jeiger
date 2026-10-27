/* oxlint-disable no-await-in-loop -- migrations run in order, and the races are serial by design. */
/**
 * A white-label brand operator's share of JEIGER's fee, and its payouts,
 * against a real PostgreSQL with **every** migration applied (TASK-107i ·
 * `MON-4`; ADR-171).
 *
 * Real: `brand_rev_share_entries`, `brand_payouts`, `brand_payout_lines` with
 * their keys and triggers; the **ledger** (`attributedLedger`) and the **fee
 * resolver** over `fee_schedule`, so a brand's charge is priced and recorded,
 * refunded and disputed exactly as production does it, and the operator's
 * share is priced by its own `brand_rev_share` row; the `BRAND_OPERATORS`
 * provider over `brands` and `partners`; `admin_audit`.
 *
 * Faked: Stripe (a transfer per idempotency key, able to fail), the
 * payout-account port and the config reader — so the clock and the failures
 * are the test's.
 *
 * The acceptance: **accrual and reversal per brand row**, **payout
 * arithmetic** (the property tests are the contracts') and an **idempotent
 * transfer**.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BrandPayoutSchema,
  BrandRevShareSchema,
  configKey,
  type ConfigKey,
  type LedgerEntryInput,
  type PayoutAccountOwner,
  type Transaction,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BrandRevShare1789011700000 } from '../../src/migrations/1789011700000-BrandRevShare.js';
import { BrandRevShareService } from '../../src/modules/commerce/brand-rev-share/brand-rev-share.service.js';
import { BrandRevShareStore } from '../../src/modules/commerce/brand-rev-share/brand-rev-share.store.js';
import type {
  PayableAccount,
  PayoutAccountsPort,
} from '../../src/modules/commerce/connect/payout-accounts.port.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { FinanceReadModelService } from '../../src/modules/commerce/finance/finance-read-model.service.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import type {
  CreateTransferArgs,
  GatewayTransfer,
  StripeGatewayPort,
} from '../../src/modules/commerce/stripe/stripe.gateway.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { Principal } from '../../src/modules/identity/identity.types.js';
import { AdminBrandPayoutsController } from '../../src/modules/monetization/brands/admin-brand-payouts.controller.js';
import { BrandOperatorsProvider } from '../../src/modules/monetization/brands/brand-operators.module.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const DAY = 86_400_000;
const ADMIN = 'a7100000-0000-4000-8000-000000000001';
const FAR = Date.parse('2030-01-01T00:00:00.000Z');

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 12,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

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

/** Every key at its catalogued default, with the payout rules set per test. */
const overrides = new Map<string, unknown>();
const config = {
  async get(key: ConfigKey): Promise<unknown> {
    if (overrides.has(key)) return overrides.get(key);
    const fallback = configKey(key)?.default;
    if (fallback !== undefined) return fallback;
    throw new ConfigValueUnavailableError(key);
  },
};

function rules(holdDays: number | null, minimums: Record<string, number> = { GBP: 1_000 }): void {
  if (holdDays === null) overrides.delete('brand.rev_share_hold_days');
  else overrides.set('brand.rev_share_hold_days', holdDays);
  overrides.set('brand.rev_share_minimums', minimums);
}

/** Who can be paid: `owner:id` → account. */
const accounts = new Map<string, PayableAccount>();
const payoutAccounts: PayoutAccountsPort = {
  payableAccount: async (type: PayoutAccountOwner, id: string) =>
    accounts.get(`${type}:${id}`) ?? null,
  payableOwners: async (type: PayoutAccountOwner, ids: readonly string[]) =>
    new Set(ids.filter((id) => accounts.has(`${type}:${id}`))),
};
function payable(type: PayoutAccountOwner, id: string): void {
  accounts.set(`${type}:${id}`, {
    ownerType: type,
    ownerId: id,
    stripeAccountId: `acct_${id.slice(0, 8)}`,
    country: 'GB',
    defaultCurrency: 'gbp',
  });
}

/** Stripe as an idempotency key sees it: one transfer per key, however often asked. */
class FakeStripe {
  readonly calls: CreateTransferArgs[] = [];
  readonly transfers = new Map<string, GatewayTransfer>();
  failures = 0;

  async createTransfer(args: CreateTransferArgs): Promise<GatewayTransfer> {
    this.calls.push(args);
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('Stripe is unavailable');
    }
    const key = args.idempotencyKey ?? `nokey-${this.calls.length}`;
    const existing = this.transfers.get(key);
    if (existing !== undefined) return existing;
    const transfer = {
      id: `tr_${String(this.transfers.size + 1).padStart(4, '0')}`,
      amount: args.amount,
      currency: args.currency,
      destination: args.destination,
    };
    this.transfers.set(key, transfer);
    return transfer;
  }
}

let dataSource: DataSource;
let ledger: LedgerService;
let revShare: BrandRevShareService;
let stripe: FakeStripe;
let counter = 0;

interface TestBrand {
  readonly id: string;
  readonly partnerId: string;
  readonly businessId: string;
}

/** An active brand run by a fresh `brand` partner that is a fresh business. */
async function brand(input: { readonly priced?: number | null } = {}): Promise<TestBrand> {
  counter += 1;
  const businessId = randomUUID();
  const [partner] = (await dataSource.query(
    `INSERT INTO partners (kind, name, country, business_id, state)
     VALUES ('brand', $1, 'GB', $2, 'active') RETURNING id`,
    [`Operator ${counter}`, businessId],
  )) as { id: string }[];
  const [row] = (await dataSource.query(
    `INSERT INTO brands (slug, name, operator_partner_id, default_country, state)
     VALUES ($1, $1, $2, 'GB', 'active') RETURNING id`,
    [`brand-${counter}-${businessId.slice(0, 6)}`, partner?.id],
  )) as { id: string }[];
  const priced = input.priced === undefined ? 3_000 : input.priced;
  if (priced !== null) {
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('brand_rev_share', NULL, $1, '2026-01-01', 'pct', $2, 'GBP')`,
      [partner?.id, priced],
    );
  }
  return { id: String(row?.id), partnerId: String(partner?.id), businessId };
}

/**
 * A guest's consumable purchase on `brandId`'s storefront: 10 000 with JEIGER's
 * 10 % global `consumables` fee, 1 000 — which the operator takes 30 % of.
 */
async function charge(
  brandId: string | null,
  input: { readonly status?: Transaction['status']; readonly currency?: 'GBP' | 'EUR' } = {},
): Promise<Transaction> {
  counter += 1;
  // A euro charge is French: one rung holds one currency, so the euro rows are keyed on FR.
  const euro = input.currency === 'EUR';
  return ledger.recordPriced({
    type: 'consumable',
    amount: 10_000,
    taxAmount: 0,
    currency: euro ? 'EUR' : 'GBP',
    region: euro ? 'FR' : 'GB',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    providerRef: `pi_brand_${counter}_${randomUUID()}`,
    status: input.status ?? 'succeeded',
    brandId,
  } as LedgerEntryInput as never);
}

function refund(
  chargeId: string,
  amount: number,
  input: { readonly status?: Transaction['status']; readonly type?: 'refund' | 'chargeback' } = {},
): Promise<Transaction> {
  return ledger.recordReversal({
    parentTransactionId: chargeId,
    type: input.type ?? 'refund',
    amount,
    provider: 'stripe',
    status: input.status ?? 'succeeded',
    surface: 'admin',
  });
}

interface EntryShape {
  readonly kind: string;
  readonly transaction_id: string;
  readonly charge_id: string;
  readonly basis_minor: string;
  readonly amount_minor: string;
  readonly fee_schedule_id: string | null;
  readonly partner_id: string | null;
}

async function entriesOf(brandId: string): Promise<EntryShape[]> {
  return dataSource.query(
    `SELECT kind, transaction_id, charge_id, basis_minor, amount_minor, fee_schedule_id, partner_id
       FROM brand_rev_share_entries WHERE brand_id = $1 ORDER BY created_at, id`,
    [brandId],
  );
}

const amounts = (entries: readonly EntryShape[]): [string, number][] =>
  entries.map((entry) => [entry.kind, Number(entry.amount_minor)]);

/** The database's own clock, so a run's hold is measured against the instants it wrote. */
async function dbNow(): Promise<Date> {
  const rows: { now: Date }[] = await dataSource.query(`SELECT clock_timestamp() AS now`);
  return new Date((rows[0] as { now: Date }).now);
}

async function payoutRows(brandId: string): Promise<
  {
    id: string;
    amount_minor: string;
    status: string;
    attempts: number;
    last_error: string | null;
  }[]
> {
  return dataSource.query(
    `SELECT id, amount_minor, status, attempts, last_error FROM brand_payouts
      WHERE brand_id = $1 ORDER BY created_at, id`,
    [brandId],
  );
}

async function payoutTransactions(brandId: string): Promise<
  {
    status: string;
    amount: string;
    payee_id: string;
    partner_id: string | null;
    brand_id: string | null;
  }[]
> {
  return dataSource.query(
    `SELECT status, amount, payee_id, partner_id, brand_id FROM transactions
      WHERE type = 'payout'
        AND provider_ref IN (SELECT 'brand-payout:' || id FROM brand_payouts WHERE brand_id = $1)
      ORDER BY created_at, id`,
    [brandId],
  );
}

function service(): BrandRevShareService {
  return new BrandRevShareService(
    new BrandRevShareStore(dataSource),
    config as never,
    new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    ),
    payoutAccounts,
    ledger,
    stripe as unknown as StripeGatewayPort,
    new BrandOperatorsProvider(dataSource),
  );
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
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // The ledger, the audit trail and every append-only log that references the
  // ledger refuse TRUNCATE. With every migration applied the CASCADE reaches a
  // dozen of them, so the reset runs in a replica-role session, where no user
  // trigger fires, and goes back to origin before the test.
  const reset = dataSource.createQueryRunner();
  try {
    await reset.query(`SET session_replication_role = replica`);
    await reset.query('TRUNCATE transactions, fee_schedule, admin_audit, partners CASCADE');
  } finally {
    await reset.query(`SET session_replication_role = origin`);
    await reset.release();
  }
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
     VALUES ('consumables', NULL, NULL, '2026-01-01', 'pct', 1000, 'GBP')`,
  );
  overrides.clear();
  accounts.clear();
  stripe = new FakeStripe();
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  ledger = attributedLedger(
    dataSource,
    new LedgerStore(dataSource.getRepository(TransactionRow), dataSource),
    fees,
  );
  revShare = service();
});

afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

/* ======================================================================== */

describe('the schema', () => {
  it('goes down and up while no brand_rev_share row exists, and refuses past one', async () => {
    await dataSource.query(`DELETE FROM fee_schedule`);
    const runner = dataSource.createQueryRunner();
    try {
      await new BrandRevShare1789011700000().down(runner);
      const gone: { n: string }[] = await dataSource.query(
        `SELECT count(*) AS n FROM information_schema.tables
          WHERE table_name IN ('brand_rev_share_entries', 'brand_payouts', 'brand_payout_lines')`,
      );
      expect(Number(gone[0]?.n)).toBe(0);
      await expect(
        dataSource.query(
          `INSERT INTO fee_schedule (stream, effective_date, fee_type, value, currency)
           VALUES ('brand_rev_share', '2026-01-01', 'pct', 100, 'GBP')`,
        ),
      ).rejects.toThrow(/fee_schedule_stream_check/u);
      await new BrandRevShare1789011700000().up(runner);
      await brand();
      await expect(new BrandRevShare1789011700000().down(runner)).rejects.toThrow(
        /brand_rev_share fee rows exist/u,
      );
    } finally {
      await runner.release();
    }
  });

  it('decides a movement once, an accrual as its own charge, and keeps entries and lines append-only', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    const other = await charge(acme.id);
    await revShare.accrue();
    const insert = (transactionId: string, chargeId: string, kind = 'accrual') =>
      dataSource.query(
        `INSERT INTO brand_rev_share_entries
           (brand_id, kind, transaction_id, charge_id, basis_minor, amount_minor, currency)
         VALUES ($1, $2, $3, $4, 0, 0, 'GBP')`,
        [acme.id, kind, transactionId, chargeId],
      );
    await expect(insert(sale.id, sale.id)).rejects.toThrow(/brand_rev_share_entries_once/u);
    const back = await refund(sale.id, 100);
    await expect(insert(back.id, back.id, 'reversal')).rejects.toThrow(
      /brand_rev_share_entries_accrual_is_charge/u,
    );
    await expect(
      dataSource.query(`UPDATE brand_rev_share_entries SET amount_minor = 1 WHERE brand_id = $1`, [
        acme.id,
      ]),
    ).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`DELETE FROM brand_rev_share_entries WHERE brand_id = $1`, [acme.id]),
    ).rejects.toThrow(/append-only/u);

    const [entry] = (await dataSource.query(
      `SELECT id FROM brand_rev_share_entries WHERE transaction_id = $1`,
      [other.id],
    )) as { id: string }[];
    const [payout] = (await dataSource.query(
      `INSERT INTO brand_payouts (brand_id, partner_id, currency, amount_minor)
       VALUES ($1, $2, 'GBP', 300) RETURNING id`,
      [acme.id, acme.partnerId],
    )) as { id: string }[];
    const line = (amount: number) =>
      dataSource.query(
        `INSERT INTO brand_payout_lines (payout_id, entry_id, brand_id, kind, amount_minor, currency)
         VALUES ($1, $2, $3, 'accrual', $4, 'GBP')`,
        [payout?.id, entry?.id, acme.id, amount],
      );
    await expect(line(299)).rejects.toThrow(/brand_payout_lines_entry/u);
    await line(300);
    await expect(line(300)).rejects.toThrow(/brand_payout_lines_entry_once/u);
    await expect(
      dataSource.query(`DELETE FROM brand_payout_lines WHERE payout_id = $1`, [payout?.id]),
    ).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(
        `INSERT INTO brand_payouts (brand_id, partner_id, currency, amount_minor)
         VALUES ($1, $2, 'GBP', 0)`,
        [acme.id, acme.partnerId],
      ),
    ).rejects.toThrow(/check/u);
  });
});

/* ======================================================================== */

describe('accrual per brand row', () => {
  it('earns the operator its share of JEIGER’s fee on a brand’s charge, priced by its own row', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    expect(sale).toMatchObject({ brandId: acme.id, feeAmount: 1_000 });
    expect(await revShare.accrue()).toEqual({ accrued: 1, reversed: 0 });
    const [entry] = await entriesOf(acme.id);
    expect(entry).toMatchObject({
      kind: 'accrual',
      transaction_id: sale.id,
      charge_id: sale.id,
      partner_id: acme.partnerId,
    });
    expect(Number(entry?.basis_minor)).toBe(1_000);
    expect(Number(entry?.amount_minor)).toBe(300);
    expect(entry?.fee_schedule_id).not.toBeNull();
    // Decided once: the next run finds nothing.
    expect(await revShare.accrue()).toEqual({ accrued: 0, reversed: 0 });
    expect(await entriesOf(acme.id)).toHaveLength(1);
  });

  it('keeps every brand’s share its own, and the core earns nobody anything', async () => {
    const acme = await brand({ priced: 3_000 });
    const zenith = await brand({ priced: 5_000 });
    await charge(acme.id);
    await charge(zenith.id);
    await charge(zenith.id);
    await charge(null);
    expect((await revShare.accrue()).accrued).toBe(3);
    expect(amounts(await entriesOf(acme.id))).toEqual([['accrual', 300]]);
    expect(amounts(await entriesOf(zenith.id))).toEqual([
      ['accrual', 500],
      ['accrual', 500],
    ]);
    const all: { n: string }[] = await dataSource.query(
      `SELECT count(*) AS n FROM brand_rev_share_entries`,
    );
    expect(Number(all[0]?.n)).toBe(3);
  });

  it('accrues only once the money arrived — a pending charge on success, a failed one never', async () => {
    const acme = await brand();
    const pending = await charge(acme.id, { status: 'pending' });
    const failed = await charge(acme.id, { status: 'pending' });
    await ledger.advance(failed.id, 'failed');
    expect((await revShare.accrue()).accrued).toBe(0);
    await ledger.advance(pending.id, 'succeeded');
    expect((await revShare.accrue()).accrued).toBe(1);
    expect((await entriesOf(acme.id)).map((entry) => entry.transaction_id)).toEqual([pending.id]);
  });

  it('decides an unpriced brand’s charge as nothing, once, and never re-prices it', async () => {
    const plain = await brand({ priced: null });
    const sale = await charge(plain.id);
    expect((await revShare.accrue()).accrued).toBe(1);
    expect(await entriesOf(plain.id)).toMatchObject([
      { kind: 'accrual', amount_minor: '0', fee_schedule_id: null, partner_id: null },
    ]);
    // A row written later does not reach back: the charge was decided.
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('brand_rev_share', NULL, $1, '2026-01-01', 'pct', 3000, 'GBP')`,
      [plain.partnerId],
    );
    expect((await revShare.accrue()).accrued).toBe(0);
    expect(await entriesOf(plain.id)).toHaveLength(1);
    // And its zero entry is never money: nothing to pay, nothing in the balance.
    rules(0, { GBP: 1 });
    payable('business', plain.businessId);
    expect((await revShare.run(await dbNow())).made).toBe(0);
    expect((await revShare.ofBrand(plain.id, { after: null, limit: 10 })).balances).toEqual([]);
    expect(sale.brandId).toBe(plain.id);
  });

  it('prices a charge as of its own instant, in its own currency', async () => {
    const acme = await brand({ priced: null });
    // A row effective only after the charge does not price it.
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('brand_rev_share', NULL, $1, '2099-01-01', 'pct', 9000, 'GBP')`,
      [acme.partnerId],
    );
    await charge(acme.id);
    // A row in another currency prices nothing (ADR-164's rule), and is logged.
    const euro = await brand({ priced: null });
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('consumables', 'FR', NULL, '2026-01-01', 'pct', 1000, 'EUR'),
              ('brand_rev_share', NULL, $1, '2026-01-01', 'fixed', 50, 'GBP')`,
      [euro.partnerId],
    );
    await charge(euro.id, { currency: 'EUR' });
    expect((await revShare.accrue()).accrued).toBe(2);
    expect(amounts(await entriesOf(acme.id))).toEqual([['accrual', 0]]);
    expect(amounts(await entriesOf(euro.id))).toEqual([['accrual', 0]]);
  });

  it('prices a charge by the row in force when it was made, not when it is swept', async () => {
    const acme = await brand({ priced: null });
    await charge(acme.id);
    // A row taking effect after the charge but before the sweep does not price it.
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('brand_rev_share', NULL, $1, clock_timestamp(), 'pct', 3000, 'GBP')`,
      [acme.partnerId],
    );
    await charge(acme.id);
    await revShare.accrue();
    expect(amounts(await entriesOf(acme.id))).toEqual([
      ['accrual', 0],
      ['accrual', 300],
    ]);
  });

  it('caps a fixed share at JEIGER’s fee', async () => {
    const acme = await brand({ priced: null });
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('brand_rev_share', NULL, $1, '2026-01-01', 'fixed', 5000, 'GBP')`,
      [acme.partnerId],
    );
    await charge(acme.id);
    await revShare.accrue();
    expect(amounts(await entriesOf(acme.id))).toEqual([['accrual', 1_000]]);
  });

  it('decides each of many charges once under racing sweeps', async () => {
    const acme = await brand();
    for (let index = 0; index < 12; index += 1) await charge(acme.id);
    const racers = [service(), service(), service()];
    const results = await Promise.all(racers.map((racer) => racer.accrue(5)));
    expect(results.reduce((sum, result) => sum + result.accrued, 0)).toBe(12);
    expect(await entriesOf(acme.id)).toHaveLength(12);
  });
});

/* ======================================================================== */

describe('reversal per brand row', () => {
  it('reverses the share of each refund, cumulatively, and all of it once fully refunded', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    await revShare.accrue();
    await refund(sale.id, 3_333);
    await revShare.accrue();
    await refund(sale.id, 3_333);
    await refund(sale.id, 3_334);
    expect(await revShare.accrue()).toEqual({ accrued: 0, reversed: 2 });
    // floor(300 × 3 333 ÷ 10 000) = 99, then 199 − 99, then 300 − 199.
    expect(amounts(await entriesOf(acme.id))).toEqual([
      ['accrual', 300],
      ['reversal', 99],
      ['reversal', 100],
      ['reversal', 101],
    ]);
    const reversals = (await entriesOf(acme.id)).filter((entry) => entry.kind === 'reversal');
    expect(reversals.every((entry) => entry.charge_id === sale.id)).toBe(true);
    expect(reversals.map((entry) => Number(entry.basis_minor))).toEqual([3_333, 3_333, 3_334]);
  });

  it('reverses a charge refunded before its first sweep in the same run', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    await refund(sale.id, 10_000);
    expect(await revShare.accrue()).toEqual({ accrued: 1, reversed: 1 });
    expect(amounts(await entriesOf(acme.id))).toEqual([
      ['accrual', 300],
      ['reversal', 300],
    ]);
  });

  it('reverses only money that went back: no failed refund, no won chargeback; a lost one does', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    const disputed = await charge(acme.id);
    const lost = await charge(acme.id);
    await revShare.accrue();
    await refund(sale.id, 5_000, { status: 'failed' });
    const won = await refund(disputed.id, 10_000, { type: 'chargeback', status: 'pending' });
    const lostBack = await refund(lost.id, 10_000, { type: 'chargeback', status: 'pending' });
    expect((await revShare.accrue()).reversed).toBe(0);
    await ledger.closeDispute(won.id, true);
    await ledger.closeDispute(lostBack.id, false);
    expect((await revShare.accrue()).reversed).toBe(1);
    const reversals = (await entriesOf(acme.id)).filter((entry) => entry.kind === 'reversal');
    expect(reversals).toMatchObject([{ transaction_id: lostBack.id, amount_minor: '300' }]);
  });

  it('keeps a refund on its own brand, and reverses nothing for the core', async () => {
    const acme = await brand();
    const zenith = await brand();
    const acmeSale = await charge(acme.id);
    await charge(zenith.id);
    const coreSale = await charge(null);
    await revShare.accrue();
    await refund(acmeSale.id, 5_000);
    await refund(coreSale.id, 5_000);
    expect((await revShare.accrue()).reversed).toBe(1);
    expect(amounts(await entriesOf(acme.id))).toEqual([
      ['accrual', 300],
      ['reversal', 150],
    ]);
    expect(amounts(await entriesOf(zenith.id))).toEqual([['accrual', 300]]);
  });

  it('decides two returns of one charge one after the other, on the charge’s lock', async () => {
    const acme = await brand();
    const sale = await charge(acme.id);
    await revShare.accrue();
    await refund(sale.id, 3_333);
    await refund(sale.id, 6_667);
    /** Reads the charge's share, then waits: without the lock both returns read nothing reversed. */
    class SlowStore extends BrandRevShareStore {
      override async chargeShare(...args: Parameters<BrandRevShareStore['chargeShare']>) {
        const share = await super.chargeShare(...args);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return share;
      }
    }
    const store = new SlowStore(dataSource);
    const slow = new BrandRevShareService(
      store,
      config as never,
      {} as never,
      payoutAccounts,
      ledger,
      stripe as unknown as StripeGatewayPort,
      new BrandOperatorsProvider(dataSource),
    ) as unknown as { reverseReturn(row: unknown): Promise<boolean> };
    const returns = await store.unreversedReturns(10);
    expect(returns).toHaveLength(2);
    await Promise.all(returns.map((row) => slow.reverseReturn(row)));
    const reversed: { total: string }[] = await dataSource.query(
      `SELECT sum(amount_minor) AS total FROM brand_rev_share_entries
        WHERE charge_id = $1 AND kind = 'reversal'`,
      [sale.id],
    );
    expect(reversed[0]?.total).toBe('300');
  });

  it('reverses two refunds of one charge exactly under racing sweeps', async () => {
    const acme = await brand();
    const sales: Transaction[] = [];
    for (let index = 0; index < 4; index += 1) sales.push(await charge(acme.id));
    await revShare.accrue();
    for (const sale of sales) {
      await refund(sale.id, 3_333);
      await refund(sale.id, 6_667);
    }
    await Promise.all([service().accrue(1), service().accrue(1), service().accrue(1)]);
    await revShare.accrue();
    for (const sale of sales) {
      const reversed: { total: string; n: string }[] = await dataSource.query(
        `SELECT sum(amount_minor) AS total, count(*) AS n FROM brand_rev_share_entries
          WHERE charge_id = $1 AND kind = 'reversal'`,
        [sale.id],
      );
      expect(reversed[0]).toEqual({ total: '300', n: '2' });
    }
  });
});

/* ======================================================================== */

describe('payout arithmetic', () => {
  it('pays nothing until the hold is set, then only matured shares above the minimum', async () => {
    const acme = await brand();
    payable('business', acme.businessId);
    for (let index = 0; index < 3; index += 1) await charge(acme.id);
    const now = await dbNow();

    rules(null);
    expect(await revShare.run(now)).toMatchObject({ accrued: 3, made: 0, paid: 0 });
    // Seven days' hold: nothing is old enough yet.
    rules(7, { GBP: 500 });
    expect((await revShare.run(now)).made).toBe(0);
    // A week on, all three (900) — above the minimum of 500.
    expect(await revShare.run(new Date(now.getTime() + 7 * DAY + 60_000))).toMatchObject({
      made: 1,
      paid: 1,
    });
    const [payout] = await payoutRows(acme.id);
    expect(payout).toMatchObject({ amount_minor: '900', status: 'paid', attempts: 1 });
    // Below the minimum, the next share waits.
    await charge(acme.id);
    expect((await revShare.run(new Date(FAR))).made).toBe(0);
    rules(7, { GBP: 300 });
    expect((await revShare.run(new Date(FAR))).made).toBe(1);
    expect((await payoutRows(acme.id)).map((row) => Number(row.amount_minor))).toEqual([900, 300]);
  });

  it('carries a refund after the payout against the next one, never clawing it back', async () => {
    const acme = await brand();
    payable('business', acme.businessId);
    rules(0, { GBP: 100 });
    const sale = await charge(acme.id);
    await revShare.run(new Date(FAR));
    expect((await payoutRows(acme.id)).map((row) => Number(row.amount_minor))).toEqual([300]);

    await refund(sale.id, 10_000);
    await revShare.run(new Date(FAR));
    let read = await revShare.ofBrand(acme.id, { after: null, limit: 10 });
    expect(read.balances).toEqual([
      { currency: 'GBP', payableMinor: -300, holdingMinor: 0, minimumMinor: 100 },
    ]);
    // Two more charges: 600 less the 300 carried is the next payout.
    await charge(acme.id);
    await charge(acme.id);
    await revShare.run(new Date(FAR));
    expect((await payoutRows(acme.id)).map((row) => Number(row.amount_minor))).toEqual([300, 300]);
    read = await revShare.ofBrand(acme.id, { after: null, limit: 10 });
    expect(read.balances).toEqual([]);
    // Every share paid at most once.
    const lines: { n: string; distinct: string }[] = await dataSource.query(
      `SELECT count(*) AS n, count(DISTINCT entry_id) AS distinct FROM brand_payout_lines
        WHERE brand_id = $1`,
      [acme.id],
    );
    expect(lines[0]).toEqual({ n: '4', distinct: '4' });
  });

  it('keeps currencies apart and pays the operator’s business, not the brand', async () => {
    const acme = await brand();
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('consumables', 'FR', NULL, '2026-01-01', 'pct', 1000, 'EUR'),
              ('brand_rev_share', 'FR', $1, '2026-02-01', 'pct', 3000, 'EUR')`,
      [acme.partnerId],
    );
    payable('business', acme.businessId);
    rules(0, { GBP: 100, EUR: 100 });
    await charge(acme.id);
    await charge(acme.id, { currency: 'EUR' });
    await charge(acme.id, { currency: 'EUR' });
    expect((await revShare.run(new Date(FAR))).paid).toBe(2);
    const payouts = await revShare.list({ brandId: acme.id, status: null, after: null, limit: 10 });
    expect(payouts.items.map((payout) => [payout.currency, payout.amountMinor]).toSorted()).toEqual(
      [
        ['EUR', 600],
        ['GBP', 300],
      ],
    );
    expect(new Set(stripe.calls.map((call) => call.destination))).toEqual(
      new Set([`acct_${acme.businessId.slice(0, 8)}`]),
    );
    for (const payout of payouts.items) BrandPayoutSchema.parse(payout);
  });

  it('pays nothing to an operator partner that is not active, until it is again', async () => {
    const acme = await brand();
    rules(0, { GBP: 100 });
    await charge(acme.id);
    const suspend = (state: 'suspended' | 'active') =>
      dataSource.query(`UPDATE partners SET state = $2, state_reason = $3 WHERE id = $1`, [
        acme.partnerId,
        state,
        state === 'active' ? null : 'review',
      ]);
    // Suspended before a payout is decided: nothing is decided.
    await suspend('suspended');
    expect((await revShare.run(new Date(FAR))).made).toBe(0);
    // Decided while active (no account yet), then suspended before it is paid:
    // the transfer waits, whatever else is ready.
    await suspend('active');
    expect((await revShare.run(new Date(FAR))).made).toBe(1);
    await suspend('suspended');
    payable('business', acme.businessId);
    expect((await revShare.run(new Date(FAR))).paid).toBe(0);
    expect(await payoutRows(acme.id)).toMatchObject([
      { status: 'failed', last_error: 'operator_not_active' },
    ]);
    expect(stripe.calls).toEqual([]);
    await suspend('active');
    expect((await revShare.run(new Date(FAR))).paid).toBe(1);
  });

  it('pays a suspended or retired brand’s operator what it earned', async () => {
    const acme = await brand();
    payable('business', acme.businessId);
    rules(0, { GBP: 100 });
    await charge(acme.id);
    await dataSource.query(
      `UPDATE brands SET state = 'retired', state_reason = 'closed' WHERE id = $1`,
      [acme.id],
    );
    expect((await revShare.run(new Date(FAR))).paid).toBe(1);
  });
});

/* ======================================================================== */

describe('an idempotent transfer', () => {
  it('waits for a payout account, then pays with the same key, the same ledger row, once', async () => {
    const acme = await brand();
    rules(0, { GBP: 100 });
    await charge(acme.id);
    await charge(acme.id);

    // No payable account: decided and claimed, then failed and retried each run.
    expect(await revShare.run(new Date(FAR))).toMatchObject({ made: 1, paid: 0 });
    expect(await payoutRows(acme.id)).toMatchObject([
      { status: 'failed', attempts: 1, last_error: 'no_payout_account' },
    ]);
    expect(await payoutTransactions(acme.id)).toEqual([]);

    // Stripe fails twice: the ledger row is written once, the key never changes.
    payable('business', acme.businessId);
    stripe.failures = 2;
    await revShare.run(new Date(FAR));
    await revShare.run(new Date(FAR));
    expect(await payoutRows(acme.id)).toMatchObject([{ status: 'failed', attempts: 3 }]);
    expect(await payoutTransactions(acme.id)).toMatchObject([{ status: 'pending' }]);
    await revShare.run(new Date(FAR));
    const [payout] = await payoutRows(acme.id);
    expect(payout).toMatchObject({ status: 'paid', attempts: 4, amount_minor: '600' });
    expect(new Set(stripe.calls.map((call) => call.idempotencyKey))).toEqual(
      new Set([`brand-payout:${payout?.id}`]),
    );
    expect(stripe.transfers.size).toBe(1);
    // The core's row: JEIGER's money leaving, paid to the business, naming the operator.
    expect(await payoutTransactions(acme.id)).toEqual([
      {
        status: 'succeeded',
        amount: '600',
        payee_id: acme.businessId,
        partner_id: acme.partnerId,
        brand_id: null,
      },
    ]);
    // A paid payout is never paid again.
    expect(await revShare.execute(String(payout?.id))).toBe(false);
    expect(stripe.transfers.size).toBe(1);
  });

  it('decides and pays once under three racing runs', async () => {
    const acme = await brand();
    payable('business', acme.businessId);
    rules(0, { GBP: 100 });
    for (let index = 0; index < 5; index += 1) await charge(acme.id);
    await Promise.all([
      service().run(new Date(FAR)),
      service().run(new Date(FAR)),
      service().run(new Date(FAR)),
    ]);
    expect(await payoutRows(acme.id)).toMatchObject([{ amount_minor: '1500', status: 'paid' }]);
    expect(stripe.transfers.size).toBe(1);
    expect(await payoutTransactions(acme.id)).toHaveLength(1);
  });

  it('retries only a failed payout by hand, audited', async () => {
    const acme = await brand();
    rules(0, { GBP: 100 });
    await charge(acme.id);
    await revShare.run(new Date(FAR));
    const [payout] = await payoutRows(acme.id);
    const controller = new AdminBrandPayoutsController(revShare, new AuditService(dataSource));
    const admin = { id: ADMIN } as Principal;

    payable('business', acme.businessId);
    const after = await controller.retry(admin, { payoutId: String(payout?.id) });
    expect(after).toMatchObject({ status: 'paid', attempts: 2, lastError: null });
    await expect(controller.retry(admin, { payoutId: String(payout?.id) })).rejects.toMatchObject({
      response: { reason: 'not_retryable' },
    });
    await expect(controller.retry(admin, { payoutId: randomUUID() })).rejects.toMatchObject({
      response: { reason: 'not_found' },
    });
    const audit: { action: string; actor_id: string; before: unknown; after: unknown }[] =
      await dataSource.query(
        `SELECT action, actor_id, before_json AS before, after_json AS after FROM admin_audit WHERE entity_id = $1`,
        [payout?.id],
      );
    expect(audit).toEqual([
      {
        action: 'brand.payout_retry',
        actor_id: ADMIN,
        before: { status: 'failed', attempts: 1 },
        after: { status: 'paid', attempts: 2, lastError: null },
      },
    ]);
  });
});

/* ======================================================================== */

describe('the operator’s read', () => {
  it('shows payable, held and the minimum per currency, the account, and pages its payouts', async () => {
    const acme = await brand();
    rules(7, { GBP: 100 });
    await charge(acme.id);
    await revShare.accrue();
    let read = BrandRevShareSchema.parse(
      await revShare.ofBrand(acme.id, { after: null, limit: 10 }),
    );
    expect(read).toMatchObject({
      brandId: acme.id,
      holdDays: 7,
      payoutAccountReady: false,
      balances: [{ currency: 'GBP', payableMinor: 0, holdingMinor: 300, minimumMinor: 100 }],
      items: [],
      nextAfter: null,
    });

    payable('business', acme.businessId);
    for (let round = 0; round < 3; round += 1) {
      await charge(acme.id);
      await revShare.run(new Date(FAR + round * DAY));
    }
    read = await revShare.ofBrand(acme.id, { after: null, limit: 2 }, new Date(FAR));
    expect(read.payoutAccountReady).toBe(true);
    expect(read.items).toHaveLength(2);
    expect(read.nextAfter).toBe(read.items[1]?.id);
    const rest = await revShare.ofBrand(acme.id, { after: read.nextAfter, limit: 2 });
    expect(rest.items).toHaveLength(1);
    expect(rest.nextAfter).toBeNull();
    // Newest first, by their own instant.
    const all = [...read.items, ...rest.items];
    expect(all.map((item) => item.createdAt)).toEqual(
      all
        .map((item) => item.createdAt)
        .toSorted()
        .toReversed(),
    );
    // The payouts are not the brand's revenue: its report counts its sales only.
    const finance = new FinanceReadModelService(
      dataSource.getRepository(TransactionRow),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const revenue = await finance.revenue(
      'stream',
      { from: new Date('2026-01-01'), to: new Date(FAR + 30 * DAY) },
      { brandId: acme.id },
    );
    expect(revenue.map((bucket) => [bucket.key, bucket.gross])).toEqual([['consumables', 40_000]]);
  });

  it('reads another brand as empty and an unknown payout as not found', async () => {
    const acme = await brand();
    const zenith = await brand();
    payable('business', acme.businessId);
    rules(0, { GBP: 100 });
    await charge(acme.id);
    await revShare.run(new Date(FAR));
    expect((await revShare.ofBrand(zenith.id, { after: null, limit: 10 })).items).toEqual([]);
    await expect(revShare.get(randomUUID())).rejects.toThrow(/No such payout/u);
  });
});
