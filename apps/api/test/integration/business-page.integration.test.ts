/**
 * **TASK-082a acceptance 2: the post scheduling job** — and the constraints
 * that make it safe (`PAGE-1`; P82).
 *
 * Everything here is something a fake cannot prove:
 *
 * 1. **The migration's own CHECKs** — the tombstone, the published instant and
 *    the window — because a constraint either refuses or it does not, and only
 *    PostgreSQL can say. Each test **constructs the state the constraint
 *    refuses** rather than relying on which seeded row happens to be in it
 *    (the P57 rule).
 * 2. **`settle` under the real row lock**: a scheduled post published exactly
 *    once at its instant, a redelivered job that is a no-op, a *moved* instant
 *    that makes the old job stale, and an expiry that takes it off the page.
 * 3. **`claimForPublish` as one conditional update**, which is what makes the
 *    announcement happen once however many callers arrive — asserted by racing
 *    two of them and counting.
 * 4. **The sweep finds what a lost job left behind**, which is the whole reason
 *    it exists: nobody is watching a screen for a post that never went live.
 *
 * The clock is a parameter, never `Date.now()` — `settle` and `sweep` both take
 * `now`, so a window that is days wide is one line of arithmetic here instead
 * of a fake timer around a transaction.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { CreateBusinessPostsAndPortfolio1789006310000 } from '../../src/migrations/1789006310000-CreateBusinessPostsAndPortfolio.js';
import { BusinessPostTombstoneCheck1789006350000 } from '../../src/migrations/1789006350000-BusinessPostTombstoneCheck.js';
import { BusinessPostStore } from '../../src/modules/business/posts/business-post.store.js';
import { BusinessPostService } from '../../src/modules/business/posts/business-post.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const OWNER = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const COUNTRY = 'cccccccc-0000-4000-8000-0000000000c1';
const BUSINESS = 'bbbbbbbb-0000-4000-8000-0000000000b1';

const HOUR = 3_600_000;

/**
 * Noon, **two days from the run**.
 *
 * It was a literal `2026-09-22T12:00:00.000Z` until P86a, which is the day P82b
 * wrote this file plus two — and every case below either passes it to `settle`
 * as an explicit clock, or relies on `NOON + HOUR` still being in the future
 * when `create` reads the real one. The literal stopped being in the future on
 * 2026-09-22T13:00Z and case 1b began failing the next day, in a file nothing in
 * this repository had touched: "a title-only post is accepted" became "a post an
 * hour after a past noon is still `scheduled`", which it is not.
 *
 * Relative, the assumption the comment in case 8 already states out loud — "and
 * `NOON` is two days from now" — is true on every run rather than for two days
 * after somebody wrote it (PRD §12 q644).
 */
const NOON = new Date(
  new Date(Date.now() + 2 * 24 * HOUR).toISOString().slice(0, 10) + 'T12:00:00.000Z',
);

/** `business.post_*` as the catalogue ships them. */
const CONFIG = {
  get: async (key: string) => {
    const values: Record<string, unknown> = {
      'business.post_max_schedule_days': 90,
      'business.post_max_live_days': 365,
      'business.posts_max_live': 50,
      'business.post_review_mode': 'auto',
    };
    return values[key];
  },
};

/** No queue and no bus: this suite is about the row and the lock. */
const EVENTS = { publish: async () => ({ streamId: 'x' }) };

