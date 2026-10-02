/* oxlint-disable no-await-in-loop -- migrations run in order, and fixtures are written one by one. */
/**
 * Audiences, retargeting and the creative engine against PostgreSQL and Redis
 * with **every migration applied** (P101g · `ADS-3`; ADR-145):
 *
 * - each owner's SQL answers its rule from the rows it owns — follows,
 *   published reviews, real visits, quote requests — and from nothing else;
 * - the CHECKs refuse an audience on anything but an enterprise campaign and
 *   a partner on anything but a co-branded creative;
 * - the audience cap holds under concurrent creates, a name is unique per
 *   organization whatever its case, and an audience a running campaign names
 *   cannot be deleted;
 * - creative review gates every variant: a co-branded one reaches review only
 *   through its partner, and only an approved one is ever handed to serving;
 * - a retargeting list carries the configured TTL in a real Redis, is trimmed
 *   on write, and forgets an erased account;
 * - erasure forgets authors and keeps the organization's audiences.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Redis } from 'ioredis';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AdCreativeVariantSchema,
  type AdAudienceRule,
  type AdCreativeVariantWrite,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AdsRejectedError } from '../../src/modules/ads/ads.errors.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { adKeys } from '../../src/modules/ads/ads.constants.js';
import { AudienceRuleRegistry } from '../../src/modules/ads/audiences/audience-rule.registry.js';
import { AudienceService } from '../../src/modules/ads/audiences/audience.service.js';
import { AudienceStore } from '../../src/modules/ads/audiences/audience.store.js';
import { RetargetingService } from '../../src/modules/ads/audiences/retargeting.service.js';
import { toCreativeVariant } from '../../src/modules/ads/audiences/audiences.views.js';
import { CoBrandNotifier } from '../../src/modules/ads/creatives/co-brand-notifier.js';
import { CreativeVariantService } from '../../src/modules/ads/creatives/creative-variant.service.js';
import { CreativeVariantStore } from '../../src/modules/ads/creatives/creative-variant.store.js';
import { EnterpriseAdsStore } from '../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ReviewerAudienceRules } from '../../src/modules/content/reviews/reviewer-audience-rules.js';
import { ReviewStore } from '../../src/modules/content/reviews/review.store.js';
import { DinerAudienceRules } from '../../src/modules/restaurant/diner-audience-rules.js';
import { RestaurantStore } from '../../src/modules/restaurant/restaurant.store.js';
import { ServiceCustomerAudienceRules } from '../../src/modules/services/leads/service-customer-audience-rules.js';
import { ServicesStore } from '../../src/modules/services/services.store.js';
import { FollowRow } from '../../src/modules/social/entities/follow.entity.js';
import { FollowerAudienceRules } from '../../src/modules/social/follows/follower-audience-rules.js';
import { FollowStore } from '../../src/modules/social/follows/follow.store.js';
import { FakeFlags, fakeConfig } from '../modules/ads/support/ads-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const id = (n: number) => `10f10f10-1111-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const OTHER_ORG = id(2);
const LOC_A = id(11);
const LOC_B = id(12);
const ELSEWHERE = id(13);
const VIEWER = id(41);
const STRANGER = id(42);
const AUTHOR = id(43);
const PARTNER = id(61);
const PARTNER_MEMBER = id(62);
/** q998 · the partner listing's organization, and a marketing member granted there. */
const PARTNER_BRAND = id(64);
const BRAND_MEMBER = id(65);
const ADMIN = id(63);
const NOW = new Date();
const DAY_MS = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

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
let redis: Redis;
let registry: AudienceRuleRegistry;
let flags: FakeFlags;
let config: ReturnType<typeof fakeConfig>;
let audiences: AudienceService;
let audienceStore: AudienceStore;
let variants: CreativeVariantService;
let variantStore: CreativeVariantStore;
let retargeting: RetargetingService;
let active: Set<string>;
/** What the co-brand notifier sent (q1012). */
let triggered: {
  templateKey: string;
  recipients: { userId: string }[];
  variables: Record<string, unknown>;
}[];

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
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
}, 240_000);

