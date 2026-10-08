/**
 * The partner registry and affiliate attribution against a real PostgreSQL
 * with **every** migration applied (TASK-106c · `MON-4`).
 *
 * Real: the store, the six tables and their CHECKs, unique keys and triggers,
 * `admin_audit`, and the **fee engine** (`FeeResolverService` over
 * `fee_schedule`), so a commission is resolved the way production resolves it —
 * the partner as the row's `partner_id`, the gift's region, the paid instant.
 *
 * Faked: the other modules' ports — the flag, a gift's facts, the product and
 * listing reads, the buyer's role grants — and Redis (an in-memory counter that
 * can be told to fail), so the clock and the failures are the test's.
 *
 * The acceptance: **window edges, last-click, self-referral and fraud
 * refusals, attributed once.**
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AFFILIATE_CODE_ALPHABET,
  AffiliateConversionListSchema,
  AdminAffiliateConversionSchema,
  BusinessAffiliateSchema,
  configKey,
  PartnerSchema,
  type ConfigKey,
  type CurrencyCode,
  type DomainEventEnvelope,
  type PartnerInput,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { Affiliates1789010900000 } from '../../src/migrations/1789010900000-Affiliates.js';
import { AffiliatePayouts1789011200000 } from '../../src/migrations/1789011200000-AffiliatePayouts.js';
import { WhiteLabelBrands1789011500000 } from '../../src/migrations/1789011500000-WhiteLabelBrands.js';
import type { BusinessService } from '../../src/modules/business/listing/business.service.js';
import type { ProductService } from '../../src/modules/business/products/product.service.js';
import type { GiftFacts, GiftFactsPort } from '../../src/modules/commerce/gifts/gift-facts.port.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { RbacService } from '../../src/modules/config/rbac/rbac.service.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import {
  AffiliateClicksService,
  type AffiliatesRedis,
} from '../../src/modules/monetization/affiliates/affiliate-clicks.service.js';
import { AffiliateConversionsService } from '../../src/modules/monetization/affiliates/affiliate-conversions.service.js';
import { AffiliateLinksService } from '../../src/modules/monetization/affiliates/affiliate-links.service.js';
import { AffiliatePartnersService } from '../../src/modules/monetization/affiliates/affiliate-partners.service.js';
import { AffiliatesDataRightsContributor } from '../../src/modules/monetization/affiliates/affiliates-data-rights.contributor.js';
import { AffiliatesStore } from '../../src/modules/monetization/affiliates/affiliates.store.js';
import { AffiliateRejectedError } from '../../src/modules/monetization/affiliates/affiliates.types.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const DAY = 86_400_000;
const ADMIN = 'a6c00000-0000-4000-8000-000000000001';
const BUYER = 'a6c00000-0000-4000-8000-000000000002';
const STAFF = 'a6c00000-0000-4000-8000-000000000003';
const SOLO = 'a6c00000-0000-4000-8000-000000000004';
/** A hotel concierge desk: the affiliate business. */
const CONCIERGE = 'b6c00000-0000-4000-8000-000000000001';
/** A bakery whose products are gifted. */
const BAKERY = 'b6c00000-0000-4000-8000-000000000002';
const CAKE = 'c6c00000-0000-4000-8000-000000000001';
const BREAD = 'c6c00000-0000-4000-8000-000000000002';
const HIDDEN = 'c6c00000-0000-4000-8000-000000000003';
const CONCIERGE_PRODUCT = 'c6c00000-0000-4000-8000-000000000004';

/** Contracts start here; clicks and purchases are placed after it. */
const T0 = Date.parse('2026-09-01T00:00:00.000Z');
const at = (ms: number): Date => new Date(T0 + ms);

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- in order, once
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

/** Every key at its catalogued default, with overrides for the fraud thresholds. */
const overrides = new Map<string, unknown>();
const config = {
  async get(key: ConfigKey): Promise<unknown> {
    if (overrides.has(key)) return overrides.get(key);
    const fallback = configKey(key)?.default;
    if (fallback !== undefined) return fallback;
    throw new ConfigValueUnavailableError(key);
  },
};

let flagOn = true;
const flags = { isOn: async () => flagOn } as unknown as FlagsService;

const businessRows: Record<string, { id: string; status: string }> = {
  [CONCIERGE]: { id: CONCIERGE, status: 'published' },
  [BAKERY]: { id: BAKERY, status: 'published' },
};
const businesses = {
  async get(id: string) {
    const row = businessRows[id];
    if (row === undefined) throw new Error('No such business.');
    return row;
  },
} as unknown as BusinessService;

const productRows: Record<string, { id: string; businessId: string; public: boolean }> = {
  [CAKE]: { id: CAKE, businessId: BAKERY, public: true },
  [BREAD]: { id: BREAD, businessId: BAKERY, public: true },
  [HIDDEN]: { id: HIDDEN, businessId: BAKERY, public: false },
  [CONCIERGE_PRODUCT]: { id: CONCIERGE_PRODUCT, businessId: CONCIERGE, public: true },
};
const products = {
  async getPublic(id: string) {
    const row = productRows[id];
    if (row?.public !== true) throw new Error('No such product.');
    return row;
  },
} as unknown as ProductService;

/** Who holds a role where: STAFF works at the concierge desk. */
const grants = new Map<string, string[]>([[STAFF, [CONCIERGE]]]);
const rbac = {
  async grantsOf(userId: string) {
    return (grants.get(userId) ?? []).map((scopeId) => ({ role: 'business.manager', scopeId }));
  },
} as unknown as RbacService;

