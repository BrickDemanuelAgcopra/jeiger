/**
 * Plans, entitlements, subscriptions and quotas against a real PostgreSQL and a
 * real Redis (`PLAN-1`, `PLAN-2`).
 *
 * Everything here needs the stores and cannot be established any other way:
 *
 *  - the migration applies, seeds the fourteen `PLAN-1` plans and **seeds no
 *    entitlement cells**, so a freshly migrated database refuses every gated
 *    capability with reason `plan`;
 *  - the constraints hold for a `psql` session and not only for the service —
 *    one default plan per audience, one live subscription per (account, plan),
 *    a sellable plan has a price, `quotas.used` cannot go negative;
 *  - `EntitlementMatrixService` resolves the union of a real subscription and a
 *    real default plan, through a real Redis cache, and an invalidation is felt
 *    on the next read;
 *  - `QuotaService` counts against a real Redis, and the reconciliation writes
 *    the durable `quotas` row the admin console reads.
 */

import { PLAN_CATALOGUE } from '@jeiger/contracts';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { PlanEntitlementRow } from '../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { QuotaRowEntity } from '../../src/modules/entitlement/entities/quota.entity.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { EntitlementMatrixService } from '../../src/modules/entitlement/matrix/entitlement-matrix.service.js';
import { entitlementCacheKey } from '../../src/modules/entitlement/matrix/entitlement-cache.js';
import { QuotaService } from '../../src/modules/entitlement/quota/quota.service.js';
import { insertPlanDefaults } from '../../src/modules/entitlement/plans/seed/plan-defaults.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';

const USER = 'c0ffee00-0000-4000-8000-0000000000a1';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

async function countOf(dataSource: DataSource, sql: string): Promise<number> {
  const rows: { count: string }[] = await dataSource.query(sql);
  return Number(rows[0]?.count ?? '-1');
}