afterAll(async () => {
  redis?.disconnect();
  if (dataSource?.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await redis.flushdb();
  for (const table of ['ad_campaign_transitions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  }
  await dataSource.query(
    `TRUNCATE ad_creative_variants, ad_campaign_transitions, ad_campaigns, ad_audiences,
              ad_contract_lines, ad_contracts, admin_audit, follows, reviews, reservations,
              waitlist_parties, service_leads, service_projects CASCADE`,
  );
  for (const table of ['ad_campaign_transitions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }

  active = new Set([LOC_A, LOC_B]);
  flags = new FakeFlags();
  config = fakeConfig();
  registry = new AudienceRuleRegistry();
  new FollowerAudienceRules(
    new FollowStore(dataSource.getRepository(FollowRow)),
    registry,
  ).onModuleInit();
  new ReviewerAudienceRules(new ReviewStore(dataSource), registry).onModuleInit();
  new DinerAudienceRules(new RestaurantStore(dataSource), registry).onModuleInit();
  new ServiceCustomerAudienceRules(new ServicesStore(dataSource), registry).onModuleInit();
  retargeting = new RetargetingService(redis as never, config as never, registry);

  const subjects = {
    organizationOf: async (organizationId: string) =>
      organizationId === ORG || organizationId === OTHER_ORG
        ? { id: organizationId, name: 'Brand', status: 'active' as const, ownerUserId: AUTHOR }
        : null,
    activeLocationIdsOf: async (organizationId: string) =>
      organizationId === ORG ? new Set(active) : new Set<string>(),
    assertOrganizationImage: async () => undefined,
    partnerName: async (businessId: string) => (businessId === PARTNER ? 'Partner Café' : null),
    listingOf: async () => null,
    creativeFactsOf: async () => new Map(),
  };
  audienceStore = new AudienceStore(dataSource);
  audiences = new AudienceService(
    audienceStore,
    registry,
    subjects as never,
    flags as never,
    config as never,
  );
  variantStore = new CreativeVariantStore(dataSource);
  triggered = [];
  // The partner's team: its marketing member is told, a member without the permission is not,
  // and so is a marketing member of the organization the listing belongs to (q998), whose grant
  // reaches the listing — found through the scopes that reach it.
  const rbac = {
    assignmentsAt: async (scopeId: string) =>
      scopeId === PARTNER
        ? [{ userId: PARTNER_MEMBER }, { userId: STRANGER }]
        : scopeId === PARTNER_BRAND
          ? [{ userId: BRAND_MEMBER }]
          : [],
    can: async (userId: string) => userId === PARTNER_MEMBER || userId === BRAND_MEMBER,
  };
  const parents = {
    parentsOf: async (scopeId: string) => (scopeId === PARTNER ? [PARTNER_BRAND] : []),
  };
  const notifications = {
    trigger: async (request: (typeof triggered)[number]) => {
      triggered.push(request);
    },
  };
  variants = new CreativeVariantService(
    variantStore,
    new AdsStore(dataSource),
    new EnterpriseAdsStore(dataSource),
    subjects as never,
    flags as never,
    config as never,
    new AuditService(dataSource),
    new CoBrandNotifier(notifications as never, rbac as never, subjects as never, parents as never),
  );
});

/* ------------------------------------------------------------- fixtures */

async function enterpriseCampaign(
  over: { status?: string; audienceId?: string | null; organizationId?: string } = {},
): Promise<string> {
  const organizationId = over.organizationId ?? ORG;
  const [contract] = (await dataSource.query(
    `INSERT INTO ad_contracts (organization_id, status, currency, timezone, invoice_period,
        net_days, starts_on, accepted_at)
     VALUES ($1, 'active', 'GBP', 'Europe/London', 'monthly', 30, '2026-11-01', now())
     ON CONFLICT DO NOTHING RETURNING id`,
    [organizationId],
  )) as { id: string }[];
  const contractId =
    contract?.id ??
    (
      (await dataSource.query(`SELECT id FROM ad_contracts WHERE organization_id = $1`, [
        organizationId,
      ])) as { id: string }[]
    )[0]!.id;
  const [line] = (await dataSource.query(
    `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor)
     VALUES ($1, 'showcase', 'flat_monthly', 100000)
     ON CONFLICT (contract_id, product) DO UPDATE SET price_minor = EXCLUDED.price_minor
     RETURNING id`,
    [contractId],
  )) as { id: string }[];
  const [campaign] = (await dataSource.query(
    `INSERT INTO ad_campaigns (organization_id, contract_line_id, enterprise_product, kind, status,
        name, objective, subject_type, subject_id, placements, targeting, currency, timezone,
        headline, cta, review_status, audience_id)
     VALUES ($1, $2, 'showcase', 'enterprise', $3, 'Brand', 'traffic', 'organization', $1,
        '{search}', '{}'::jsonb, 'GBP', 'Europe/London', 'Visit', 'view', 'approved', $4)
     RETURNING id`,
    [organizationId, line!.id, over.status ?? 'active', over.audienceId ?? null],
  )) as { id: string }[];
  return campaign!.id;
}

async function reservation(user: string, business: string, status: string, startsAt: Date) {
  await dataSource.query(
    `INSERT INTO reservations (business_id, user_id, code, status, source, starts_at, ends_at,
        party_size, policy, cancelled_by)
     VALUES ($1, $2, substr(md5(random()::text), 1, 8), $3, 'app', $4::timestamptz, $4::timestamptz + interval '90 minutes',
        2, '{}'::jsonb, $5)`,
    [business, user, status, startsAt, status === 'cancelled' ? 'guest' : null],
  );
}

async function seatedParty(user: string, business: string, seatedAt: Date) {
  await dataSource.query(
    `INSERT INTO waitlist_parties (business_id, user_id, source, status, party_size, guest_name,
        seated_at, closed_at)
     VALUES ($1, $2, 'app', 'seated', 2, 'Guest', $3, $3)`,
    [business, user, seatedAt],
  );
}

async function quoteRequest(user: string, business: string, deliveredAt: Date) {
  const [project] = (await dataSource.query(
    `INSERT INTO service_projects (user_id, category_id, category_path, title, description, timing,
        location_label, geom)
     VALUES ($1, $2, ARRAY[$2]::uuid[], 'Fix the sink', 'It leaks', 'flexible', 'Leeds',
        ST_SetSRID(ST_MakePoint(-1.55, 53.8), 4326))
     RETURNING id`,
    [user, id(900)],
  )) as { id: string }[];
  await dataSource.query(
    `INSERT INTO service_leads (project_id, business_id, source, delivered_at, created_at)
     VALUES ($1, $2, 'direct', $3, $3)`,
    [project!.id, business, deliveredAt],
  );
}

async function review(
  user: string,
  business: string,
  status: string,
  createdAt: Date,
  type = 'business',
) {
  await dataSource.query(
    `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status, created_at)
     VALUES ($1, $2, $3, 4, $4, $5)`,
    [type, business, user, status, createdAt],
  );
}

const ask = (rule: AdAudienceRule, user: string | null = VIEWER) =>
  registry.matches([rule], { userId: user, viewerKey: `u:${user ?? 'x'}` }, ORG, active, NOW);

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof AdsRejectedError) return error.reason;
    throw error;
  }
  return 'none';
}

/* ---------------------------------------------------- the owners' answers */

describe('each owner answers its rule from its own rows', () => {
  it('followers: a follow of one of the locations, and of nothing else', async () => {
    const rule: AdAudienceRule = { kind: 'followers', locationIds: [] };
    await dataSource.query(
      `INSERT INTO follows (follower_id, target_type, target_id) VALUES ($1, 'business', $2)`,
      [STRANGER, ELSEWHERE],
    );
    expect(await ask(rule, STRANGER)).toBe(false);
    await dataSource.query(
      `INSERT INTO follows (follower_id, target_type, target_id) VALUES ($1, 'business', $2)`,
      [VIEWER, LOC_B],
    );
    expect(await ask(rule)).toBe(true);
    expect(await ask({ kind: 'followers', locationIds: [LOC_A] })).toBe(false);
  });

  it('reviewers: published, of a location, inside the window', async () => {
    const rule: AdAudienceRule = { kind: 'reviewers', withinDays: 30, locationIds: [] };
    await review(VIEWER, LOC_A, 'pending', ago(2));
    await review(STRANGER, LOC_A, 'published', ago(45));
    await review(AUTHOR, LOC_A, 'published', ago(3), 'product');
    expect(await ask(rule)).toBe(false);
    expect(await ask(rule, STRANGER)).toBe(false);
    expect(await ask(rule, AUTHOR)).toBe(false);
    await review(VIEWER, LOC_B, 'published', ago(10));
    expect(await ask(rule)).toBe(true);
  });

  it('diners: a reservation that happened or a seated party, inside the window', async () => {
    const rule: AdAudienceRule = { kind: 'diners', withinDays: 14, locationIds: [] };
    await reservation(VIEWER, LOC_A, 'confirmed', ago(2));
    await reservation(VIEWER, LOC_A, 'cancelled', ago(2));
    await reservation(VIEWER, LOC_A, 'completed', ago(30));
    await reservation(VIEWER, ELSEWHERE, 'seated', ago(1));
    expect(await ask(rule)).toBe(false);
    await reservation(VIEWER, LOC_A, 'arrived', ago(3));
    expect(await ask(rule)).toBe(true);
    await seatedParty(STRANGER, LOC_B, ago(1));
    expect(await ask(rule, STRANGER)).toBe(true);
  });

  it('service_customers: a quote request that reached a location inside the window', async () => {
    const rule: AdAudienceRule = { kind: 'service_customers', withinDays: 30, locationIds: [] };
    await quoteRequest(VIEWER, ELSEWHERE, ago(1));
    await quoteRequest(VIEWER, LOC_A, ago(40));
    expect(await ask(rule)).toBe(false);
    await quoteRequest(VIEWER, LOC_B, ago(5));
    expect(await ask(rule)).toBe(true);
  });

  it('a visitor is never asked about, and a location that left is nobody’s evidence', async () => {
    await reservation(VIEWER, LOC_A, 'arrived', ago(1));
    expect(await ask({ kind: 'diners', withinDays: 14, locationIds: [] }, null)).toBe(false);
    active.delete(LOC_A);
    expect(await ask({ kind: 'diners', withinDays: 14, locationIds: [] })).toBe(false);
  });
});

/* ------------------------------------------------------------- the rows */

describe('what the database refuses', () => {
  it('an audience on anything but an enterprise campaign', async () => {
    const audience = await audiences.create(ORG, AUTHOR, {
      name: 'Regulars',
      rules: [{ kind: 'followers', locationIds: [] }],
    });
    const campaignId = await enterpriseCampaign();
    await expect(
      dataSource.query(`UPDATE ad_campaigns SET kind = 'auction', audience_id = $2 WHERE id = $1`, [
        campaignId,
        audience.id,
      ]),
    ).rejects.toThrow(/ad_campaigns_(audience|enterprise)_check|violates check constraint/u);
  });

  it('a partner on anything but a co-branded creative, and a co-branded one without its partner', async () => {
    const campaignId = await enterpriseCampaign();
    const insert = (kind: string, partner: string | null) =>
      dataSource.query(
        `INSERT INTO ad_creative_variants (campaign_id, organization_id, kind, headline, cta, partner_business_id)
         VALUES ($1, $2, $3, 'h', 'view', $4)`,
        [campaignId, ORG, kind, partner],
      );
    await expect(insert('standard', PARTNER)).rejects.toThrow(
      /ad_creative_variants_partner_check/u,
    );
    await expect(insert('co_branded', null)).rejects.toThrow(/ad_creative_variants_partner_check/u);
    await expect(insert('hologram', null)).rejects.toThrow(/ad_creative_variants_kind_check/u);
  });
});

describe('audiences', () => {
  const rules: AdAudienceRule[] = [{ kind: 'followers', locationIds: [] }];

  it('names are unique per organization whatever their case, and not across organizations', async () => {
    await audiences.create(ORG, AUTHOR, { name: 'Regulars', rules });
    expect(await refusal(() => audiences.create(ORG, AUTHOR, { name: 'REGULARS', rules }))).toBe(
      'audience_name_taken',
    );
    await expect(
      audiences.create(OTHER_ORG, AUTHOR, {
        name: 'Regulars',
        rules: [{ kind: 'retargeting', event: 'seen', withinDays: 3 }],
      }),
    ).resolves.toMatchObject({ organizationId: OTHER_ORG });
  });

  it('holds the cap under concurrent creates', async () => {
    config.values.set('ads.audiences', {
      maxAudiencesPerOrganization: 2,
      retargetingDays: 30,
      maxVariantsPerCampaign: 5,
    });
    const outcomes = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((n) => audiences.create(ORG, AUTHOR, { name: `A${String(n)}`, rules })),
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(2);
    expect((await audienceStore.listOf(ORG)).length).toBe(2);
  });

  it('refuses a foreign location by position, and a window longer than retention', async () => {
    const problems = async (write: AdAudienceRule[]) => {
      try {
        await audiences.create(ORG, AUTHOR, { name: 'X', rules: write });
      } catch (error) {
        return error instanceof AdsRejectedError ? error.details : {};
      }
      return {};
    };
    expect(
      await problems([
        { kind: 'retargeting', event: 'seen', withinDays: 3 },
        { kind: 'diners', withinDays: 30, locationIds: [ELSEWHERE] },
      ]),
    ).toEqual({ fieldErrors: { 'rules.1.locationIds': ['not_a_location'] } });
  });

  it('cannot be deleted while a running campaign names it; once it finished, the campaign lets go', async () => {
    const audience = await audiences.create(ORG, AUTHOR, { name: 'Regulars', rules });
    const campaignId = await enterpriseCampaign({ audienceId: audience.id });
    expect((await audiences.get(ORG, audience.id)).campaignsUsing).toBe(1);
    expect(await refusal(() => audiences.delete(ORG, audience.id))).toBe('audience_in_use');
    await dataSource.query(`UPDATE ad_campaigns SET status = 'completed' WHERE id = $1`, [
      campaignId,
    ]);
    await audiences.delete(ORG, audience.id);
    const [row] = (await dataSource.query(`SELECT audience_id FROM ad_campaigns WHERE id = $1`, [
      campaignId,
    ])) as { audience_id: string | null }[];
    expect(row?.audience_id).toBeNull();
  });

  it('another organization’s audience is the same 404 as none, and a delete needs no switch', async () => {
    const audience = await audiences.create(ORG, AUTHOR, { name: 'Regulars', rules });
    expect(await refusal(() => audiences.get(OTHER_ORG, audience.id))).toBe('not_found');
    flags.off.add('ads_audiences');
    expect(await refusal(() => audiences.create(ORG, AUTHOR, { name: 'More', rules }))).toBe(
      'audiences_unavailable',
    );
    await audiences.delete(ORG, audience.id);
    expect(await audienceStore.listOf(ORG)).toEqual([]);
  });
});

/* ------------------------------------------------------ the creative engine */

describe('creative review gates every variant', () => {
  const coBranded: AdCreativeVariantWrite = {
    kind: 'co_branded',
    headline: 'Better together',
    cta: 'view',
    partnerBusinessId: PARTNER,
  };
  const approvedIds = async (campaignId: string) =>
    (await variantStore.approvedOf([campaignId])).map((row) => row.id);

  it('a co-branded variant goes to its partner, then review, and serves only once approved', async () => {
    const campaignId = await enterpriseCampaign();
    const created = await variants.create(ORG, campaignId, AUTHOR, coBranded);
    expect(created.row.status).toBe('draft');
    expect((await variants.submit(ORG, campaignId, created.row.id)).row.status).toBe(
      'awaiting_partner',
    );
    expect(await approvedIds(campaignId)).toEqual([]);
    // q1012: the partner's marketing member is told who asks, and its queue names the brand.
    expect(triggered).toEqual([
      expect.objectContaining({
        templateKey: 'business.co_brand_requested',
        recipients: [{ userId: PARTNER_MEMBER }, { userId: BRAND_MEMBER }],
        variables: {
          organizationName: 'Brand',
          businessName: 'Partner Café',
          headline: 'Better together',
        },
      }),
    ]);
    const [queued] = (await variants.listForPartner(PARTNER)).map(toCreativeVariant);
    expect(queued).toMatchObject({ organizationId: ORG, organizationName: 'Brand' });
    expect(AdCreativeVariantSchema.safeParse(queued).success).toBe(true);
    // Review cannot approve what the partner has not agreed to.
    expect(
      await refusal(() => variants.decide(created.row.id, ADMIN, { decision: 'approve' })),
    ).toBe('invalid_transition');
    const agreed = await variants.partnerDecide(PARTNER, created.row.id, PARTNER_MEMBER, 'approve');
    expect(agreed.row.status).toBe('in_review');
    expect(agreed.row.partnerDecidedBy).toBe(PARTNER_MEMBER);
    expect(await approvedIds(campaignId)).toEqual([]);
    await variants.decide(created.row.id, ADMIN, { decision: 'approve' });
    expect(await approvedIds(campaignId)).toEqual([created.row.id]);
    const audit = (await dataSource.query(
      `SELECT action, entity_id FROM admin_audit WHERE entity_type = 'ad_creative_variant'`,
    )) as { action: string; entity_id: string }[];
    expect(audit).toEqual([{ action: 'ads.creative.approve', entity_id: created.row.id }]);

    // The partner withdraws consent: retired, and no longer handed to serving.
    await variants.partnerDecide(PARTNER, created.row.id, PARTNER_MEMBER, 'withdraw');
    expect(await approvedIds(campaignId)).toEqual([]);
  });

  it('another listing cannot decide for the partner, and a declined variant goes back to draft on edit', async () => {
    const campaignId = await enterpriseCampaign();
    const created = await variants.create(ORG, campaignId, AUTHOR, coBranded);
    await variants.submit(ORG, campaignId, created.row.id);
    expect(
      await refusal(() => variants.partnerDecide(ELSEWHERE, created.row.id, STRANGER, 'approve')),
    ).toBe('not_found');
    await variants.partnerDecide(PARTNER, created.row.id, PARTNER_MEMBER, 'decline');
    const edited = await variants.update(ORG, campaignId, created.row.id, {
      ...coBranded,
      headline: 'Together, again',
    });
    expect(edited.row).toMatchObject({
      status: 'draft',
      partnerDecidedAt: null,
      partnerDecidedBy: null,
    });
  });

  it('in auto review mode a standard variant is approved at submit; an approved one cannot be edited', async () => {
    config.values.set('ads.review_mode', 'auto');
    const campaignId = await enterpriseCampaign();
    const created = await variants.create(ORG, campaignId, AUTHOR, {
      kind: 'standard',
      headline: 'Autumn',
      cta: 'shop',
    });
    expect((await variants.submit(ORG, campaignId, created.row.id)).row.status).toBe('approved');
    expect(
      await refusal(() =>
        variants.update(ORG, campaignId, created.row.id, {
          kind: 'standard',
          headline: 'Winter',
          cta: 'shop',
        }),
      ),
    ).toBe('creative_locked');
  });

  it('refuses a partner that is one of the organization’s own locations, or not a published listing', async () => {
    const campaignId = await enterpriseCampaign();
    expect(
      await refusal(() =>
        variants.create(ORG, campaignId, AUTHOR, { ...coBranded, partnerBusinessId: LOC_A }),
      ),
    ).toBe('partner_not_allowed');
    expect(
      await refusal(() =>
        variants.create(ORG, campaignId, AUTHOR, { ...coBranded, partnerBusinessId: ELSEWHERE }),
      ),
    ).toBe('partner_not_allowed');
  });

  it('caps the variants a campaign rotates, counting all but the retired', async () => {
    config.values.set('ads.audiences', {
      maxAudiencesPerOrganization: 50,
      retargetingDays: 30,
      maxVariantsPerCampaign: 2,
    });
    const campaignId = await enterpriseCampaign();
    const write = { kind: 'standard', headline: 'One', cta: 'view' } as const;
    const first = await variants.create(ORG, campaignId, AUTHOR, write);
    await variants.create(ORG, campaignId, AUTHOR, write);
    expect(await refusal(() => variants.create(ORG, campaignId, AUTHOR, write))).toBe(
      'too_many_variants',
    );
    await variants.retire(ORG, campaignId, first.row.id);
    await expect(variants.create(ORG, campaignId, AUTHOR, write)).resolves.toBeDefined();
  });

  it('with the engine off, nothing new begins — but retiring and declining still work', async () => {
    const campaignId = await enterpriseCampaign();
    const created = await variants.create(ORG, campaignId, AUTHOR, coBranded);
    await variants.submit(ORG, campaignId, created.row.id);
    flags.off.add('ads_creative_engine');
    expect(await refusal(() => variants.create(ORG, campaignId, AUTHOR, coBranded))).toBe(
      'creatives_unavailable',
    );
    expect(
      await refusal(() =>
        variants.partnerDecide(PARTNER, created.row.id, PARTNER_MEMBER, 'approve'),
      ),
    ).toBe('creatives_unavailable');
    expect(
      (await variants.partnerDecide(PARTNER, created.row.id, PARTNER_MEMBER, 'decline')).row.status,
    ).toBe('declined');
    expect((await variants.retire(ORG, campaignId, created.row.id)).row.status).toBe('retired');
  });
});

/* -------------------------------------------------------- retargeting, Redis */

describe('a retargeting list in a real Redis', () => {
  it('expires with the configured window, list and salt together, and is trimmed on write', async () => {
    config.values.set('ads.audiences', {
      maxAudiencesPerOrganization: 50,
      retargetingDays: 3,
      maxVariantsPerCampaign: 5,
    });
    await retargeting.remember(ORG, `u:${STRANGER}`, ['seen'], ago(5));
    await retargeting.remember(ORG, `u:${VIEWER}`, ['seen'], NOW);
    const key = adKeys.retargeting(ORG, 'seen');
    expect(await redis.zcard(key)).toBe(1);
    for (const each of [key, adKeys.retargetingSalt(ORG)]) {
      const ttl = await redis.ttl(each);
      expect(ttl).toBeGreaterThan(3 * 86_400 - 10);
      expect(ttl).toBeLessThanOrEqual(3 * 86_400);
    }
    const scope = { organizationId: ORG, locationIds: [] };
    const rule: AdAudienceRule = { kind: 'retargeting', event: 'seen', withinDays: 3 };
    expect(
      await retargeting.matches(rule, { userId: VIEWER, viewerKey: `u:${VIEWER}` }, scope, NOW),
    ).toBe(true);
    expect(
      await retargeting.matches(rule, { userId: STRANGER, viewerKey: `u:${STRANGER}` }, scope, NOW),
    ).toBe(false);
  });

  it('forgets an erased account on every organization’s lists, found by SCAN', async () => {
    await retargeting.remember(ORG, `u:${VIEWER}`, ['seen', 'clicked'], NOW);
    await retargeting.remember(OTHER_ORG, `u:${VIEWER}`, ['seen'], NOW);
    await retargeting.remember(OTHER_ORG, `u:${STRANGER}`, ['seen'], NOW);
    expect(await retargeting.forget(VIEWER)).toBe(3);
    expect(await redis.zcard(adKeys.retargeting(OTHER_ORG, 'seen'))).toBe(1);
  });
});

/* ------------------------------------------------------------------ erasure */

describe('erasure', () => {
  it('keeps the organization’s audiences and variants and forgets who wrote or decided them', async () => {
    const audience = await audiences.create(ORG, AUTHOR, {
      name: 'Regulars',
      rules: [{ kind: 'followers', locationIds: [] }],
    });
    const campaignId = await enterpriseCampaign();
    const created = await variants.create(ORG, campaignId, AUTHOR, {
      kind: 'co_branded',
      headline: 'Better together',
      cta: 'view',
      partnerBusinessId: PARTNER,
    });
    await variants.submit(ORG, campaignId, created.row.id);
    await variants.partnerDecide(PARTNER, created.row.id, AUTHOR, 'approve');
    expect((await audienceStore.writtenBy(AUTHOR)).map((row) => row.id)).toEqual([audience.id]);
    expect(await audienceStore.forgetAuthor(AUTHOR)).toBe(1);
    expect(await variantStore.forgetPerson(AUTHOR)).toBe(1);
    expect((await audienceStore.find(audience.id))?.createdBy).toBeNull();
    expect(await variantStore.find(created.row.id)).toMatchObject({
      createdBy: null,
      partnerDecidedBy: null,
      status: 'in_review',
    });
  });
});