/** Redis as the click service uses it: counters, and a salt — either can be told to fail. */
class FakeRedis implements AffiliatesRedis {
  readonly values = new Map<string, string>();
  readonly counters = new Map<string, number>();
  failing = false;

  async incr(key: string): Promise<number> {
    if (this.failing) throw new Error('redis down');
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }
  async expire(): Promise<number> {
    return 1;
  }
  async pttl(): Promise<number> {
    return 1;
  }
  async get(key: string): Promise<string | null> {
    if (this.failing) throw new Error('redis down');
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<'OK' | null> {
    if (this.failing) throw new Error('redis down');
    if (this.values.has(key)) return null;
    this.values.set(key, value);
    return 'OK';
  }
}

const gifts = new Map<string, GiftFacts>();
const giftFacts: GiftFactsPort = { factsOf: async (id) => gifts.get(id) ?? null };

let dataSource: DataSource;
let store: AffiliatesStore;
let redis: FakeRedis;
let partners: AffiliatePartnersService;
let links: AffiliateLinksService;
let clicks: AffiliateClicksService;
let conversions: AffiliateConversionsService;
let giftCounter = 0;

function gift(input: {
  paidAt: Date | null;
  buyer?: string | null;
  productId?: string;
  businessId?: string;
  amountMinor?: number;
  currency?: CurrencyCode;
  moneyReturned?: boolean;
}): string {
  giftCounter += 1;
  const id = `d6c00000-0000-4000-8000-${String(giftCounter).padStart(12, '0')}`;
  gifts.set(id, {
    giftId: id,
    productId: input.productId ?? CAKE,
    businessId: input.businessId ?? BAKERY,
    buyerUserId: input.buyer === undefined ? BUYER : input.buyer,
    amountMinor: input.amountMinor ?? 10_000,
    currency: input.currency ?? 'CAD',
    region: 'CA',
    status: input.moneyReturned === true ? 'refunded' : 'active',
    paidAt: input.paidAt,
    moneyReturned: input.moneyReturned ?? false,
  });
  return id;
}

function refund(giftId: string): void {
  const facts = gifts.get(giftId);
  if (facts === undefined) throw new Error('no such gift');
  gifts.set(giftId, { ...facts, status: 'refunded', moneyReturned: true });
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

async function feeRow(input: {
  partnerId: string | null;
  feeType: 'pct' | 'fixed';
  value: number;
  currency?: string;
}): Promise<void> {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
     VALUES ('affiliate_commission', 'CA', $1, '2026-01-01', $2, $3, $4)`,
    [input.partnerId, input.feeType, input.value, input.currency ?? 'CAD'],
  );
}

const affiliateInput = (overrides_: Partial<PartnerInput> = {}): PartnerInput => ({
  kind: 'affiliate',
  name: 'Harbour Concierge',
  country: 'CA',
  businessId: CONCIERGE,
  userId: null,
  website: 'https://concierge.example',
  notes: 'Met at the trade fair.',
  ...overrides_,
});

/** An active partner with an active 30-day contract from T0. */
async function activePartner(input: Partial<PartnerInput> = {}, windowDays = 30): Promise<string> {
  const partner = await partners.create(affiliateInput(input), ADMIN);
  await partners.transition(partner.id, { action: 'activate', reason: null }, ADMIN);
  const contract = await partners.createContract(
    partner.id,
    {
      startsAt: new Date(T0).toISOString(),
      endsAt: null,
      cookieWindowDays: windowDays,
      attributionModel: 'last_click',
      terms: null,
    },
    ADMIN,
  );
  await partners.transitionContract(partner.id, contract.id, 'activate', ADMIN, at(0));
  return partner.id;
}

async function linkFor(
  partnerId: string,
  target: { kind: 'product' | 'venue'; id: string } = { kind: 'product', id: CAKE },
) {
  const partner = await partners.partnerOr404(partnerId);
  return links.create(
    partner,
    { targetKind: target.kind, targetId: target.id, label: null },
    ADMIN,
    { audited: true },
    at(DAY),
  );
}

/** A click on `code` at `when`, claimed by `buyer` straight away. */
async function clickAndClaim(code: string, when: Date, buyer = BUYER, ip = '203.0.113.7') {
  const click = await clicks.click({ code, surface: 'web' }, { ip }, when);
  await clicks.claim(click.clickId, buyer, when);
  return click;
}

async function conversionRows(): Promise<{ state: string; refusal_reason: string | null }[]> {
  return dataSource.query(
    `SELECT state, refusal_reason FROM affiliate_conversions ORDER BY created_at, id`,
  );
}

async function entryRows(): Promise<{ kind: string; amount_minor: string }[]> {
  return dataSource.query(
    `SELECT kind, amount_minor FROM affiliate_commission_entries ORDER BY created_at, id`,
  );
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    // oxlint-disable-next-line no-await-in-loop -- migrations run in order
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // The entries are append-only (no TRUNCATE), so each test gets the tables
  // fresh by taking the migration down and up again — after the fee rows its
  // `down` refuses to revert past. TASK-106i's payouts reference these tables,
  // so that migration goes down first and up last.
  await dataSource.query(`DELETE FROM fee_schedule`);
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
  flagOn = true;
  overrides.clear();
  gifts.clear();
  redis = new FakeRedis();
  store = new AffiliatesStore(dataSource);
  const audit = new AuditService(dataSource);
  partners = new AffiliatePartnersService(store, audit, flags, businesses);
  links = new AffiliateLinksService(store, audit, flags, businesses, products, config as never);
  clicks = new AffiliateClicksService(store, config as never, flags, rbac, redis);
  conversions = new AffiliateConversionsService(
    store,
    clicks,
    config as never,
    flags,
    new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    ),
    giftFacts,
  );
});

describe('migration', () => {
  it('goes down and up again, and refuses to revert past an affiliate_commission row', async () => {
    const tables = async () =>
      (
        (await dataSource.query(
          `SELECT table_name FROM information_schema.tables
            WHERE table_name IN ('partners', 'partner_contracts', 'affiliate_links',
              'affiliate_clicks', 'affiliate_conversions', 'affiliate_commission_entries')
            ORDER BY table_name`,
        )) as { table_name: string }[]
      ).map((row) => row.table_name);
    expect(await tables()).toHaveLength(6);

    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    const runner = dataSource.createQueryRunner();
    try {
      await expect(new Affiliates1789010900000().down(runner)).rejects.toThrow(/Refusing/u);
      await dataSource.query(`DELETE FROM fee_schedule`);
      await new WhiteLabelBrands1789011500000().down(runner);
      await new AffiliatePayouts1789011200000().down(runner);
      await new Affiliates1789010900000().down(runner);
      expect(await tables()).toEqual([]);
      // The stream is gone from the CHECK with the tables.
      await expect(
        dataSource.query(
          `INSERT INTO fee_schedule (stream, effective_date, fee_type, value, currency)
           VALUES ('affiliate_commission', '2026-01-01', 'pct', 1, 'CAD')`,
        ),
      ).rejects.toThrow(/fee_schedule_stream_check/u);
      await new Affiliates1789010900000().up(runner);
      await new AffiliatePayouts1789011200000().up(runner);
      await new WhiteLabelBrands1789011500000().up(runner);
    } finally {
      await runner.release();
    }
    expect(await tables()).toHaveLength(6);
  });
});

describe('the registry', () => {
  it('registers, activates and audits a partner, one live partner per business', async () => {
    const created = await partners.create(affiliateInput(), ADMIN);
    expect(PartnerSchema.parse(created)).toMatchObject({ state: 'pending', contract: null });
    expect(await rejection(partners.create(affiliateInput({ name: 'Again' }), ADMIN))).toBe(
      'already_partner',
    );
    expect(
      await rejection(
        partners.create(
          affiliateInput({ businessId: 'b6c00000-0000-4000-8000-0000000000ff' }),
          ADMIN,
        ),
      ),
    ).toBe('not_found');

    const active = await partners.transition(
      created.id,
      { action: 'activate', reason: null },
      ADMIN,
    );
    expect(active.state).toBe('active');
    expect(
      await rejection(partners.transition(created.id, { action: 'suspend', reason: null }, ADMIN)),
    ).toBe('invalid');
    expect(
      await rejection(partners.transition(created.id, { action: 'activate', reason: null }, ADMIN)),
    ).toBe('invalid_transition');

    const audits = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_id = $1 ORDER BY at`,
      [created.id],
    )) as { action: string }[];
    expect(audits.map((row) => row.action)).toEqual(['partner.create', 'partner.transition']);

