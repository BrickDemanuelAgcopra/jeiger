/* oxlint-disable no-await-in-loop -- migrations run in order, and the races are serial by design. */
/**
 * Affiliate payouts against a real PostgreSQL with **every** migration applied
 * (TASK-106i · `MON-4`; ADR-167).
 *
 * Real: the stores, `affiliate_payouts` and `affiliate_payout_lines` with their
 * keys and triggers, the partner registry, `admin_audit`, and the **ledger**
 * (`attributedLedger`, the real `LedgerService`), so a payout's `transactions`
 * row is written and advanced the way production does it.
 *
 * Faked: Stripe (a transfer recorded per idempotency key, as Stripe answers a
 * repeated key with the transfer it already made, and able to fail), the
 * payout-account port and the config reader — so the clock and the failures
 * are the test's.
 *
 * The acceptance: **payout arithmetic** (hold, minimum, a reversal after a
 * payout carried — the property test is the contracts'), and an **idempotent
 * transfer**: retries, racing runs and a console retry send the money once.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AFFILIATE_CODE_ALPHABET,
  AffiliatePayoutSchema,
  BusinessAffiliatePayoutsSchema,
  PartnerSchema,
  configKey,
  type ConfigKey,
  type PartnerInput,
  type PayoutAccountOwner,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { Affiliates1789010900000 } from '../../src/migrations/1789010900000-Affiliates.js';
import { AffiliatePayouts1789011200000 } from '../../src/migrations/1789011200000-AffiliatePayouts.js';
import { WhiteLabelBrands1789011500000 } from '../../src/migrations/1789011500000-WhiteLabelBrands.js';
import type { BusinessService } from '../../src/modules/business/listing/business.service.js';
import type {
  PayableAccount,
  PayoutAccountsPort,
} from '../../src/modules/commerce/connect/payout-accounts.port.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import type {
  CreateTransferArgs,
  GatewayTransfer,
  StripeGatewayPort,
} from '../../src/modules/commerce/stripe/stripe.gateway.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import { AffiliatePartnersService } from '../../src/modules/monetization/affiliates/affiliate-partners.service.js';
import { AffiliatePayoutsService } from '../../src/modules/monetization/affiliates/affiliate-payouts.service.js';
import { AffiliatePayoutsStore } from '../../src/modules/monetization/affiliates/affiliate-payouts.store.js';
import { AffiliatesStore } from '../../src/modules/monetization/affiliates/affiliates.store.js';
import { AffiliateRejectedError } from '../../src/modules/monetization/affiliates/affiliates.types.js';
import { OrderingPartnersProvider } from '../../src/modules/monetization/affiliates/ordering-partners.provider.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const DAY = 86_400_000;
const ADMIN = 'a6100000-0000-4000-8000-000000000001';
const SOLO = 'a6100000-0000-4000-8000-000000000002';
const CONCIERGE = 'b6100000-0000-4000-8000-000000000001';
const BAKERY = 'b6100000-0000-4000-8000-000000000002';
const CAKE = 'c6100000-0000-4000-8000-000000000001';

const T0 = Date.parse('2026-09-01T00:00:00.000Z');
const at = (ms: number): Date => new Date(T0 + ms);

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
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

const flags = { isOn: async () => true } as unknown as FlagsService;
const businesses = {
  async get(id: string) {
    if (id !== CONCIERGE && id !== BAKERY) throw new Error('No such business.');
    return { id, status: 'published' };
  },
} as unknown as BusinessService;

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
    country: 'CA',
    defaultCurrency: 'cad',
  });
}

/**
 * Stripe's transfers as an idempotency key sees them: the first call with a key
 * makes a transfer, every later call with it answers the same one.
 */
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
let store: AffiliatesStore;
let payoutsStore: AffiliatePayoutsStore;
let partners: AffiliatePartnersService;
let payouts: AffiliatePayoutsService;
let stripe: FakeStripe;
let counter = 0;

const partnerInput = (input: Partial<PartnerInput> = {}): PartnerInput => ({
  kind: 'affiliate',
  name: 'Harbour Concierge',
  country: 'CA',
  businessId: CONCIERGE,
  userId: null,
  website: null,
  notes: null,
  ...input,
});

