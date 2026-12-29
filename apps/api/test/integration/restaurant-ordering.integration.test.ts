/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * P98a · `RST-3` against PostgreSQL: the menu and ordering stores, and the
 * acceptance's **commission attribution** through the **real** fee resolver and
 * the **real** ledger (`attributedLedger`, TASK-092a's rule) — a reported order
 * becomes one `transactions` row on `commission_ordering`, priced by a
 * `fee_schedule` row, with no attribution gap.
 *
 * TASK-106i · the provider's **statement** reconciles those claims (q882):
 * `pending → succeeded | failed`, **a reconciled claim settled once**, on the
 * same real ledger, `admin_audit` and the new tables' keys and guard.
 *
 * The schema is every migration in `src/migrations`, imported rather than
 * hand-listed (the P57/P86c drift), which is also what proves the widened
 * stream and type CHECKs (`OrderingFeeStream`) and the new tables' own.
 */

import { createHmac, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AdminOrderingReferralListSchema,
  AdminReportedOrderListSchema,
  OrderingReferralListSchema,
  OrderingStatementListSchema,
  OrderingStatementSchema,
  ReportedOrderListSchema,
  type MenuDraft,
  type OrderingCallbackEvent,
  type OrderingMode,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { OrderingReconciliation1789011210000 } from '../../src/migrations/1789011210000-OrderingReconciliation.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type {
  OrderingPartner,
  OrderingPartnersPort,
} from '../../src/modules/monetization/affiliates/ordering-partners.port.js';
import type { MenuService } from '../../src/modules/restaurant/menus/menu.service.js';
import { OrderingReferralsService } from '../../src/modules/restaurant/ordering/ordering-referrals.service.js';
import { OrderingStatementsService } from '../../src/modules/restaurant/ordering/ordering-statements.service.js';
import { MenuStore } from '../../src/modules/restaurant/menus/menu.store.js';
import {
  OrderingCallbackRefusedError,
  OrderingRegistry,
  type OrderingProvider,
} from '../../src/modules/restaurant/ordering/ordering.port.js';
import { OrderingService } from '../../src/modules/restaurant/ordering/ordering.service.js';
import {
  OrderingStore,
  isUniqueViolation,
} from '../../src/modules/restaurant/ordering/ordering.store.js';
import type { RestaurantCapabilities } from '../../src/modules/restaurant/restaurant-capabilities.service.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const BUSINESS = '98989898-3333-4000-8000-000000000001';
const OTHER_BUSINESS = '98989898-3333-4000-8000-000000000002';
const MANAGER = '98989898-3333-4000-8000-000000000003';
const MEDIA = '98989898-3333-4000-8000-000000000004';
const SECRET = 'integration-provider-secret';
/** The integration partner `test_delivery` is (TASK-106i). */
const COURIER_PARTNER = '98989898-3333-4000-8000-000000000005';
const FINANCE = '98989898-3333-4000-8000-000000000006';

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

/** A reporting provider signed with an HMAC of the raw body. */
class SignedProvider implements OrderingProvider {
  readonly key = 'test_delivery';
  readonly modes: readonly OrderingMode[] = ['delivery'];
  validateRef(): string | null {
    return null;
  }
  orderUrl(input: { externalRef: string; referralId: string }): string {
    return `https://orders.test/${input.externalRef}?ref=${input.referralId}`;
  }
  async verifyCallback(
    rawBody: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<readonly OrderingCallbackEvent[]> {
    const expected = createHmac('sha256', SECRET).update(rawBody).digest('hex');
    if (headers['x-signature'] !== expected) {
      throw new OrderingCallbackRefusedError(this.key, 'bad signature');
    }
    return JSON.parse(rawBody.toString('utf8')) as OrderingCallbackEvent[];
  }
}

function signed(events: readonly unknown[]) {
  const body = Buffer.from(JSON.stringify(events));
  return {
    body,
    headers: { 'x-signature': createHmac('sha256', SECRET).update(body).digest('hex') },
  };
}

let dataSource: DataSource;
let menus: MenuStore;
let orderingStore: OrderingStore;
let ledger: LedgerService;
let service: OrderingService;
let statements: OrderingStatementsService;
/** Who each provider is in the partner registry; set per test. */
const orderingPartners = new Map<string, OrderingPartner>();
const partnersPort: OrderingPartnersPort = {
  partnerFor: async (provider) => orderingPartners.get(provider) ?? null,
};
/** The restaurant's country, which picks the fee row. */
let country = 'US';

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

  menus = new MenuStore(dataSource);
  orderingStore = new OrderingStore(dataSource);
  const config = new FakeConfigStore({
    'ordering.providers': ['direct', 'test_delivery'],
  } as never);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  ledger = attributedLedger(
    dataSource,
    new LedgerStore(dataSource.getRepository(TransactionRow), dataSource),
    fees,
  );
  const registry = new OrderingRegistry(config as never);
  registry.register(new SignedProvider());
  const facts = {
    businessId: BUSINESS,
    name: 'The Old Hall',
    published: true,
    ownerUserId: MANAGER,
    categoryIds: [],
    coordinates: null,
    timezone: null,
  };
  service = new OrderingService(
    orderingStore,
    registry,
    {
      flagOn: vi.fn(async () => true),
      facts: vi.fn(async (id: string) => (id === BUSINESS ? { ...facts, country } : undefined)),
    } as unknown as RestaurantCapabilities,
    { assertOn: async () => undefined } as unknown as MenuService,
    config as never,
    fees,
    ledger,
    partnersPort,
  );
  statements = new OrderingStatementsService(
    orderingStore,
    registry,
    new AuditService(dataSource),
    ledger,
    partnersPort,
  );
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

/**
 * `transactions` is the append-only ledger — its trigger refuses a TRUNCATE, and
 * `fee_schedule` cannot be emptied under it (the ledger cites its rows) — so
 * every test reads its own rows by the `provider_ref` its random order id gives
 * them, and a fee row is written for a region no other test prices.
 */
beforeEach(async () => {
  // TASK-106i's statement lines reference the orders and are append-only, so
  // that migration goes down before the TRUNCATE and up after it.
  const runner = dataSource.createQueryRunner();
  try {
    await new OrderingReconciliation1789011210000().down(runner);
    await dataSource.query(`TRUNCATE restaurant_orders, restaurant_order_referrals, restaurant_ordering_links,
      restaurant_menu_imports, restaurant_menu_items, restaurant_menu_sections, restaurant_menus`);
    await new OrderingReconciliation1789011210000().up(runner);
  } finally {
    await runner.release();
  }
  country = 'US';
  orderingPartners.clear();
});

const refOf = (orderId: string): string => `ordering:test_delivery:${orderId}`;

afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

describe('the catalogues the migrations widened', () => {
  it('accepts commission_ordering on fee_schedule and transactions, and the order type', async () => {
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
       VALUES ('commission_ordering', 'NZ', now(), 'pct', 500, 'NZD')`,
    );
    await expect(
      dataSource.query(
        `INSERT INTO fee_schedule (stream, effective_date, fee_type, value, currency)
         VALUES ('commission_takeaway', now(), 'pct', 500, 'USD')`,
      ),
    ).rejects.toThrow(/fee_schedule_stream_check/u);
  });

  it('refuses a vocabulary the contracts do not catalogue', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO restaurant_ordering_links (business_id, provider, mode, external_ref)
         VALUES ($1, 'direct', 'drone', 'https://x.example')`,
        [BUSINESS],
      ),
    ).rejects.toThrow(/restaurant_ordering_links_mode_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO restaurant_menus (business_id, name, currency, status) VALUES ($1, 'M', 'USD', 'hidden')`,
        [BUSINESS],
      ),
    ).rejects.toThrow(/restaurant_menus_status_check/u);
  });
});

describe('MenuStore', () => {
  const draft: MenuDraft = {
    name: 'Dinner',
    description: null,
    sections: [
      {
        name: 'Mains',
        description: null,
        items: [
          { name: 'Risotto', description: null, priceMinor: 1_800, dietary: ['vegetarian'] },
          { name: 'Oysters', description: null, priceMinor: null, dietary: [] },
        ],
      },
    ],
  };

  it('writes a reviewed draft as one menu, once, and archives it whole', async () => {
    const imported = await menus.insertImport({
      businessId: BUSINESS,
      mediaId: MEDIA,
      currency: 'USD',
      draft,
      unmatchedDietary: ['organic'],
      createdBy: MANAGER,
    });
    expect(imported).toMatchObject({ status: 'draft', unmatchedDietary: ['organic'], draft });
    // P98b's "waiting for review" list: this business's drafts, and only drafts.
    expect((await menus.openImports(BUSINESS, 20)).map((row) => row.id)).toEqual([imported.id]);
    expect(await menus.openImports(OTHER_BUSINESS, 20)).toEqual([]);

    const [first, second] = await Promise.all([
      menus.applyImport(BUSINESS, imported.id, draft, MANAGER),
      menus.applyImport(BUSINESS, imported.id, draft, MANAGER),
    ]);
    // The import row's lock: two reviewers pressing Apply make one menu.
    expect([first, second].filter((row) => row !== null)).toHaveLength(1);
    expect(await menus.openImports(BUSINESS, 20)).toEqual([]);
    const tree = await menus.tree(BUSINESS);
    expect(tree.menus).toHaveLength(1);
    expect(tree.items.map((item) => [item.name, item.priceMinor, item.dietary])).toEqual([
      ['Risotto', 1_800, ['vegetarian']],
      ['Oysters', null, []],
    ]);
    expect(await menus.tree(OTHER_BUSINESS)).toEqual({ menus: [], sections: [], items: [] });

    const menuId = tree.menus[0]?.id ?? '';
    expect(await menus.archiveMenu(OTHER_BUSINESS, menuId, MANAGER)).toBe(false);
    expect(await menus.archiveMenu(BUSINESS, menuId, MANAGER)).toBe(true);
    expect(await menus.tree(BUSINESS)).toEqual({ menus: [], sections: [], items: [] });
    expect(await menus.archiveMenu(BUSINESS, menuId, MANAGER)).toBe(false);
  });

  it('round-trips a dish and forgets staff on erasure without losing the menu', async () => {
    const menu = await menus.insertMenu(
      BUSINESS,
      { name: 'Lunch', description: null, currency: 'GBP', position: 0 },
      MANAGER,
    );
    const section = await menus.insertSection(BUSINESS, menu.id, {
      name: 'Soups',
      description: null,
      position: 0,
    });
    const item = await menus.insertItem(section, {
      name: 'Soup',
      description: 'Of the day',
      priceMinor: 650,
      dietary: ['vegan'],
      popular: true,
      photoIds: [MEDIA],
      available: false,
      position: 3,
    });
    expect(item).toMatchObject({
      priceMinor: 650,
      photoIds: [MEDIA],
      popular: true,
      available: false,
    });
    expect(await menus.counts(BUSINESS, menu.id)).toEqual({
      menus: 1,
      sectionsInMenu: 1,
      itemsInMenu: 1,
    });
    const updated = await menus.updateItem(BUSINESS, item.id, {
      name: 'Soup',
      description: null,
      priceMinor: null,
      dietary: [],
      popular: false,
      photoIds: [],
      available: true,
      position: 0,
    });
    expect(updated).toMatchObject({ priceMinor: null, dietary: [], photoIds: [] });
    expect(
      await menus.updateItem(OTHER_BUSINESS, item.id, {
        name: 'Soup',
        description: null,
        priceMinor: 100,
        dietary: [],
        popular: false,
        photoIds: [],
        available: true,
        position: 0,
      }),
    ).toBeNull();

    const forgotten = await dataSource.transaction((manager) =>
      menus.forgetStaff(MANAGER, manager),
    );
    expect(forgotten).toBe(1);
    const [row] = (await dataSource.query(`SELECT updated_by FROM restaurant_menus WHERE id = $1`, [
      menu.id,
    ])) as { updated_by: string | null }[];
    expect(row?.updated_by).toBeNull();
  });
});

describe('OrderingStore', () => {
  it('holds one active link per provider and mode, and frees it on archive', async () => {
    const input = {
      businessId: BUSINESS,
      provider: 'direct',
      mode: 'takeout' as const,
      externalRef: 'https://oldhall.example',
      actorId: MANAGER,
    };
    const link = await orderingStore.insertLink(input);
    const clash = await orderingStore.insertLink(input).catch((error: unknown) => error);
    expect(isUniqueViolation(clash)).toBe(true);

    expect(await orderingStore.archiveLink(BUSINESS, link.id, MANAGER)).toBe(true);
    expect(await orderingStore.archiveLink(BUSINESS, link.id, MANAGER)).toBe(false);
    await expect(orderingStore.insertLink(input)).resolves.toMatchObject({ provider: 'direct' });
  });
});

/** One order as the provider reports it. */
function order(reference: string | null, overrides: Record<string, unknown> = {}) {
  return {
    providerOrderId: `order-${randomUUID()}`,
    reference,
    status: 'completed',
    subtotalMinor: 4_000,
    currency: 'USD',
    occurredAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

describe('commission attribution — the acceptance, on the real ledger', () => {
  async function referral(): Promise<string> {
    const link = await service.link({ userId: MANAGER, flags: {} }, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-42',
    });
    const tap = await service.refer(BUSINESS, { linkId: link.id, surface: 'search' }, {});
    expect(tap.url).toBe(`https://orders.test/store-42?ref=${tap.referralId}`);
    return tap.referralId;
  }

  it('records one attributed transaction on commission_ordering, priced by the fee schedule', async () => {
    const [feeRow] = (await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
       VALUES ('commission_ordering', 'US', now() - interval '1 day', 'pct', 500, 'USD')
       RETURNING id`,
    )) as { id: string }[];
    const referralId = await referral();
    const event = order(referralId);
    const { body, headers } = signed([event]);

    expect(await service.callback('test_delivery', body, headers)).toEqual(['recorded']);
    // Redelivered: the ledger's (provider, provider_ref) and the order's unique key agree.
    expect(await service.callback('test_delivery', body, headers)).toEqual(['duplicate']);

    const rows = (await dataSource.query(
      `SELECT type, payer_id, payee_id, amount, fee_amount, currency, stream, surface, region,
              provider, provider_ref, status, fee_schedule_id
         FROM transactions WHERE provider_ref = $1`,
      [refOf(event.providerOrderId)],
    )) as Record<string, unknown>[];
    expect(rows).toEqual([
      {
        type: 'order',
        payer_id: null,
        payee_id: BUSINESS,
        amount: '4000',
        fee_amount: '200',
        currency: 'USD',
        stream: 'commission_ordering',
        surface: 'search',
        region: 'US',
        provider: 'internal',
        provider_ref: `ordering:test_delivery:${event.providerOrderId}`,
        status: 'pending',
        fee_schedule_id: feeRow?.id,
      },
    ]);
    const [stored] = (await dataSource.query(
      `SELECT referral_id, commission_minor, surface, status FROM restaurant_orders`,
    )) as Record<string, unknown>[];
    expect(stored).toEqual({
      referral_id: referralId,
      commission_minor: '200',
      surface: 'search',
      status: 'completed',
    });

    const cancel = signed([{ ...event, status: 'cancelled' }]);
    expect(await service.callback('test_delivery', cancel.body, cancel.headers)).toEqual([
      'cancelled',
    ]);
    const [after] = (await dataSource.query(
      `SELECT status FROM transactions WHERE provider_ref = $1`,
      [refOf(event.providerOrderId)],
    )) as { status: string }[];
    expect(after?.status).toBe('cancelled');
  });

  it('P99b: a link texted on a call is a `phone` referral, recorded in the ledger as `system`', async () => {
    const link = await service.link({ userId: MANAGER, flags: {} }, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-42',
    });
    const texted = await service.phoneLink(BUSINESS, 'delivery', {});
    expect(texted?.url).toBe(`https://orders.test/store-42?ref=${texted?.referralId}`);
    expect(await service.phoneLink(BUSINESS, 'catering', {})).toBeNull();
    const [referralRow] = (await dataSource.query(
      `SELECT link_id, surface FROM restaurant_order_referrals WHERE id = $1`,
      [texted?.referralId],
    )) as Record<string, unknown>[];
    expect(referralRow).toEqual({ link_id: link.id, surface: 'phone' });

    const event = order(texted?.referralId as string);
    const { body, headers } = signed([event]);
    expect(await service.callback('test_delivery', body, headers)).toEqual(['recorded']);
    const [transaction] = (await dataSource.query(
      `SELECT surface, stream FROM transactions WHERE provider_ref = $1`,
      [refOf(event.providerOrderId)],
    )) as Record<string, unknown>[];
    expect(transaction).toEqual({ surface: 'system', stream: 'commission_ordering' });
    const [stored] = (await dataSource.query(
      `SELECT surface FROM restaurant_orders WHERE provider_order_id = $1`,
      [event.providerOrderId],
    )) as Record<string, unknown>[];
    expect(stored).toEqual({ surface: 'phone' });
    // The public tap is still refused a phone's surface.
    await expect(
      service.refer(BUSINESS, { linkId: link.id, surface: 'phone' }, {}),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('records an order at no fee when no fee row prices the stream, and nothing for no referral', async () => {
    country = 'CA';
    const referralId = await referral();
    const credited = order(referralId);
    const walkIn = order(null);
    const { body, headers } = signed([credited, walkIn]);

    expect(await service.callback('test_delivery', body, headers)).toEqual([
      'recorded',
      'unattributed',
    ]);
    const rows = (await dataSource.query(
      `SELECT fee_amount, fee_schedule_id FROM transactions WHERE provider_ref = ANY($1)`,
      [[refOf(credited.providerOrderId), refOf(walkIn.providerOrderId)]],
    )) as {
      fee_amount: string;
      fee_schedule_id: string | null;
    }[];
    expect(rows).toEqual([{ fee_amount: '0', fee_schedule_id: null }]);
  });

  it('refuses a forged signature and writes nothing', async () => {
    const referralId = await referral();
    const forged = order(referralId);
    const { body } = signed([forged]);

    await expect(
      service.callback('test_delivery', body, { 'x-signature': 'forged' }),
    ).rejects.toMatchObject({
      reason: 'callback_refused',
    });
    expect(
      await dataSource.query(`SELECT id FROM transactions WHERE provider_ref = $1`, [
        refOf(forged.providerOrderId),
      ]),
    ).toEqual([]);
  });
});

/** A provider statement naming `lines`, each at 200 USD unless it says otherwise. */
const statement = (
  reference: string,
  lines: {
    providerOrderId: string;
    verdict: 'accepted' | 'rejected';
    commissionMinor?: number;
  }[],
) => ({
  provider: 'test_delivery',
  reference,
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  lines: lines.map((line) => ({
    providerOrderId: line.providerOrderId,
    verdict: line.verdict,
    commissionMinor: line.commissionMinor ?? 200,
    currency: 'USD',
  })),
});

describe('reconciling claims against the provider statement — TASK-106i (q882)', () => {
  let feeRowsWritten = false;

  beforeEach(async () => {
    orderingPartners.set('test_delivery', { partnerId: COURIER_PARTNER, state: 'active' });
    if (!feeRowsWritten) {
      // 5% in the US, as the attribution tests price it; the fee schedule
      // outlives each test (the ledger cites its rows).
      const [existing] = (await dataSource.query(
        `SELECT count(*) AS n FROM fee_schedule WHERE stream = 'commission_ordering' AND region = 'US'`,
      )) as { n: string }[];
      if (Number(existing?.n ?? 0) === 0) {
        await dataSource.query(
          `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
           VALUES ('commission_ordering', 'US', now() - interval '1 day', 'pct', 500, 'USD')`,
        );
      }
      feeRowsWritten = true;
    }
  });

  /** A claim the provider reported: its order event, recorded `pending`. */
  async function claim(): Promise<ReturnType<typeof order>> {
    const link = await service.link({ userId: MANAGER, flags: {} }, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: `store-${randomUUID().slice(0, 8)}`,
    });
    const tap = await service.refer(BUSINESS, { linkId: link.id, surface: 'search' }, {});
    const event = order(tap.referralId);
    const { body, headers } = signed([event]);
    expect(await service.callback('test_delivery', body, headers)).toEqual(['recorded']);
    return event;
  }

  async function ledgerStatus(providerOrderId: string): Promise<string | undefined> {
    const [row] = (await dataSource.query(
      `SELECT status FROM transactions WHERE provider_ref = $1`,
      [refOf(providerOrderId)],
    )) as { status: string }[];
    return row?.status;
  }

  async function reconciliation(providerOrderId: string): Promise<string | undefined> {
    const [row] = (await dataSource.query(
      `SELECT reconciliation FROM restaurant_orders WHERE provider_order_id = $1`,
      [providerOrderId],
    )) as { reconciliation: string }[];
    return row?.reconciliation;
  }

  it('settles an accepted claim once: a later statement, a replay and the database all refuse a second', async () => {
    const event = await claim();
    expect(await ledgerStatus(event.providerOrderId)).toBe('pending');

    const recorded = OrderingStatementSchema.parse(
      await statements.record(
        statement('ST-1', [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
        FINANCE,
      ),
    );
    expect(recorded.partnerId).toBe(COURIER_PARTNER);
    expect(recorded.counts.settled).toBe(1);
    expect(recorded.lines).toEqual([
      expect.objectContaining({
        outcome: 'settled',
        commissionMinor: 200,
        recordedCommissionMinor: 200,
      }),
    ]);
    expect(await ledgerStatus(event.providerOrderId)).toBe('succeeded');
    expect(await reconciliation(event.providerOrderId)).toBe('settled');

    // A second statement naming it: recorded, decides nothing.
    const again = await statements.record(
      statement('ST-2', [{ providerOrderId: event.providerOrderId, verdict: 'rejected' }]),
      FINANCE,
    );
    expect(again.lines.map((line) => line.outcome)).toEqual(['already_reconciled']);
    expect(await ledgerStatus(event.providerOrderId)).toBe('succeeded');

    // The same statement recorded twice is refused whole.
    await expect(
      statements.record(
        statement('ST-1', [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
        FINANCE,
      ),
    ).rejects.toMatchObject({ reason: 'duplicate_statement' });

    // The database holds it too: one deciding line per order, and a decision never changes.
    const [orderRow] = (await dataSource.query(
      `SELECT id FROM restaurant_orders WHERE provider_order_id = $1`,
      [event.providerOrderId],
    )) as { id: string }[];
    await expect(
      dataSource.query(
        `INSERT INTO restaurant_ordering_statement_lines
           (statement_id, position, provider_order_id, order_id, verdict, outcome, commission_minor, currency)
         VALUES ($1, 9, $2, $3, 'accepted', 'settled', 200, 'USD')`,
        [again.id, event.providerOrderId, orderRow?.id],
      ),
    ).rejects.toThrow(/restaurant_ordering_statement_lines_decides_once/u);
    await expect(
      dataSource.query(`UPDATE restaurant_orders SET reconciliation = 'rejected' WHERE id = $1`, [
        orderRow?.id,
      ]),
    ).rejects.toThrow(/settled once/u);
    await expect(
      dataSource.query(`DELETE FROM restaurant_ordering_statement_lines`),
    ).rejects.toThrow(/append-only/u);

    const audit = (await dataSource.query(
      `SELECT action, actor_id FROM admin_audit WHERE entity_id = $1`,
      [recorded.id],
    )) as { action: string; actor_id: string }[];
    expect(audit).toEqual([{ action: 'ordering_statement.record', actor_id: FINANCE }]);
    const list = OrderingStatementListSchema.parse(
      await statements.list({ provider: 'test_delivery', after: null, limit: 1 }),
    );
    expect(list.items.map((item) => item.reference)).toEqual(['ST-2']);
    const next = await statements.list({
      provider: 'test_delivery',
      after: list.nextAfter,
      limit: 1,
    });
    expect(next.items.map((item) => item.reference)).toEqual(['ST-1']);
  });

  it('fails a rejected claim, and a later cancellation reverses nothing', async () => {
    const event = await claim();
    await statements.record(
      statement('ST-R', [{ providerOrderId: event.providerOrderId, verdict: 'rejected' }]),
      FINANCE,
    );
    expect(await ledgerStatus(event.providerOrderId)).toBe('failed');
    expect(await reconciliation(event.providerOrderId)).toBe('rejected');

    const cancel = signed([{ ...event, status: 'cancelled' }]);
    expect(await service.callback('test_delivery', cancel.body, cancel.headers)).toEqual([
      'cancelled',
    ]);
    expect(await ledgerStatus(event.providerOrderId)).toBe('failed');
    expect(
      await dataSource.query(`SELECT id FROM transactions WHERE provider_ref = $1`, [
        `${refOf(event.providerOrderId)}:cancelled`,
      ]),
    ).toEqual([]);
  });

  it('reverses a settled claim that is cancelled afterwards', async () => {
    const event = await claim();
    await statements.record(
      statement('ST-C', [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
      FINANCE,
    );
    const cancel = signed([{ ...event, status: 'cancelled' }]);
    await service.callback('test_delivery', cancel.body, cancel.headers);
    expect(await ledgerStatus(event.providerOrderId)).toBe('refunded');
  });

  it('leaves a claim accepted at another figure pending, for a later statement to settle', async () => {
    const event = await claim();
    const first = await statements.record(
      statement('ST-M1', [
        { providerOrderId: event.providerOrderId, verdict: 'accepted', commissionMinor: 150 },
      ]),
      FINANCE,
    );
    expect(first.lines.map((line) => [line.outcome, line.recordedCommissionMinor])).toEqual([
      ['mismatch', 200],
    ]);
    expect(await ledgerStatus(event.providerOrderId)).toBe('pending');
    const second = await statements.record(
      statement('ST-M2', [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
      FINANCE,
    );
    expect(second.counts).toMatchObject({ settled: 1, mismatch: 0 });
    expect(await ledgerStatus(event.providerOrderId)).toBe('succeeded');
  });

  it('names an order nobody recorded and one cancelled before the statement', async () => {
    const event = await claim();
    const cancel = signed([{ ...event, status: 'cancelled' }]);
    await service.callback('test_delivery', cancel.body, cancel.headers);
    const recorded = await statements.record(
      statement('ST-U', [
        { providerOrderId: 'never-referred', verdict: 'accepted' },
        { providerOrderId: event.providerOrderId, verdict: 'accepted' },
      ]),
      FINANCE,
    );
    expect(recorded.lines.map((line) => [line.outcome, line.orderId === null])).toEqual([
      ['unknown_order', true],
      ['cancelled', false],
    ]);
    expect(await ledgerStatus(event.providerOrderId)).toBe('cancelled');
  });

  it('refuses a provider no integration partner is, and one nobody registered', async () => {
    const event = await claim();
    orderingPartners.clear();
    await expect(
      statements.record(
        statement('ST-N', [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
        FINANCE,
      ),
    ).rejects.toMatchObject({ reason: 'no_ordering_partner' });
    await expect(
      statements.record(
        {
          ...statement('ST-N', [{ providerOrderId: 'x', verdict: 'accepted' }]),
          provider: 'nobody',
        },
        FINANCE,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      statements.record({ ...statement('ST-N', []), lines: [] }, FINANCE),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(await ledgerStatus(event.providerOrderId)).toBe('pending');
    expect(await dataSource.query(`SELECT id FROM restaurant_ordering_statements`)).toEqual([]);
  });

  it('settles a claim once when two statements race over it', async () => {
    const event = await claim();
    const results = await Promise.allSettled(
      ['ST-A', 'ST-B', 'ST-C2'].map((reference) =>
        statements.record(
          statement(reference, [{ providerOrderId: event.providerOrderId, verdict: 'accepted' }]),
          FINANCE,
        ),
      ),
    );
    const outcomes = results.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.lines.map((line) => line.outcome) : ['error'],
    );
    expect(outcomes.toSorted()).toEqual(['already_reconciled', 'already_reconciled', 'settled']);
    const [count] = (await dataSource.query(
      `SELECT count(*) AS n FROM restaurant_ordering_statement_lines WHERE outcome = 'settled'`,
    )) as { n: string }[];
    expect(Number(count?.n)).toBe(1);
    expect(await ledgerStatus(event.providerOrderId)).toBe('succeeded');
  });

  it("prices a claim with the provider's integration partner as partner_id", async () => {
    country = 'GB';
    const [partnerRow] = (await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('commission_ordering', 'GB', $1, now() - interval '1 day', 'pct', 700, 'USD')
       RETURNING id`,
      [COURIER_PARTNER],
    )) as { id: string }[];
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
       VALUES ('commission_ordering', 'GB', now() - interval '1 day', 'pct', 1000, 'USD')`,
    );
    const event = await claim();
    const [row] = (await dataSource.query(
      `SELECT fee_amount, fee_schedule_id, partner_id FROM transactions WHERE provider_ref = $1`,
      [refOf(event.providerOrderId)],
    )) as Record<string, unknown>[];
    expect(row).toEqual({
      fee_amount: '280',
      fee_schedule_id: partnerRow?.id,
      partner_id: COURIER_PARTNER,
    });
  });

  it('TASK-339: lists the taps and the reported orders, newest first, with where each claim stands', async () => {
    const lists = new OrderingReferralsService(orderingStore);
    const link = await service.link({ userId: MANAGER, flags: {} }, BUSINESS, {
      provider: 'test_delivery',
      mode: 'delivery',
      externalRef: 'store-lists',
    });
    const taps: { referralId: string }[] = [];
    for (const surface of ['search', 'business_page', 'product_page'] as const) {
      taps.push(await service.refer(BUSINESS, { linkId: link.id, surface }, {}));
    }
    // Orders from the first two taps; the third tap has none.
    const first = order(taps[0]?.referralId ?? null, {
      occurredAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const second = order(taps[1]?.referralId ?? null, {
      occurredAt: new Date(Date.now() + 120_000).toISOString(),
    });
    const reported = signed([first, second]);
    expect(await service.callback('test_delivery', reported.body, reported.headers)).toEqual([
      'recorded',
      'recorded',
    ]);
    // The provider's statement accepts the first; the provider cancels the second.
    await statements.record(
      statement('ST-LISTS', [{ providerOrderId: first.providerOrderId, verdict: 'accepted' }]),
      FINANCE,
    );
    const cancel = signed([{ ...second, status: 'cancelled' }]);
    expect(await service.callback('test_delivery', cancel.body, cancel.headers)).toEqual([
      'cancelled',
    ]);

    const referrals = OrderingReferralListSchema.parse(await lists.referralsOf(BUSINESS, 50));
    expect(referrals.total).toBe(3);
    expect(referrals.items.map((item) => [item.surface, item.reported])).toEqual([
      ['product_page', false],
      ['business_page', true],
      ['search', true],
    ]);
    expect(referrals.items.every((item) => item.provider === 'test_delivery')).toBe(true);
    // A limit shortens the page and never the count.
    const page = await lists.referralsOf(BUSINESS, 2);
    expect(page.items).toHaveLength(2);
    expect(page.total).toBe(3);
    expect(await lists.referralsOf(OTHER_BUSINESS, 50)).toEqual({ items: [], total: 0 });

    const orders = ReportedOrderListSchema.parse(await lists.ordersOf(BUSINESS, 50));
    expect(orders.total).toBe(2);
    expect(orders.items.map((item) => [item.providerOrderId, item.standing])).toEqual([
      [second.providerOrderId, 'reversed'],
      [first.providerOrderId, 'approved'],
    ]);
    expect(orders.items[0]?.cancelledAt).not.toBeNull();
    expect(orders.items[1]).toMatchObject({
      subtotalMinor: 4_000,
      currency: 'USD',
      surface: 'search',
      mode: 'delivery',
      cancelledAt: null,
    });
    // The restaurant's list has no commission: that is the provider's debt to JEIGER.
    expect(orders.items.some((item) => 'commissionMinor' in item)).toBe(false);
    expect(await lists.ordersOf(OTHER_BUSINESS, 50)).toEqual({ items: [], total: 0 });

    // An administrator reads every restaurant's, with the claim itself.
    const adminOrders = AdminReportedOrderListSchema.parse(await lists.adminOrders(null, 50));
    expect(adminOrders.items[1]).toMatchObject({
      businessId: BUSINESS,
      referralId: taps[0]?.referralId,
      commissionMinor: 200,
      status: 'completed',
      reconciliation: 'settled',
      standing: 'approved',
    });
    expect(adminOrders.items[0]).toMatchObject({ status: 'cancelled', standing: 'reversed' });
    const adminReferrals = AdminOrderingReferralListSchema.parse(
      await lists.adminReferrals(BUSINESS, 50),
    );
    expect(adminReferrals.total).toBe(3);
    expect(adminReferrals.items.every((item) => item.businessId === BUSINESS)).toBe(true);
    expect((await lists.adminReferrals(OTHER_BUSINESS, 50)).total).toBe(0);
  });
});