    // Terminated, the business can be registered again — a new row.
    await partners.transition(created.id, { action: 'terminate', reason: 'Fraud.' }, ADMIN);
    expect((await partners.create(affiliateInput(), ADMIN)).id).not.toBe(created.id);
  });

  it('a business applies from its dashboard, pending, and never reads the notes', async () => {
    flagOn = false;
    expect(
      await rejection(
        partners.apply(BAKERY, { name: 'Bakery', country: 'CA', website: null }, STAFF),
      ),
    ).toBe('switched_off');
    flagOn = true;
    const applied = await partners.apply(
      BAKERY,
      { name: 'Bakery', country: 'CA', website: null },
      STAFF,
    );
    expect(BusinessAffiliateSchema.parse(applied).partner).toMatchObject({
      state: 'pending',
      businessId: BAKERY,
      kind: 'affiliate',
    });
    expect(
      await rejection(
        partners.apply(BAKERY, { name: 'Twice', country: 'CA', website: null }, STAFF),
      ),
    ).toBe('already_partner');
    expect((await partners.ofBusiness(CONCIERGE)).partner).toBeNull();
  });

  it('activating a contract ends the one before it; a terminated partner takes none', async () => {
    const partnerId = await activePartner();
    const second = await partners.createContract(
      partnerId,
      {
        startsAt: new Date(T0 + 10 * DAY).toISOString(),
        endsAt: null,
        cookieWindowDays: 7,
        attributionModel: 'last_click',
        terms: 'Seven days.',
      },
      ADMIN,
    );
    await partners.transitionContract(partnerId, second.id, 'activate', ADMIN, at(10 * DAY));
    const states = (await partners.contracts(partnerId)).map((c) => c.state).toSorted();
    expect(states).toEqual(['active', 'ended']);
    expect((await partners.get(partnerId)).contract?.id).toBe(second.id);
    // The database holds it too.
    await expect(
      dataSource.query(
        `UPDATE partner_contracts SET state = 'active', activated_at = now()
                         WHERE partner_id = $1 AND state = 'ended'`,
        [partnerId],
      ),
    ).rejects.toThrow(/partner_contracts_one_active/u);

    await partners.transition(partnerId, { action: 'terminate', reason: 'Ended.' }, ADMIN);
    expect((await partners.get(partnerId)).contract).toBeNull();
    expect(
      await rejection(
        partners.createContract(
          partnerId,
          {
            startsAt: new Date(T0).toISOString(),
            endsAt: null,
            cookieWindowDays: 7,
            attributionModel: 'last_click',
            terms: null,
          },
          ADMIN,
        ),
      ),
    ).toBe('not_active');
  });
});