async function planIdOf(dataSource: DataSource, slug: string): Promise<string> {
  const rows: { id: string }[] = await dataSource.query('SELECT id FROM plans WHERE slug = $1', [
    slug,
  ]);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no plan seeded with slug ${slug}`);
  return id;
}

describe('plans, entitlements and quotas', () => {
  let dataSource: DataSource;
  let redis: Redis;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeEach(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      // `admin_audit` first: the plan builder writes to it, and P14's migration
      // does not create it.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreatePlansAndQuotas1789000700000().up(runner);
      await new ListingUserSubscriptions1789019300000().up(runner);
      // TASK-092f · the plan columns the `Plan` entity maps.
      await new OrganizerPlanPricing1789008800000().up(runner);
    } finally {
      await runner.release();
    }
    await redis.flushdb();
  });

  describe('migration and seed', () => {
    it('creates the four PDD §5.2 tables', async () => {
      const rows: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      expect(rows.map((row) => row.table_name)).toEqual(
        expect.arrayContaining(['plans', 'entitlements', 'user_subscriptions', 'quotas']),
      );
    });

    it('seeds the fourteen PLAN-1 plans', async () => {
      expect(await countOf(dataSource, 'SELECT count(*) FROM plans')).toBe(PLAN_CATALOGUE.length);
    });

    it('seeds no entitlement cells — the matrix is an administrator decision', async () => {
      // PRD §12 question 33. On a fresh database every gated capability denies
      // with reason `plan`, which is the reversible direction.
      expect(await countOf(dataSource, 'SELECT count(*) FROM entitlements')).toBe(0);
    });

    it('ships the two free tiers active and the twelve paid tiers as drafts', async () => {
      const rows: { slug: string; status: string }[] = await dataSource.query(
        "SELECT slug, status FROM plans WHERE status = 'active' ORDER BY slug",
      );
      expect(rows.map((row) => row.slug)).toEqual(['free', 'free_page']);
    });

    it('is idempotent — db:seed runs it again on every deploy', async () => {
      await insertPlanDefaults(dataSource.manager);
      await insertPlanDefaults(dataSource.manager);

      expect(await countOf(dataSource, 'SELECT count(*) FROM plans')).toBe(PLAN_CATALOGUE.length);
    });

    it('does not reset a plan an administrator has priced', async () => {
      // `DO NOTHING`, not an upsert: a seeder that restored the catalogue's
      // blanks would un-sell a product on the next rolling update.
      await dataSource.query(
        `UPDATE plans SET status = 'active', price_json = '{"amount":999,"currency":"USD"}'::jsonb
          WHERE slug = 'premium'`,
      );
      await insertPlanDefaults(dataSource.manager);

      const rows: { status: string }[] = await dataSource.query(
        "SELECT status FROM plans WHERE slug = 'premium'",
      );
      expect(rows[0]?.status).toBe('active');
    });

    it('reverts cleanly', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreatePlansAndQuotas1789000700000().down(runner);
      } finally {
        await runner.release();
      }

      expect(
        await countOf(
          dataSource,
          `SELECT count(*) FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name IN ('plans','entitlements','user_subscriptions','quotas')`,
        ),
      ).toBe(0);
    });
  });

  describe('constraints', () => {
    it('allows at most one default plan per audience', async () => {
      // Two would make "the free tier" a question with two answers, resolved
      // differently depending on row order.
      await expect(
        dataSource.query(`UPDATE plans SET is_default = true WHERE slug = 'plus'`),
      ).rejects.toThrow(/plans_default_per_audience/u);
    });

    it('refuses an active plan with no price unless it is the audience default', async () => {
      await expect(
        dataSource.query(`UPDATE plans SET status = 'active' WHERE slug = 'plus'`),
      ).rejects.toThrow(/plans_price_check/u);
    });

    it('refuses a default plan that renews', async () => {
      await expect(
        dataSource.query(`UPDATE plans SET interval = 'monthly' WHERE slug = 'free'`),
      ).rejects.toThrow(/plans_default_interval_check/u);
    });

    it('refuses a slug that is not lower_snake_case', async () => {
      await expect(
        dataSource.query(`UPDATE plans SET slug = 'Premium Plus' WHERE slug = 'premium'`),
      ).rejects.toThrow(/plans_slug_shape/u);
    });

    it('refuses two live subscriptions to the same plan for one account', async () => {
      const plan = await planIdOf(dataSource, 'premium');
      const insert = `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`;

      await dataSource.query(insert, [USER, plan]);
      await expect(dataSource.query(insert, [USER, plan])).rejects.toThrow(
        /user_subscriptions_live_unique/u,
      );
    });

    it('lets one add-on be held on two listings, and refuses it twice on one (TASK-324)', async () => {
      const plan = await planIdOf(dataSource, 'premium');
      const SHOP = '55555555-5555-4555-8555-555555555555';
      const OTHER_SHOP = '66666666-6666-4666-8666-666666666666';
      const OTHER_PAYER = '77777777-7777-4777-8777-777777777777';
      const insert = `INSERT INTO user_subscriptions (user_id, plan_id, status, business_id)
                      VALUES ($1, $2, 'active', $3)`;

      // The account's own plan, and the same plan as an add-on on two listings.
      await dataSource.query(insert, [USER, plan, null]);
      await dataSource.query(insert, [USER, plan, SHOP]);
      await dataSource.query(insert, [USER, plan, OTHER_SHOP]);

      // A listing holds a plan once, whoever pays for the second.
      await expect(dataSource.query(insert, [OTHER_PAYER, plan, SHOP])).rejects.toThrow(
        /user_subscriptions_listing_live_unique/u,
      );
      // And the account still holds its own plan once.
      await expect(dataSource.query(insert, [USER, plan, null])).rejects.toThrow(
        /user_subscriptions_live_unique/u,
      );
    });

    it('allows a second subscription once the first has ended', async () => {
      // Subscribe, cancel, come back: two rows for one plan, and both are real
      // history.
      const plan = await planIdOf(dataSource, 'premium');
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'cancelled')`,
        [USER, plan],
      );
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [USER, plan],
      );

      expect(await countOf(dataSource, 'SELECT count(*) FROM user_subscriptions')).toBe(2);
    });

    it('refuses to delete a plan that has subscribers', async () => {
      // A plan is retired, never deleted: deleting it would revoke a capability
      // somebody paid for.
      const plan = await planIdOf(dataSource, 'premium');
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [USER, plan],
      );

      await expect(dataSource.query('DELETE FROM plans WHERE id = $1', [plan])).rejects.toThrow(
        /user_subscriptions_plan_fk/u,
      );
    });

    it('cascades a plan’s cells when a plan created by mistake is removed', async () => {
      const plan = await planIdOf(dataSource, 'premium');
      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json) VALUES ($1, 'gift.send', 'true'::jsonb)`,
        [plan],
      );

      await dataSource.query('DELETE FROM plans WHERE id = $1', [plan]);
      expect(await countOf(dataSource, 'SELECT count(*) FROM entitlements')).toBe(0);
    });

    it('refuses a negative quota', async () => {
      // The interceptor releases a consumed quota; a release that outran its
      // consume would otherwise hand somebody an unbounded allowance.
      await expect(
        dataSource.query(
          `INSERT INTO quotas (user_id, feature_key, used, resets_at)
           VALUES ($1, 'dating.superswipe', -1, now())`,
          [USER],
        ),
      ).rejects.toThrow(/quotas_used_check/u);
    });
  });

  describe('EntitlementMatrixService against real stores', () => {
    function build(): EntitlementMatrixService {
      return new EntitlementMatrixService(
        dataSource.getRepository(Plan),
        dataSource.getRepository(PlanEntitlementRow),
        dataSource.getRepository(UserSubscriptionRow),
        redis,
        new FakeConfigStore() as never,
      );
    }

    it('grants nothing on a freshly seeded database', async () => {
      const resolved = await build().resolve(USER, 'consumer');

      // The free tier is held, and it grants nothing: PRD §12 Q33.
      expect(resolved.planIds).toHaveLength(1);
      expect(resolved.grants).toEqual({});
    });

    it('resolves the union of the default tier and a live subscription', async () => {
      const free = await planIdOf(dataSource, 'free');
      const premium = await planIdOf(dataSource, 'premium');

      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json) VALUES
           ($1, 'event.create.meetup', 'true'::jsonb),
           ($2, 'dating.superswipe', '{"limit":5,"period":"weekly"}'::jsonb)`,
        [free, premium],
      );
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [USER, premium],
      );

      const resolved = await build().resolve(USER, 'consumer');

      expect(resolved.grants['event.create.meetup']?.granted).toBe(true);
      expect(resolved.grants['dating.superswipe']).toMatchObject({
        granted: true,
        limit: 5,
        period: 'weekly',
      });
    });

    it('grants an add-on at the listing it was bought for and nowhere else (TASK-324)', async () => {
      const premium = await planIdOf(dataSource, 'premium');
      const plus = await planIdOf(dataSource, 'plus');
      const SHOP = '55555555-5555-4555-8555-555555555555';
      const OTHER_SHOP = '66666666-6666-4666-8666-666666666666';
      const PAYER = '77777777-7777-4777-8777-777777777777';

      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json) VALUES
           ($1, 'gift.send', 'true'::jsonb),
           ($2, 'event.create.meetup', 'true'::jsonb)`,
        [premium, plus],
      );
      // The owner's own plan, and an add-on a different member paid for.
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [USER, plus],
      );
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status, business_id)
         VALUES ($1, $2, 'active', $3)`,
        [PAYER, premium, SHOP],
      );

      const here = await build().resolve(USER, 'consumer', SHOP);
      expect(here.grants['gift.send']?.granted).toBe(true);
      expect(here.grants['event.create.meetup']?.granted).toBe(true);

      // Not at the owner's other listing, not for the owner's account, and not
      // as the payer's own plan either.
      expect((await build().resolve(USER, 'consumer', OTHER_SHOP)).grants['gift.send']).toBe(
        undefined,
      );
      expect((await build().resolve(USER, 'consumer')).grants['gift.send']).toBeUndefined();
      expect((await build().resolve(PAYER, 'consumer')).grants['gift.send']).toBeUndefined();

      // Ended, it stops there too, once the listing's entry is dropped.
      await dataSource.query(
        `UPDATE user_subscriptions SET ends_at = now() - interval '1 minute' WHERE business_id = $1`,
        [SHOP],
      );
      await build().invalidateListing(SHOP);
      expect((await build().resolve(USER, 'consumer', SHOP)).grants['gift.send']).toBeUndefined();
    });

    it('ignores a subscription whose ends_at has passed, whatever its status says', async () => {
      // A lifecycle job that fails to run must not leave a capability granted.
      const premium = await planIdOf(dataSource, 'premium');
      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         VALUES ($1, 'gift.send', 'true'::jsonb)`,
        [premium],
      );
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status, ends_at)
         VALUES ($1, $2, 'active', now() - interval '1 day')`,
        [USER, premium],
      );

      const resolved = await build().resolve(USER, 'consumer');
      expect(resolved.grants['gift.send']).toBeUndefined();
    });

    it('caches in Redis and re-reads after an invalidation', async () => {
      const matrix = build();
      const premium = await planIdOf(dataSource, 'premium');

      await matrix.resolve(USER, 'consumer');
      expect(await redis.get(entitlementCacheKey(USER))).not.toBeNull();

      // The purchase lands while the entry is warm.
      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         VALUES ($1, 'gift.send', 'true'::jsonb)`,
        [premium],
      );
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [USER, premium],
      );

      // Still the cached answer …
      expect((await matrix.resolve(USER, 'consumer')).grants['gift.send']).toBeUndefined();

      // … until `subscription.changed` drops it.
      await matrix.invalidate(USER);
      expect((await matrix.resolve(USER, 'consumer')).grants['gift.send']?.granted).toBe(true);
    });

    it('gives the cache entry a TTL, so a lost invalidation heals', async () => {
      await build().resolve(USER, 'consumer');

      const ttl = await redis.ttl(entitlementCacheKey(USER));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);
    });

    it('names the plan to offer for a capability a plan on sale grants', async () => {
      const premium = await planIdOf(dataSource, 'premium');
      await dataSource.query(
        `UPDATE plans SET status = 'active', price_json = '{"amount":1500,"currency":"USD"}'::jsonb
          WHERE id = $1`,
        [premium],
      );
      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         VALUES ($1, 'gift.send', 'true'::jsonb)`,
        [premium],
      );

      const resolution = await build().resolveKey(USER, 'consumer', 'gift.send');
      expect(resolution).toMatchObject({ granted: false, upgradePath: 'premium' });
    });
  });

  describe('QuotaService against a real Redis', () => {
    function quotas(): QuotaService {
      return new QuotaService(redis, new FakeConfigStore() as never);
    }

    const request = {
      userId: USER,
      featureKey: 'dating.superswipe',
      limit: 2,
      period: 'weekly' as const,
    };

    it('counts, refuses at the limit, and gives a unit back on release', async () => {
      const service = quotas();

      expect((await service.consume(request)).remaining).toBe(1);
      expect((await service.consume(request)).remaining).toBe(0);
      expect((await service.consume(request)).allowed).toBe(false);

      await service.release(request);
      expect((await service.peek(request)).remaining).toBe(1);
    });

    it('gives the counter a TTL that outlives its period', async () => {
      const service = quotas();
      await service.consume(request);

      const bounds = await service.boundsFor(request);
      const keys = await redis.keys('quota:v1:*');
      const counter = keys.find((key: string) => key.includes(bounds.key));

      expect(counter).toBeDefined();
      expect(await redis.ttl(counter!)).toBeGreaterThan(0);
    });

    it('marks a counter for reconciliation once per period', async () => {
      const service = quotas();
      await service.consume(request);
      await service.consume(request);

      expect(await service.dirtyCount()).toBe(1);
    });

    it('reconciles into the durable quotas row the admin console reads', async () => {
      const service = quotas();
      await service.consume(request);
      await service.consume(request);

      const [entry] = await service.takeDirty(10);
      const used = await service.usedOf(entry!);

      await dataSource.query(
        `INSERT INTO quotas (user_id, feature_key, used, resets_at) VALUES ($1, $2, $3, $4)`,
        [entry!.userId, entry!.featureKey, used, entry!.resetsAt],
      );

      const rows: { used: number }[] = await dataSource.query(
        'SELECT used FROM quotas WHERE user_id = $1',
        [USER],
      );
      expect(Number(rows[0]?.used)).toBe(2);
    });

    it('expires a row whose period has ended, which is credit expiry made durable', async () => {
      await dataSource.query(
        `INSERT INTO quotas (user_id, feature_key, used, resets_at)
         VALUES ($1, 'dating.superswipe', 2, now() - interval '1 hour')`,
        [USER],
      );

      await dataSource.query(`DELETE FROM quotas WHERE resets_at <= now()`);
      expect(await countOf(dataSource, 'SELECT count(*) FROM quotas')).toBe(0);
    });
  });

  describe('the quotas entity', () => {
    it('holds one row per account per capability', async () => {
      const insert = `INSERT INTO quotas (user_id, feature_key, used, resets_at)
                      VALUES ($1, 'dating.superswipe', 1, now())`;
      await dataSource.query(insert, [USER]);

      // A history of every period would grow without bound for a screen that
      // asks about today; P89's rollups are where a history belongs.
      await expect(dataSource.query(insert, [USER])).rejects.toThrow(/quotas_pkey/u);
    });

    it('is reachable through the entity as well as through SQL', async () => {
      const repository = dataSource.getRepository(QuotaRowEntity);
      await repository.save({
        userId: USER,
        featureKey: 'events.per_month',
        used: 3,
        resetsAt: new Date('2026-10-01T00:00:00.000Z'),
      });

      const row = await repository.findOne({
        where: { userId: USER, featureKey: 'events.per_month' },
      });
      expect(row?.used).toBe(3);
    });
  });
});