async function activePartner(input: Partial<PartnerInput> = {}): Promise<string> {
  const partner = await partners.create(partnerInput(input), ADMIN);
  await partners.transition(partner.id, { action: 'activate', reason: null }, ADMIN);
  return partner.id;
}

/** A unique, well-formed tracking code. */
function nextCode(): string {
  counter += 1;
  let n = counter;
  let code = '';
  for (let index = 0; index < 9; index += 1) {
    code = (AFFILIATE_CODE_ALPHABET[n % AFFILIATE_CODE_ALPHABET.length] ?? 'A') + code;
    n = Math.floor(n / AFFILIATE_CODE_ALPHABET.length);
  }
  return `Z${code}`;
}

/**
 * An attributed conversion of `partnerId` and its accrual, written at
 * `createdAt` — the rows `AffiliateConversionsService` writes, put down
 * directly so each test owns its clock.
 */
async function accrue(
  partnerId: string,
  amountMinor: number,
  createdAt: Date,
  currency = 'CAD',
): Promise<string> {
  const [link] = (await dataSource.query(
    `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id)
     VALUES ($1, $2, 'product', $3, $4) RETURNING id`,
    [partnerId, nextCode(), CAKE, BAKERY],
  )) as { id: string }[];
  const clickedAt = new Date(createdAt.getTime() - 60_000);
  const [click] = (await dataSource.query(
    `INSERT INTO affiliate_clicks (link_id, partner_id, surface, clicked_at, expires_at)
     VALUES ($1, $2, 'web', $3, $4) RETURNING id`,
    [link?.id, partnerId, clickedAt, new Date(clickedAt.getTime() + 30 * DAY)],
  )) as { id: string }[];
  const [conversion] = (await dataSource.query(
    `INSERT INTO affiliate_conversions
       (source, source_id, click_id, link_id, partner_id, target_kind, product_id, business_id,
        region, amount_minor, currency, clicked_at, occurred_at, state, fee_terms_json)
     VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'product', $4, $5, 'CA', $6, $7, $8, $9,
             'attributed', '{}'::jsonb)
     RETURNING id`,
    [
      click?.id,
      link?.id,
      partnerId,
      CAKE,
      BAKERY,
      amountMinor * 10,
      currency,
      clickedAt,
      createdAt,
    ],
  )) as { id: string }[];
  await dataSource.query(
    `INSERT INTO affiliate_commission_entries
       (conversion_id, partner_id, kind, amount_minor, currency, created_at)
     VALUES ($1, $2, 'accrual', $3, $4, $5)`,
    [conversion?.id, partnerId, amountMinor, currency, createdAt],
  );
  return String(conversion?.id);
}

/** The conversion's money went back: its reversal entry. */
async function reverse(
  conversionId: string,
  partnerId: string,
  amountMinor: number,
  createdAt: Date,
): Promise<void> {
  await dataSource.query(
    `INSERT INTO affiliate_commission_entries
       (conversion_id, partner_id, kind, amount_minor, currency, created_at)
     SELECT $1, $2, 'reversal', $3, currency, $4 FROM affiliate_conversions WHERE id = $1`,
    [conversionId, partnerId, amountMinor, createdAt],
  );
}

function rules(holdDays: number | null, minimums: Record<string, number> = { CAD: 1_000 }): void {
  if (holdDays === null) overrides.delete('affiliates.payout_hold_days');
  else overrides.set('affiliates.payout_hold_days', holdDays);
  overrides.set('affiliates.payout_minimums', minimums);
}

async function payoutRows(): Promise<
  { id: string; partner_id: string; amount_minor: string; status: string; attempts: number }[]
> {
  return dataSource.query(
    `SELECT id, partner_id, amount_minor, status, attempts FROM affiliate_payouts
      ORDER BY created_at, id`,
  );
}

async function payoutTransactions(): Promise<
  { status: string; amount: string; partner_id: string | null; provider_ref: string }[]