describe('links and tracking codes', () => {
  it('needs an active partner of a linking kind, a contract in force and the flag', async () => {
    const pending = await partners.create(affiliateInput(), ADMIN);
    const row = await partners.partnerOr404(pending.id);
    const input = { targetKind: 'product' as const, targetId: CAKE, label: null };
    expect(await rejection(links.create(row, input, ADMIN, { audited: true }, at(DAY)))).toBe(
      'not_active',
    );
    await partners.transition(pending.id, { action: 'activate', reason: null }, ADMIN);
    // Active, but no contract yet.
    expect(await rejection(links.create(row, input, ADMIN, { audited: true }, at(DAY)))).toBe(
      'not_active',
    );

    const integration = await partners.create(
      affiliateInput({ kind: 'integration', businessId: null, name: 'Courier Co' }),
      ADMIN,
    );
    expect(
      await rejection(
        links.create(await partners.partnerOr404(integration.id), input, ADMIN, { audited: true }),
      ),
    ).toBe('not_linking');

    const partnerId = await activePartner({ businessId: null, userId: SOLO, name: 'Solo' });
    flagOn = false;
    expect(await rejection(linkFor(partnerId))).toBe('switched_off');
  });

  it('refuses an unknown or hidden target and the partner’s own; mints a well-formed code', async () => {
    const partnerId = await activePartner();
    expect(await rejection(linkFor(partnerId, { kind: 'product', id: HIDDEN }))).toBe(
      'unknown_target',
    );
    expect(
      await rejection(
        linkFor(partnerId, { kind: 'venue', id: 'b6c00000-0000-4000-8000-0000000000ff' }),
      ),
    ).toBe('unknown_target');
    expect(await rejection(linkFor(partnerId, { kind: 'venue', id: CONCIERGE }))).toBe(
      'own_target',
    );
    expect(await rejection(linkFor(partnerId, { kind: 'product', id: CONCIERGE_PRODUCT }))).toBe(
      'own_target',
    );

    const link = await linkFor(partnerId);
    expect(link.code).toMatch(new RegExp(`^[${AFFILIATE_CODE_ALPHABET}]{10}$`, 'u'));
    // TASK-106p · the shared URL is the consumer origin's `/a/<code>`.
    expect(link.url).toBe(`https://jeiger.app/a/${link.code}`);
    expect(link).toMatchObject({ targetKind: 'product', targetId: CAKE, businessId: BAKERY });
    const venue = await linkFor(partnerId, { kind: 'venue', id: BAKERY });
    expect(venue.businessId).toBe(BAKERY);
    expect((await links.list(partnerId, { after: null, limit: 1 })).nextAfter).not.toBeNull();
  });
});