describe('business posts against a real PostgreSQL', () => {
  let dataSource: DataSource;
  let store: BusinessPostStore;
  let service: BusinessPostService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      await new AddEmailChangeTokens1789002100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      await new CreateBusinessPostsAndPortfolio1789006310000().up(runner);
      // P82b: `business_posts_tombstone_check` shipped as an equivalence and
      // refused a title-only post. A suite that hand-lists migrations drifts
      // the moment one is added — the P69 rule, and the reason this line is
      // here rather than only in the glob the app runs.
      await new BusinessPostTombstoneCheck1789006350000().up(runner);
    } finally {
      await runner.release();
    }

    store = new BusinessPostStore(dataSource.getRepository('BusinessPostRow') as never, dataSource);
    service = new BusinessPostService(
      store,
      {
        getByIdOrSlug: async () => ({ locationId: COUNTRY }),
        configContext: async () => ({}),
      } as never,
      CONFIG as never,
      dataSource,
      EVENTS as never,
      // P82b: `business_posts` is asked by the routes, not by the service's
      // own writes, so this suite — which drives `settle` and the store
      // directly — answers "on" and tests the lock rather than the flag.
      { isOn: async () => true } as never,
      // No `QueueService` in this process: the delayed jobs are what `settle`
      // stands in for, and enqueuing into a Redis this suite does not have
      // would be testing BullMQ rather than the lock.
      null,
    );
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE business_posts, businesses CASCADE');
    await dataSource.query('DELETE FROM locations');
    await dataSource.query('DELETE FROM users');

    await dataSource.query(
      `INSERT INTO users (id, status, country, email_index, email_encrypted)
       VALUES ($1, 'active', 'GB', $2, '\\x00'::bytea)`,
      [OWNER, OWNER.replaceAll('-', '').padEnd(64, '0')],
    );
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, owner_user_id, location_id)
       VALUES ($1, 'joes-bakery', 'Joe''s Bakery', 'published', $2, $3)`,
      [BUSINESS, OWNER, COUNTRY],
    );
  });

  /** A post scheduled for `at`, straight into the table. */
  async function scheduled(at: Date, expiresAt: Date | null = null): Promise<string> {
    const row = await store.insert({
      businessId: BUSINESS,
      kind: 'update',
      status: 'scheduled',
      reviewStatus: 'approved',
      title: 'Closed on Monday',
      body: 'We are away for the bank holiday.',
      publishAt: at,
      expiresAt,
      createdBy: OWNER,
    });
    return row.id;
  }

  /* ------------------------------------------------------- the constraints */

  describe('the migration’s own CHECKs', () => {
    it('1. refuses a tombstone that kept its body', async () => {
      const id = await scheduled(new Date(NOON.getTime() + HOUR));
      await expect(
        dataSource.query(
          `UPDATE business_posts SET status = 'removed', removed_at = now() WHERE id = $1`,
          [id],
        ),
      ).rejects.toThrow(/business_posts_tombstone_check/u);
    });

    it('1b. accepts a title-only post, which is not a tombstone', async () => {
      /*
       * The P82b regression, and the reason the CHECK is an implication rather
       * than an equivalence. "Closed Monday" with no paragraph and no photo is
       * the shortest useful thing §25 row 2 sells, `body` is optional on
       * `PostWriteDto`, and the shipped constraint read it as a removal and
       * refused the insert.
       *
       * Every earlier fixture in this file wrote a body, which is exactly why
       * nothing caught it until the flow was run in a browser.
       */
      const post = await service.create(
        BUSINESS,
        {
          kind: 'update',
          title: 'Closed Monday',
          body: null,
          mediaIds: [],
          cta: null,
          productId: null,
          publishAt: new Date(NOON.getTime() + HOUR),
          expiresAt: null,
          promoteFollowers: false,
        },
        OWNER,
      );

      expect(post.status).toBe('scheduled');
      expect(post.body).toBeNull();
      expect(post.mediaIds).toEqual([]);
    });

    it('2. refuses "live" without the instant it went live', async () => {
      const id = await scheduled(new Date(NOON.getTime() + HOUR));
      await expect(
        dataSource.query(`UPDATE business_posts SET status = 'published' WHERE id = $1`, [id]),
      ).rejects.toThrow(/business_posts_published_at_check/u);
    });

    it('3. refuses a window that closes before it opens', async () => {
      const at = new Date(NOON.getTime() + HOUR);
      await expect(scheduled(at, new Date(at.getTime() - HOUR))).rejects.toThrow(
        /business_posts_window_check/u,
      );
    });

    it('refuses a CTA carrying a URL — a click goes to JEIGER (q503)', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_posts (business_id, kind, title, body, cta_json)
           VALUES ($1, 'update', 'Hi', 'There', '{"action":"website","label":"Go","url":"https://elsewhere.test"}'::jsonb)`,
          [BUSINESS],
        ),
      ).rejects.toThrow(/business_posts_cta_shape_check/u);
    });
  });

  /* ------------------------------------------------------------ scheduling */

  describe('settle — the acceptance', () => {
    it('publishes a scheduled post at its instant, exactly once', async () => {
      const at = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(at);

      const outcome = await service.settle(id, { publishAt: at }, new Date(at.getTime() + 1_000));
      expect(outcome).toBe('published');

      const row = await store.find(id);
      expect(row?.status).toBe('published');
      expect(row?.publishedAt).not.toBeNull();
    });

    it('is a no-op when the same job is delivered again', async () => {
      const at = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(at);
      const now = new Date(at.getTime() + 1_000);

      expect(await service.settle(id, { publishAt: at }, now)).toBe('published');
      const first = (await store.find(id))?.publishedAt;

      // The redelivery: `published → publish` is undefined in the transition
      // table, and `claimForPublish` matches no row.
      expect(await service.settle(id, { publishAt: at }, new Date(now.getTime() + 60_000))).toBe(
        'nothing',
      );
      expect((await store.find(id))?.publishedAt).toEqual(first);
    });

    it('publishes once when two callers arrive together', async () => {
      const at = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(at);
      const now = new Date(at.getTime() + 1_000);

      // `Promise.all` makes them concurrent, not simultaneous (P57) — so the
      // claim is what this asserts, not the scheduler: **exactly one**
      // `published`, whatever order they land in.
      const outcomes = await Promise.all([
        service.settle(id, { publishAt: at }, now),
        service.settle(id, { publishAt: at }, now),
      ]);
      expect(outcomes.filter((outcome) => outcome === 'published')).toHaveLength(1);
    });

    it('does nothing when the author moved the instant after the job was enqueued', async () => {
      const original = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(original);

      // The author reschedules. A *new* job is enqueued under a key carrying
      // the new instant; this is the old one arriving anyway.
      const moved = new Date(NOON.getTime() + 5 * HOUR);
      await store.update(id, { publishAt: moved });

      const outcome = await service.settle(
        id,
        { publishAt: original },
        new Date(original.getTime() + 1_000),
      );
      expect(outcome).toBe('nothing');
      expect((await store.find(id))?.status).toBe('scheduled');
    });

    it('leaves a post whose review has not been decided, and says so', async () => {
      const at = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(at);
      await store.update(id, { reviewStatus: 'pending' });

      const outcome = await service.settle(id, { publishAt: at }, new Date(at.getTime() + 1_000));
      expect(outcome).toBe('nothing');
      // Still scheduled, so approving it later publishes it on the next sweep
      // rather than losing an instant that never comes round again.
      expect((await store.find(id))?.status).toBe('scheduled');
    });

    it('expires a published post and takes it off the page', async () => {
      const at = new Date(NOON.getTime() - HOUR);
      const expiresAt = new Date(NOON.getTime() + HOUR);
      const id = await scheduled(at, expiresAt);
      await service.settle(id, { publishAt: at }, NOON);

      const after = new Date(expiresAt.getTime() + 1_000);
      expect(await service.settle(id, { expiresAt }, after)).toBe('expired');

      const live = await service.listPublic(BUSINESS, { limit: 10, offset: 0 });
      expect(live.items).toHaveLength(0);
    });

    it('publishes and expires in one pass when both instants have passed', async () => {
      // The case that must not depend on which BullMQ job ran first (P47): a
      // lost publish job means the sweep does both at once.
      const at = new Date(NOON.getTime() - 2 * HOUR);
      const expiresAt = new Date(NOON.getTime() - HOUR);
      const id = await scheduled(at, expiresAt);

      expect(await service.settle(id, { publishAt: at, expiresAt }, NOON)).toBe(
        'published_and_expired',
      );
      expect((await store.find(id))?.status).toBe('expired');
    });
  });

  describe('moving a scheduled post’s instant into the past', () => {
    it('publishes it there and then, as `PostWriteDto` says it does', async () => {
      /*
       * P82b. `publishAt` is documented on the body of **both** write routes as
       * "An instant already past publishes now", and only `create` honoured it:
       * an edit left the row `scheduled` with an instant gone by,
       * `publishDueAt` answered `null` so nothing was enqueued, and the post
       * waited for the next sweep — up to ten minutes of a business pressing
       * Save and watching its own page not change.
       *
       * **Real instants, not `NOON`.** Every other case here drives `settle`
       * with an explicit clock, but this one is about what `update` does with
       * the clock it reads itself — so "already past" has to be past in real
       * time, and `NOON` is two days from now.
       */
      const id = await scheduled(new Date(Date.now() + HOUR));

      const updated = await service.update(
        id,
        {
          kind: 'update',
          title: 'Winter hours',
          body: 'From Monday.',
          mediaIds: [],
          cta: null,
          productId: null,
          publishAt: new Date(Date.now() - HOUR),
          expiresAt: null,
          promoteFollowers: false,
        },
        OWNER,
      );

      expect(updated.status).toBe('published');
      expect(updated.publishedAt).not.toBeNull();
    });
  });

  describe('re-running a post that already went live', () => {
    it('publishes an expired post again, and forgets the old instant', async () => {
      // `expired -> publish` is in the transition table because a seasonal post
      // is re-run next year rather than copied — copying would lose its stats
      // and its case history. The old `published_at` is a lie once it does.
      const at = new Date(NOON.getTime() - 2 * HOUR);
      const id = await scheduled(at, new Date(NOON.getTime() - HOUR));
      await service.settle(id, { publishAt: at, expiresAt: new Date(NOON.getTime() - HOUR) }, NOON);
      expect((await store.find(id))?.status).toBe('expired');
      const first = (await store.find(id))?.publishedAt;

      const again = await service.publishNow(id);
      expect(again.status).toBe('published');
      expect(again.publishedAt).not.toEqual(first);
    });

    it('re-schedules an expired post through an edit', async () => {
      const at = new Date(NOON.getTime() - 2 * HOUR);
      const id = await scheduled(at, new Date(NOON.getTime() - HOUR));
      await service.settle(id, { publishAt: at, expiresAt: new Date(NOON.getTime() - HOUR) }, NOON);

      const next = new Date(Date.now() + 30 * 86_400_000);
      const updated = await service.update(
        id,
        {
          kind: 'seasonal',
          title: 'Closed on Monday',
          body: 'We are away for the bank holiday.',
          mediaIds: [],
          cta: null,
          productId: null,
          publishAt: next,
          expiresAt: null,
          promoteFollowers: false,
        },
        OWNER,
      );

      expect(updated.status).toBe('scheduled');
      expect(updated.publishedAt).toBeNull();
      expect(updated.publishAt).toEqual(next);
    });

    it('leaves a published post published when its copy is edited', async () => {
      // Editing live copy is exactly what an author needs to fix a typo, and it
      // must not re-announce or move the instant it went live.
      const at = new Date(NOON.getTime() - HOUR);
      const id = await scheduled(at);
      await service.settle(id, { publishAt: at }, NOON);
      const went = (await store.find(id))?.publishedAt;

      const updated = await service.update(
        id,
        {
          kind: 'update',
          title: 'Closed on Tuesday',
          body: 'Corrected.',
          mediaIds: [],
          cta: null,
          productId: null,
          publishAt: at,
          expiresAt: null,
          promoteFollowers: false,
        },
        OWNER,
      );

      expect(updated.status).toBe('published');
      expect(updated.publishedAt).toEqual(went);
      expect(updated.title).toBe('Closed on Tuesday');
    });
  });

  /* ----------------------------------------------------------------- sweep */

  describe('the sweep — what a lost job left behind', () => {
    it('publishes what was due and expires what was over', async () => {
      const overdue = await scheduled(new Date(NOON.getTime() - HOUR));
      const ahead = await scheduled(new Date(NOON.getTime() + HOUR));

      const done = new Date(NOON.getTime() - 2 * HOUR);
      const stale = await scheduled(done, new Date(NOON.getTime() - HOUR));
      await service.settle(stale, { publishAt: done }, new Date(done.getTime() + 1_000));

      const { published, expired } = await service.sweep(NOON, 100);
      expect(published).toBe(1);
      expect(expired).toBe(1);

      expect((await store.find(overdue))?.status).toBe('published');
      expect((await store.find(stale))?.status).toBe('expired');
      // Not yet due, and the sweep is bookkeeping rather than a second clock.
      expect((await store.find(ahead))?.status).toBe('scheduled');
    });

    it('leaves a post whose review is pending for an administrator', async () => {
      const id = await scheduled(new Date(NOON.getTime() - HOUR));
      await store.update(id, { reviewStatus: 'pending' });

      expect((await service.sweep(NOON, 100)).published).toBe(0);
      expect((await store.find(id))?.status).toBe('scheduled');
    });
  });

  /* ------------------------------------------------------------ tombstones */

  describe('removal', () => {
    it('keeps the row and clears the body', async () => {
      const at = new Date(NOON.getTime() - HOUR);
      const id = await scheduled(at);
      await service.settle(id, { publishAt: at }, NOON);

      expect(await service.remove(id, 'Trust & Safety decision', OWNER)).toBe(true);

      const row = await store.find(id);
      expect(row).not.toBeNull();
      expect(row?.status).toBe('removed');
      expect(row?.body).toBeNull();
      expect(row?.mediaIds).toEqual([]);
      expect(row?.removalReason).toBe('Trust & Safety decision');
    });

    it('is idempotent, because the enforcement listener may see the event twice', async () => {
      const id = await scheduled(new Date(NOON.getTime() + HOUR));
      expect(await service.remove(id, 'spam', OWNER)).toBe(true);
      expect(await service.remove(id, 'spam', OWNER)).toBe(false);
    });

    it('never revives a tombstone', async () => {
      const at = new Date(NOON.getTime() - HOUR);
      const id = await scheduled(at);
      await service.remove(id, 'spam', OWNER);

      expect(await service.settle(id, { publishAt: at }, NOON)).toBe('nothing');
      expect((await store.find(id))?.status).toBe('removed');
    });
  });
});