> {
  // The ledger outlives each test's tables: read only this test's payouts' rows.
  return dataSource.query(
    `SELECT status, amount, partner_id, provider_ref FROM transactions
      WHERE type = 'payout'
        AND provider_ref IN (SELECT 'affiliate-payout:' || id FROM affiliate_payouts)
      ORDER BY created_at, id`,
  );
}

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AffiliateRejectedError) return error.reason;
    throw error;
  }
  return 'accepted';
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
  // Entries and lines are append-only (no TRUNCATE): each test takes the two
  // migrations down and up — payouts first down and last up, since its tables
  // reference the registry's. `transactions` is the append-only ledger, so the
  // payout rows are read by this test's own payouts' keys.
  await dataSource.query(`DELETE FROM fee_schedule WHERE stream = 'affiliate_commission'`);
  const runner = dataSource.createQueryRunner();
  try {
    // TASK-107a's brands reference `partners`: down first, up last.
    await new WhiteLabelBrands1789011500000().down(runner);
    await new AffiliatePayouts1789011200000().down(runner);
    await new Affiliates1789010900000().down(runner);
    await new Affiliates1789010900000().up(runner);
    await new AffiliatePayouts1789011200000().up(runner);
    await new WhiteLabelBrands1789011500000().up(runner);
  } finally {
    await runner.release();
  }
  overrides.clear();
  accounts.clear();
  stripe = new FakeStripe();
  store = new AffiliatesStore(dataSource);
  payoutsStore = new AffiliatePayoutsStore(dataSource);
  const audit = new AuditService(dataSource);
  partners = new AffiliatePartnersService(store, audit, flags, businesses);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  const ledger = attributedLedger(
    dataSource,
    new LedgerStore(dataSource.getRepository(TransactionRow), dataSource),
    fees,
  );
  payouts = new AffiliatePayoutsService(
    payoutsStore,
    store,
    config as never,
    audit,
    payoutAccounts,
    ledger,
    stripe as unknown as StripeGatewayPort,
  );
});

afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

describe('the schema', () => {
  it('claims an entry once, only as itself, and keeps the lines append-only', async () => {
    const partnerId = await activePartner();
    const conversion = await accrue(partnerId, 1_500, at(0));
    const [entry] = (await dataSource.query(
      `SELECT id FROM affiliate_commission_entries WHERE conversion_id = $1`,
      [conversion],
    )) as { id: string }[];
    const [payout] = (await dataSource.query(
      `INSERT INTO affiliate_payouts (partner_id, currency, amount_minor) VALUES ($1, 'CAD', 1500)
       RETURNING id`,
      [partnerId],
    )) as { id: string }[];
    const line = (amount: number) =>
      dataSource.query(
        `INSERT INTO affiliate_payout_lines (payout_id, entry_id, partner_id, kind, amount_minor, currency)
         VALUES ($1, $2, $3, 'accrual', $4, 'CAD')`,
        [payout?.id, entry?.id, partnerId, amount],
      );
    // A line must be the entry it claims (the composite key).
    await expect(line(1_499)).rejects.toThrow(/affiliate_payout_lines_entry/u);
    await line(1_500);
    // Paid at most once.
    await expect(line(1_500)).rejects.toThrow(/affiliate_payout_lines_entry_once/u);
    await expect(dataSource.query(`DELETE FROM affiliate_payout_lines`)).rejects.toThrow(
      /append-only/u,
    );
    await expect(dataSource.query(`TRUNCATE affiliate_payout_lines`)).rejects.toThrow(
      /append-only/u,
    );
    // A payout is positive, and a paid one names its transfer.
    await expect(
      dataSource.query(
        `INSERT INTO affiliate_payouts (partner_id, currency, amount_minor) VALUES ($1, 'CAD', 0)`,
        [partnerId],
      ),
    ).rejects.toThrow(/check/u);
    await expect(
      dataSource.query(`UPDATE affiliate_payouts SET status = 'paid', paid_at = now()`),
    ).rejects.toThrow(/affiliate_payouts_paid_has_transfer/u);
  });

  it('lets only an integration partner be an ordering provider, one live partner each', async () => {
    const courier = await partners.create(
      partnerInput({
        kind: 'integration',
        name: 'Courier',
        businessId: null,
        orderingProvider: 'courier',
      }),
      ADMIN,
    );
    expect(PartnerSchema.parse(courier).orderingProvider).toBe('courier');
    expect(
      await rejection(
        partners.create(
          partnerInput({
            kind: 'integration',
            name: 'Again',
            businessId: null,
            orderingProvider: 'courier',
          }),
          ADMIN,
        ),
      ),
    ).toBe('ordering_provider_taken');
    expect(
      await rejection(partners.create(partnerInput({ orderingProvider: 'courier2' }), ADMIN)),
    ).toBe('invalid');
    await expect(
      dataSource.query(`UPDATE partners SET ordering_provider = 'x' WHERE kind = 'integration'`),
    ).rejects.toThrow(/partners_ordering_provider_shape/u);

    const finder = new OrderingPartnersProvider(store);
    expect(await finder.partnerFor('courier')).toEqual({ partnerId: courier.id, state: 'pending' });
    // An update that leaves it out keeps it; `null` clears it.
    await partners.update(courier.id, { name: 'Courier Co', website: null, notes: null }, ADMIN);
    expect((await partners.get(courier.id)).orderingProvider).toBe('courier');
    await partners.update(
      courier.id,
      { name: 'Courier Co', website: null, notes: null, orderingProvider: null },
      ADMIN,
    );
    expect(await finder.partnerFor('courier')).toBeNull();
    // Terminated, the provider is free for a new partner.
    await partners.update(
      courier.id,
      { name: 'Courier Co', website: null, notes: null, orderingProvider: 'courier' },
      ADMIN,
    );
    await partners.transition(courier.id, { action: 'terminate', reason: 'Contract over.' }, ADMIN);
    expect(await finder.partnerFor('courier')).toBeNull();
    const next = await partners.create(
      partnerInput({
        kind: 'integration',
        name: 'Next',
        businessId: null,
        orderingProvider: 'courier',
      }),
      ADMIN,
    );
    expect((await finder.partnerFor('courier'))?.partnerId).toBe(next.id);
  });
});