describe('clicks and claims', () => {
  it('a link that cannot be followed is one reason, whatever the cause', async () => {
    const partnerId = await activePartner();
    const link = await linkFor(partnerId);
    const follow = (code: string) =>
      rejection(clicks.click({ code, surface: 'web' }, { ip: '203.0.113.7' }, at(2 * DAY)));
    expect(await follow('NOTACODE00')).toBe('unknown_code');
    expect(await follow('nope')).toBe('unknown_code');
    // Typed loosely, it still follows.
    expect(await follow(`${link.code.slice(0, 5).toLowerCase()}-${link.code.slice(5)}`)).toBe(
      'accepted',
    );

    await partners.transition(partnerId, { action: 'suspend', reason: 'Review.' }, ADMIN);
    expect(await follow(link.code)).toBe('unknown_code');
    await partners.transition(partnerId, { action: 'reinstate', reason: null }, ADMIN);
    await links.disable(partnerId, link.id, ADMIN, { audited: true }, at(2 * DAY));
    expect(await follow(link.code)).toBe('unknown_code');
  });

  it('fixes the window at the click, from the contract in force then', async () => {
    const partnerId = await activePartner({}, 14);
    const link = await linkFor(partnerId);
    const click = await clicks.click(
      { code: link.code, surface: 'phone' },
      { ip: undefined },
      at(2 * DAY),
    );
    expect(Date.parse(click.expiresAt)).toBe(T0 + 16 * DAY);
    expect(click).toMatchObject({ targetKind: 'product', targetId: CAKE });
  });

  it('records clicks past the hourly velocity as invalid, answered like any other', async () => {
    overrides.set('affiliates.click_velocity_per_hour', 2);
    const partnerId = await activePartner();
    const link = await linkFor(partnerId);
    const results = [];
    for (let i = 0; i < 4; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order: the counter is the subject
      const click = await clicks.click(
        { code: link.code, surface: 'web' },
        { ip: '198.51.100.1' },
        at(2 * DAY + i),
      );
      results.push(click);
    }
    // Another network is counted on its own.
    await clicks.click({ code: link.code, surface: 'web' }, { ip: '198.51.100.2' }, at(2 * DAY));
    expect(results.every((r) => typeof r.clickId === 'string')).toBe(true);
    const reasons = (await dataSource.query(
      `SELECT invalid_reason FROM affiliate_clicks ORDER BY clicked_at, id`,
    )) as { invalid_reason: string | null }[];
    expect(reasons.filter((r) => r.invalid_reason === 'velocity')).toHaveLength(2);
    expect(reasons.filter((r) => r.invalid_reason === null)).toHaveLength(3);

    // No address is written anywhere; the counter's key is salted.
    const keys = [...redis.counters.keys()].join(' ');
    expect(keys).not.toContain('198.51.100.1');

    // A counter that cannot be reached fails closed: the click counts for nothing.
    redis.failing = true;
    await clicks.click({ code: link.code, surface: 'web' }, { ip: '198.51.100.9' }, at(3 * DAY));
    const [last] = (await dataSource.query(
      `SELECT invalid_reason FROM affiliate_clicks ORDER BY clicked_at DESC LIMIT 1`,
    )) as { invalid_reason: string | null }[];
    expect(last?.invalid_reason).toBe('velocity');
  });

  it('the first claim wins, a closed window cannot be claimed, and the partner’s staff are marked', async () => {
    const partnerId = await activePartner({}, 1);
    const link = await linkFor(partnerId);
    const click = await clicks.click(
      { code: link.code, surface: 'web' },
      { ip: '203.0.113.7' },
      at(2 * DAY),
    );
    await clicks.claim(click.clickId, BUYER, at(2 * DAY + 1));
    await clicks.claim(click.clickId, SOLO, at(2 * DAY + 2));
    expect((await store.click(click.clickId))?.userId).toBe(BUYER);

    const late = await clicks.click(
      { code: link.code, surface: 'web' },
      { ip: '203.0.113.8' },
      at(2 * DAY),
    );
    await clicks.claim(late.clickId, BUYER, at(3 * DAY));
    expect((await store.click(late.clickId))?.userId).toBeNull();

    const own = await clicks.click(
      { code: link.code, surface: 'web' },
      { ip: '203.0.113.9' },
      at(2 * DAY),
    );
    await clicks.claim(own.clickId, STAFF, at(2 * DAY + 1));
    expect(await store.click(own.clickId)).toMatchObject({
      userId: STAFF,
      invalidReason: 'self_referral',
    });
    // A click id that does not exist answers the same nothing.
    await clicks.claim('e6c00000-0000-4000-8000-000000000001', BUYER, at(2 * DAY));
  });
});

describe('attribution (the acceptance)', () => {
  it('a click claimed after the purchase never earns on it (q1115)', async () => {
    const partnerId = await activePartner();
    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    const link = await linkFor(partnerId);
    const click = await clicks.click(
      { code: link.code, surface: 'web' },
      { ip: '203.0.113.7' },
      at(2 * DAY),
    );
    const paidAt = at(3 * DAY);
    await clicks.claim(click.clickId, BUYER, new Date(paidAt.getTime() + 1));
    expect(await conversions.reconcileGift(gift({ paidAt }))).toEqual({
      outcome: 'ignored',
      why: 'no_click',
    });
    // Claimed at the purchase instant, it still counts.
    const second = await clicks.click(
      { code: link.code, surface: 'web' },
      { ip: '203.0.113.8' },
      at(2 * DAY),
    );
    await clicks.claim(second.clickId, BUYER, paidAt);
    expect(await conversions.reconcileGift(gift({ paidAt }))).toMatchObject({
      outcome: 'attributed',
    });
  });

  it('window edges: the last millisecond earns, the closing instant does not', async () => {
    const partnerId = await activePartner({}, 30);
    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    const link = await linkFor(partnerId);
    const click = await clickAndClaim(link.code, at(2 * DAY));
    const closes = Date.parse(click.expiresAt);
    expect(closes).toBe(T0 + 32 * DAY);

    const inside = gift({ paidAt: new Date(closes - 1) });
    const outside = gift({ paidAt: new Date(closes) });
    const before = gift({ paidAt: at(2 * DAY - 1) });
    expect(await conversions.reconcileGift(inside)).toMatchObject({ outcome: 'attributed' });
    expect(await conversions.reconcileGift(outside)).toEqual({
      outcome: 'ignored',
      why: 'no_click',
    });
    expect(await conversions.reconcileGift(before)).toEqual({
      outcome: 'ignored',
      why: 'no_click',
    });
    expect(await conversionRows()).toEqual([{ state: 'attributed', refusal_reason: null }]);
  });

  it('last click: the latest covering click earns, at the partner’s own rate, capped', async () => {
    const first = await activePartner();
    const second = await activePartner({ businessId: null, userId: SOLO, name: 'Solo Blogger' });
    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    await feeRow({ partnerId: second, feeType: 'fixed', value: 50_000 });
    const firstLink = await linkFor(first, { kind: 'venue', id: BAKERY });
    const secondLink = await linkFor(second);
    const otherProduct = await linkFor(first, { kind: 'product', id: BREAD });

    await clickAndClaim(firstLink.code, at(2 * DAY));
    await clickAndClaim(secondLink.code, at(3 * DAY));
    // Later, but for another product: it does not cover a cake.
    await clickAndClaim(otherProduct.code, at(4 * DAY));

    const cake = gift({ paidAt: at(5 * DAY), amountMinor: 12_000 });
    const result = await conversions.reconcileGift(cake);
    expect(result.outcome).toBe('attributed');
    const [row] = (await conversions.list({ partnerId: null, state: null, after: null, limit: 10 }))
      .items;
    expect(AdminAffiliateConversionSchema.parse(row)).toMatchObject({
      partnerId: second,
      linkId: secondLink.id,
      buyerUserId: BUYER,
      // The partner's fixed 500.00 is capped at the 120.00 purchase.
      commissionMinor: 12_000,
      priced: true,
      targetKind: 'product',
    });

    // Bread: only the first partner's bread link and venue link cover it; bread's link is later.
    const bread = gift({ paidAt: at(5 * DAY), productId: BREAD, amountMinor: 4_000 });
    await conversions.reconcileGift(bread);
    const partnerView = await conversions.ofPartner(first, { after: null, limit: 10 });
    expect(AffiliateConversionListSchema.parse(partnerView).items).toHaveLength(1);
    expect(partnerView.items[0]).toMatchObject({ linkId: otherProduct.id, commissionMinor: 200 });
    // The partner's view never says who bought.
    expect(partnerView.items[0]).not.toHaveProperty('buyerUserId');
  });

  it('self-referral is refused and earns nothing: the partner’s staff, its own sale, its own account', async () => {
    const desk = await activePartner();
    const solo = await activePartner({ businessId: null, userId: SOLO, name: 'Solo' });
    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    const deskLink = await linkFor(desk);
    const soloLink = await linkFor(solo);

    // The desk's own staff bought through the desk's link.
    const staffClick = await clicks.click(
      { code: deskLink.code, surface: 'web' },
      { ip: '203.0.113.1' },
      at(2 * DAY),
    );
    await store.claimClick({
      id: staffClick.clickId,
      userId: STAFF,
      at: at(2 * DAY),
      invalidReason: null,
    });
    expect(
      await conversions.reconcileGift(gift({ paidAt: at(3 * DAY), buyer: STAFF })),
    ).toMatchObject({
      outcome: 'refused',
    });

    // The solo affiliate bought through their own link: the claim already marked
    // the click, so it never counts at all.
    await clickAndClaim(soloLink.code, at(2 * DAY), SOLO);
    expect(await conversions.reconcileGift(gift({ paidAt: at(3 * DAY), buyer: SOLO }))).toEqual({
      outcome: 'ignored',
      why: 'no_click',
    });
    // Bound without the claim's check, the attribution refuses it all the same.
    const bypass = await clicks.click(
      { code: soloLink.code, surface: 'web' },
      { ip: '203.0.113.2' },
      at(2 * DAY),
    );
    await store.claimClick({
      id: bypass.clickId,
      userId: SOLO,
      at: at(2 * DAY),
      invalidReason: null,
    });
    expect(
      await conversions.reconcileGift(gift({ paidAt: at(3 * DAY), buyer: SOLO })),
    ).toMatchObject({
      outcome: 'refused',
    });

    // The desk's venue link on a purchase from the desk itself (a link made before the
    // own-target refusal is the only way in: written straight to the table).
    const ownVenue = (await dataSource.query(
      `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id)
       VALUES ($1, 'ZZZZZZZZZZ', 'venue', $2, $2) RETURNING id`,
      [desk, CONCIERGE],
    )) as { id: string }[];
    expect(ownVenue).toHaveLength(1);
    await clickAndClaim('ZZZZZZZZZZ', at(2 * DAY));
    expect(
      await conversions.reconcileGift(
        gift({ paidAt: at(3 * DAY), productId: CONCIERGE_PRODUCT, businessId: CONCIERGE }),
      ),
    ).toMatchObject({ outcome: 'refused' });

    expect(await conversionRows()).toEqual([
      { state: 'refused', refusal_reason: 'self_referral' },
      { state: 'refused', refusal_reason: 'self_referral' },
      { state: 'refused', refusal_reason: 'self_referral' },
    ]);
    expect(await entryRows()).toEqual([]);
  });

  it('fraud refusals: too fast, a partner suspended since, a velocity click never counts', async () => {
    const partnerId = await activePartner();
    await feeRow({ partnerId: null, feeType: 'pct', value: 500 });
    const link = await linkFor(partnerId);

    await clickAndClaim(link.code, at(2 * DAY));
    expect(await conversions.reconcileGift(gift({ paidAt: at(2 * DAY + 29_999) }))).toMatchObject({
      outcome: 'refused',
    });
    expect(await conversions.reconcileGift(gift({ paidAt: at(2 * DAY + 30_000) }))).toMatchObject({
      outcome: 'attributed',
    });

    await partners.transition(partnerId, { action: 'suspend', reason: 'Review.' }, ADMIN);
    expect(await conversions.reconcileGift(gift({ paidAt: at(4 * DAY) }))).toMatchObject({
      outcome: 'refused',
    });
    await partners.transition(partnerId, { action: 'reinstate', reason: null }, ADMIN);

    // A buyer whose only click was a velocity click: no conversion at all.
    overrides.set('affiliates.click_velocity_per_hour', 1);
    const other = 'a6c00000-0000-4000-8000-0000000000aa';
    await clickAndClaim(link.code, at(5 * DAY), BUYER, '192.0.2.1');
    await clickAndClaim(link.code, at(5 * DAY), other, '192.0.2.1');
    expect(await conversions.reconcileGift(gift({ paidAt: at(6 * DAY), buyer: other }))).toEqual({
      outcome: 'ignored',
      why: 'no_click',
    });

    expect((await conversionRows()).map((row) => row.refusal_reason)).toEqual([
      'too_fast',
      null,
      'partner_inactive',
    ]);
  });

  it('attributed once: five racing deliveries record one conversion and one accrual', async () => {
    const partnerId = await activePartner();
    await feeRow({ partnerId: null, feeType: 'pct', value: 1_000 });
    const link = await linkFor(partnerId);
    await clickAndClaim(link.code, at(2 * DAY));
    const id = gift({ paidAt: at(3 * DAY), amountMinor: 7_000 });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => conversions.reconcileGift(id)),
    );
    expect(results.filter((r) => r.outcome === 'attributed')).toHaveLength(1);
    expect(await conversionRows()).toHaveLength(1);
    expect(await entryRows()).toEqual([{ kind: 'accrual', amount_minor: '700' }]);

    // A redelivered event changes nothing either.
    const envelope = {
      id: crypto.randomUUID(),
      version: 1,
      name: 'gift.updated',
      occurredAt: at(3 * DAY).toISOString(),
      actor: { type: 'system' },
      subject: { type: 'gift', id },
      payload: {
        giftId: id,
        productId: CAKE,
        businessId: BAKERY,
        change: 'sent',
        fromWishlist: false,
      },
    } as DomainEventEnvelope;
    expect(await conversions.onGiftEvent(envelope)).toEqual({
      outcome: 'ignored',
      why: 'already_recorded',
    });
  });

  it('a refund reverses once; a refund the payment’s event never beat attributes nothing', async () => {
    const partnerId = await activePartner();
    await feeRow({ partnerId: null, feeType: 'pct', value: 1_000 });
    const link = await linkFor(partnerId);
    await clickAndClaim(link.code, at(2 * DAY));

    const id = gift({ paidAt: at(3 * DAY), amountMinor: 7_000 });
    await conversions.reconcileGift(id);
    refund(id);
    flagOn = false; // a switch turned off never strands a commission on a refund
    expect(await conversions.reconcileGift(id, at(4 * DAY))).toMatchObject({ outcome: 'reversed' });
    expect(await conversions.reconcileGift(id, at(5 * DAY))).toEqual({
      outcome: 'ignored',
      why: 'nothing_to_reverse',
    });
    expect(await entryRows()).toEqual([
      { kind: 'accrual', amount_minor: '700' },
      { kind: 'reversal', amount_minor: '700' },
    ]);
    const [view] = (await conversions.ofPartner(partnerId, { after: null, limit: 5 })).items;
    expect(view).toMatchObject({ state: 'reversed', commissionMinor: 0 });

    flagOn = true;
    const early = gift({ paidAt: at(3 * DAY), moneyReturned: true });
    expect(await conversions.reconcileGift(early)).toEqual({
      outcome: 'ignored',
      why: 'nothing_to_reverse',
    });
    expect(await conversionRows()).toHaveLength(1);
  });

  it('an unpriced partner is fixed unpriced; the flag, an unpaid gift and an erased buyer attribute nothing', async () => {
    const partnerId = await activePartner();
    const link = await linkFor(partnerId);
    await clickAndClaim(link.code, at(2 * DAY));

    const unpriced = gift({ paidAt: at(3 * DAY) });
    expect(await conversions.reconcileGift(unpriced)).toMatchObject({ outcome: 'attributed' });
    // A rate written afterwards does not reprice it.
    await feeRow({ partnerId: null, feeType: 'pct', value: 1_000 });
    const [view] = (await conversions.ofPartner(partnerId, { after: null, limit: 5 })).items;
    expect(view).toMatchObject({ priced: false, commissionMinor: 0 });
    expect(await entryRows()).toEqual([]);

    // A rate in another currency is a configuration error: fixed unpriced too.
    await dataSource.query(`DELETE FROM fee_schedule`);
    await feeRow({ partnerId, feeType: 'pct', value: 1_000, currency: 'USD' });
    const mismatch = gift({ paidAt: at(3 * DAY) });
    await conversions.reconcileGift(mismatch);
    expect((await store.conversionBySource('gift', mismatch))?.feeTerms).toBeNull();

    flagOn = false;
    expect(await conversions.reconcileGift(gift({ paidAt: at(3 * DAY) }))).toEqual({
      outcome: 'ignored',
      why: 'switched_off',
    });
    flagOn = true;
    expect(await conversions.reconcileGift(gift({ paidAt: null }))).toEqual({
      outcome: 'ignored',
      why: 'not_paid',
    });
    expect(await conversions.reconcileGift(gift({ paidAt: at(3 * DAY), buyer: null }))).toEqual({
      outcome: 'ignored',
      why: 'no_buyer',
    });
    expect(await conversions.reconcileGift('e6c00000-0000-4000-8000-000000000009')).toEqual({
      outcome: 'ignored',
      why: 'unknown_gift',
    });
  });
});