describe('what is owed', () => {
  it('pays nothing until a hold and a minimum are written', async () => {
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 5_000, at(0));
    expect(await payouts.run(at(90 * DAY))).toEqual({ made: 0, paid: 0 });
    // A hold, but no minimum for the currency.
    rules(0, { USD: 100 });
    expect(await payouts.run(at(90 * DAY))).toEqual({ made: 0, paid: 0 });
    rules(0);
    expect(await payouts.run(at(90 * DAY))).toEqual({ made: 1, paid: 1 });
  });

  it('holds an accrual for the hold, to the millisecond, and then pays it', async () => {
    rules(7);
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 2_500, at(0));
    expect(await payouts.run(at(7 * DAY - 1))).toEqual({ made: 0, paid: 0 });
    expect(await payouts.run(at(7 * DAY))).toEqual({ made: 1, paid: 1 });

    const [row] = await payoutRows();
    expect(row).toMatchObject({ amount_minor: '2500', status: 'paid', attempts: 1 });
    expect(stripe.calls).toHaveLength(1);
    expect(stripe.calls[0]).toMatchObject({
      destination: `acct_${CONCIERGE.slice(0, 8)}`,
      amount: 2_500,
      currency: 'CAD',
      idempotencyKey: `affiliate-payout:${row?.id}`,
    });
    expect(await payoutTransactions()).toEqual([
      {
        status: 'succeeded',
        amount: '2500',
        partner_id: partnerId,
        provider_ref: `affiliate-payout:${row?.id}`,
      },
    ]);
    const payout = AffiliatePayoutSchema.parse(await payouts.get(String(row?.id)));
    expect(payout.lines).toHaveLength(1);
    expect(payout.paidAt).toBe(at(7 * DAY).toISOString());
    // Nothing is left to pay.
    expect(await payouts.run(at(30 * DAY))).toEqual({ made: 0, paid: 0 });
  });

  it('waits below the minimum, then pays every matured entry at once', async () => {
    rules(0, { CAD: 1_000 });
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 600, at(0));
    expect((await payouts.run(at(DAY))).made).toBe(0);
    await accrue(partnerId, 500, at(DAY));
    expect(await payouts.run(at(2 * DAY))).toEqual({ made: 1, paid: 1 });
    const [row] = await payoutRows();
    expect(row?.amount_minor).toBe('1100');
    expect((await payouts.get(String(row?.id))).lines.map((line) => line.amountMinor)).toEqual([
      600, 500,
    ]);
  });

  it('carries a reversal of a paid commission against the next payout', async () => {
    rules(3, { CAD: 100 });
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    const first = await accrue(partnerId, 4_000, at(0));
    await payouts.run(at(3 * DAY));
    // The gift is refunded after the commission was paid out.
    await reverse(first, partnerId, 4_000, at(5 * DAY));
    await accrue(partnerId, 1_000, at(5 * DAY + 1));

    // The reversal counts at once; the new accrual is still in its hold.
    const held = BusinessAffiliatePayoutsSchema.parse(
      await payouts.ofPartner(partnerId, { after: null, limit: 10 }, at(6 * DAY)),
    );
    expect(held.holdDays).toBe(3);
    expect(held.balances).toEqual([
      { currency: 'CAD', payableMinor: -4_000, holdingMinor: 1_000, minimumMinor: 100 },
    ]);
    expect(held.items.map((item) => item.amountMinor)).toEqual([4_000]);

    // Matured, it is still smaller than what is carried: nothing is paid.
    expect((await payouts.run(at(9 * DAY))).made).toBe(0);
    await accrue(partnerId, 3_500, at(9 * DAY));
    expect(await payouts.run(at(12 * DAY))).toEqual({ made: 1, paid: 1 });
    const rows = await payoutRows();
    expect(rows.map((row) => row.amount_minor)).toEqual(['4000', '500']);
    const second = await payouts.get(String(rows[1]?.id));
    expect(second.lines.map((line) => [line.kind, line.amountMinor])).toEqual([
      ['reversal', 4_000],
      ['accrual', 1_000],
      ['accrual', 3_500],
    ]);
    // Paid plus what is still unclaimed is everything the entries net to.
    const [net] = (await dataSource.query(
      `SELECT sum(CASE WHEN kind = 'accrual' THEN amount_minor ELSE -amount_minor END) AS n
         FROM affiliate_commission_entries WHERE partner_id = $1`,
      [partnerId],
    )) as { n: string }[];
    expect(Number(net?.n)).toBe(4_500);
  });

  it('keeps currencies apart and pays the account partner to the account', async () => {
    rules(0, { CAD: 100, USD: 100 });
    const solo = await activePartner({ businessId: null, userId: SOLO, name: 'Solo' });
    payable('user', SOLO);
    await accrue(solo, 300, at(0), 'CAD');
    await accrue(solo, 700, at(0), 'USD');
    expect(await payouts.run(at(DAY))).toEqual({ made: 2, paid: 2 });
    expect(stripe.calls.map((call) => [call.currency, call.amount]).toSorted()).toEqual([
      ['CAD', 300],
      ['USD', 700],
    ]);
  });
});