describe('what the database holds', () => {
  async function attributedConversion(): Promise<string> {
    const partnerId = await activePartner();
    await feeRow({ partnerId: null, feeType: 'pct', value: 1_000 });
    const link = await linkFor(partnerId);
    await clickAndClaim(link.code, at(2 * DAY));
    const id = gift({ paidAt: at(3 * DAY) });
    const result = await conversions.reconcileGift(id);
    if (result.outcome !== 'attributed') throw new Error('expected an attribution');
    return result.conversionId;
  }

  it('fixes a conversion’s terms and moves its state only attributed → reversed', async () => {
    const id = await attributedConversion();
    await expect(
      dataSource.query(`UPDATE affiliate_conversions SET fee_terms_json = NULL WHERE id = $1`, [
        id,
      ]),
    ).rejects.toThrow(/fixed when it is written/u);
    await expect(
      dataSource.query(`UPDATE affiliate_conversions SET amount_minor = 1 WHERE id = $1`, [id]),
    ).rejects.toThrow(/fixed when it is written/u);
    await expect(
      dataSource.query(
        `UPDATE affiliate_conversions SET state = 'refused', refusal_reason = 'too_fast' WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/cannot become/u);
    // Erasure's detach is allowed.
    await dataSource.query(`UPDATE affiliate_conversions SET buyer_user_id = NULL WHERE id = $1`, [
      id,
    ]);
  });

  it('keeps entries append-only, one accrual and one reversal per conversion', async () => {
    const id = await attributedConversion();
    await expect(
      dataSource.query(`UPDATE affiliate_commission_entries SET amount_minor = 1`),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`DELETE FROM affiliate_commission_entries`)).rejects.toThrow(
      /append-only/u,
    );
    // TASK-106i's payout lines reference the entries, so the TRUNCATE names
    // them too — or the foreign key refuses it before the trigger can.
    await expect(
      dataSource.query(`TRUNCATE affiliate_commission_entries, affiliate_payout_lines`),
    ).rejects.toThrow(/append-only/u);
    const [row] = (await dataSource.query(
      `SELECT partner_id, currency FROM affiliate_conversions WHERE id = $1`,
      [id],
    )) as { partner_id: string; currency: string }[];
    await expect(
      dataSource.query(
        `INSERT INTO affiliate_commission_entries (conversion_id, partner_id, kind, amount_minor, currency)
         VALUES ($1, $2, 'accrual', 5, $3)`,
        [id, row?.partner_id, row?.currency],
      ),
    ).rejects.toThrow(/affiliate_commission_entries_once/u);
  });

  it('holds the catalogues, the window and the code shape as CHECKs', async () => {
    const partnerId = await activePartner();
    const link = await linkFor(partnerId);
    await expect(
      dataSource.query(`UPDATE partners SET kind = 'reseller' WHERE id = $1`, [partnerId]),
    ).rejects.toThrow(/partners_kind_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id)
         VALUES ($1, 'lowercase1', 'product', $2, $3)`,
        [partnerId, CAKE, BAKERY],
      ),
    ).rejects.toThrow(/check/u);
    await expect(
      dataSource.query(
        `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id)
         VALUES ($1, 'YYYYYYYYYY', 'venue', $2, $3)`,
        [partnerId, CAKE, BAKERY],
      ),
    ).rejects.toThrow(/affiliate_links_venue_is_business/u);
    await expect(
      dataSource.query(
        `INSERT INTO affiliate_clicks (link_id, partner_id, surface, clicked_at, expires_at)
         VALUES ($1, $2, 'web', now(), now())`,
        [link.id, partnerId],
      ),
    ).rejects.toThrow(/affiliate_clicks_window/u);
    await expect(
      dataSource.query(
        `INSERT INTO partner_contracts (partner_id, starts_at, cookie_window_days, attribution_model)
         VALUES ($1, now(), 91, 'last_click')`,
        [partnerId],
      ),
    ).rejects.toThrow(/check/u);
  });
});

describe('data rights', () => {
  it('detaches the buyer, the claimer and a one-account partner, which ends', async () => {
    let contributor: DataRightsContributor | undefined;
    const registry = {
      register: (entry: DataRightsContributor) => {
        contributor = entry;
      },
    } as unknown as DataRightsRegistry;
    new AffiliatesDataRightsContributor(registry, store).onModuleInit();
    if (contributor === undefined) throw new Error('not registered');

    const solo = await activePartner({ businessId: null, userId: SOLO, name: 'Solo' });
    await feeRow({ partnerId: null, feeType: 'pct', value: 1_000 });
    const link = await linkFor(solo);
    await clickAndClaim(link.code, at(2 * DAY));
    await conversions.reconcileGift(gift({ paidAt: at(3 * DAY) }));

    const exported = await contributor.exportFor(BUYER);
    expect(exported).toMatchObject({
      affiliateClicksClaimed: [expect.objectContaining({ clickedAt: at(2 * DAY).toISOString() })],
      purchasesCreditedToAffiliates: [expect.any(Object)],
      partnerOf: [],
    });

    expect(await contributor.erase(BUYER)).toEqual({
      removed: {},
      retained: {
        'affiliate_clicks.user_id': 1,
        'affiliate_conversions.buyer_user_id': 1,
        'partners.user_id': 0,
      },
    });
    expect(await contributor.erase(SOLO)).toMatchObject({ retained: { 'partners.user_id': 1 } });
    expect(await partners.get(solo)).toMatchObject({ userId: null, state: 'terminated' });
    // The commission is the partner's: it stands, nameless.
    const [row] = (await conversions.list({ partnerId: solo, state: null, after: null, limit: 5 }))
      .items;
    expect(row).toMatchObject({ buyerUserId: null, state: 'attributed', commissionMinor: 1_000 });
  });
});