describe('paying it, once', () => {
  it('retries a failed transfer with the same key and the same ledger row', async () => {
    rules(0);
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 2_000, at(0));
    stripe.failures = 2;
    expect(await payouts.run(at(DAY))).toEqual({ made: 1, paid: 0 });
    expect(await payouts.run(at(DAY + 3_600_000))).toEqual({ made: 0, paid: 0 });
    let [row] = await payoutRows();
    expect(row).toMatchObject({ status: 'failed', attempts: 2 });
    expect((await payoutTransactions()).map((tx) => tx.status)).toEqual(['pending']);

    expect(await payouts.run(at(DAY + 7_200_000))).toEqual({ made: 0, paid: 1 });
    [row] = await payoutRows();
    expect(row).toMatchObject({ status: 'paid', attempts: 3 });
    expect(new Set(stripe.calls.map((call) => call.idempotencyKey))).toEqual(
      new Set([`affiliate-payout:${row?.id}`]),
    );
    expect(stripe.transfers.size).toBe(1);
    expect((await payoutTransactions()).map((tx) => tx.status)).toEqual(['succeeded']);
  });

  it('makes one payout and one transfer when runs race', async () => {
    rules(0);
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 1_200, at(0));
    await accrue(partnerId, 1_300, at(0));
    const results = await Promise.all([
      payouts.run(at(DAY)),
      payouts.run(at(DAY)),
      payouts.run(at(DAY)),
    ]);
    expect(results.reduce((sum, result) => sum + result.made, 0)).toBe(1);
    expect(results.reduce((sum, result) => sum + result.paid, 0)).toBe(1);
    const rows = await payoutRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_minor: '2500', status: 'paid' });
    expect(stripe.transfers.size).toBe(1);
    expect(await payoutTransactions()).toHaveLength(1);
  });

  it('decides a partner once when two decisions race', async () => {
    rules(0);
    const partnerId = await activePartner();
    await accrue(partnerId, 1_500, at(0));
    const made = await Promise.all(
      Array.from({ length: 5 }, () =>
        payouts.make(partnerId, 'CAD', { holdDays: 0, minimumMinor: 1, now: at(DAY) }),
      ),
    );
    expect(made.filter((payout) => payout !== null)).toHaveLength(1);
    expect(await payoutRows()).toHaveLength(1);
  });

  it('waits for a payout account, then pays', async () => {
    rules(0);
    const partnerId = await activePartner();
    await accrue(partnerId, 1_500, at(0));
    expect(await payouts.run(at(DAY))).toEqual({ made: 1, paid: 0 });
    const [failed] = await payoutRows();
    expect((await payouts.get(String(failed?.id))).lastError).toBe('no_payout_account');
    expect(stripe.calls).toHaveLength(0);
    payable('business', CONCIERGE);
    expect(await payouts.run(at(2 * DAY))).toEqual({ made: 0, paid: 1 });
  });

  it('pays no suspended partner, and resumes when it is reinstated', async () => {
    rules(0);
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 1_500, at(0));
    const payout = await payouts.make(partnerId, 'CAD', {
      holdDays: 0,
      minimumMinor: 1,
      now: at(DAY),
    });
    await partners.transition(partnerId, { action: 'suspend', reason: 'Fraud review.' }, ADMIN);
    await accrue(partnerId, 1_100, at(DAY));
    expect(await payouts.run(at(2 * DAY))).toEqual({ made: 0, paid: 0 });
    expect((await payouts.get(String(payout?.id))).lastError).toBe('partner_not_active');
    await partners.transition(partnerId, { action: 'reinstate', reason: null }, ADMIN);
    expect(await payouts.run(at(3 * DAY))).toEqual({ made: 1, paid: 2 });
  });

  it('retries by hand only a failed payout, and audits it', async () => {
    rules(0);
    const partnerId = await activePartner();
    await accrue(partnerId, 1_500, at(0));
    await payouts.run(at(DAY));
    const [row] = await payoutRows();
    payable('business', CONCIERGE);
    const retried = await payouts.retry(String(row?.id), ADMIN, at(2 * DAY));
    expect(retried.status).toBe('paid');
    expect(await rejection(payouts.retry(String(row?.id), ADMIN))).toBe('not_retryable');
    expect(
      await dataSource.query(`SELECT action, actor_id FROM admin_audit WHERE entity_id = $1`, [
        row?.id,
      ]),
    ).toEqual([{ action: 'affiliate_payout.retry', actor_id: ADMIN }]);
    expect(stripe.transfers.size).toBe(1);
  });

  it('lists payouts newest first, by partner and status', async () => {
    rules(0, { CAD: 1 });
    const partnerId = await activePartner();
    payable('business', CONCIERGE);
    await accrue(partnerId, 100, at(0));
    await payouts.run(at(DAY));
    await accrue(partnerId, 200, at(DAY));
    await payouts.run(at(2 * DAY));
    const page = await payouts.list({ partnerId, status: 'paid', after: null, limit: 1 });
    expect(page.items.map((item) => item.amountMinor)).toEqual([200]);
    const next = await payouts.list({ partnerId, status: 'paid', after: page.nextAfter, limit: 1 });
    expect(next.items.map((item) => item.amountMinor)).toEqual([100]);
    expect(next.nextAfter).toBeNull();
    expect(
      (await payouts.list({ partnerId, status: 'failed', after: null, limit: 5 })).items,
    ).toEqual([]);
  });
});
