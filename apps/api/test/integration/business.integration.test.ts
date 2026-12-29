/**
 * The business module against a real PostgreSQL with PostGIS (`BIZ-1`, `BIZ-2`,
 * `BIZ-4`, `BIZ-7`, `VER-2`).
 *
 * Everything here is something a fake cannot prove:
 *
 * 1. **The migration's own properties** — the ten CHECKs and the partial unique
 *    index — because a constraint either refuses or it does not, and only
 *    PostgreSQL can say. These are the migration header's numbered list, one
 *    test each.
 * 2. **The PostGIS pin and the venue radius search**, through the real
 *    `ST_SetSRID(ST_MakePoint(…))`, `ST_Y`/`ST_X` and `ST_DWithin` over a
 *    `::geography` cast — the last of which is what the GIST index answers and
 *    what a JavaScript haversine would silently replace.
 * 3. **The duplicate candidate query**, whose `pg_trgm` similarity operator has
 *    no equivalent in a fake at all.
 * 4. **The claim flow end to end on stored rows**, so the transaction that
 *    holds the decision, the effect and the audit row is exercised as one.
 * 5. **Erasure leaves the listing and removes the person** — ADR-026's
 *    decision, asserted against the real `ON DELETE SET NULL` as well as the
 *    contributor.
 *
 * The schema is built once and rows are truncated between tests, the
 * arrangement `geo.integration.test.ts` explains.
 */

import { DataSource, type QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { SubmissionHeldApproval1789016600000 } from '../../src/migrations/1789016600000-SubmissionHeldApproval.js';
import { LicenceBadgeSuspensions1789020400000 } from '../../src/migrations/1789020400000-LicenceBadgeSuspensions.js';
import { BusinessStore } from '../../src/modules/business/business.store.js';
import { BusinessDataRightsContributor } from '../../src/modules/business/business-data-rights.contributor.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const USER = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER_USER = 'aaaaaaaa-0000-4000-8000-00000000000b';
const COUNTRY = 'cccccccc-0000-4000-8000-00000000000a';
const CITY = 'cccccccc-0000-4000-8000-00000000000c';
const CATEGORY_A = 'dddddddd-0000-4000-8000-00000000000a';
const CATEGORY_B = 'dddddddd-0000-4000-8000-00000000000b';

/** Shoreditch, and a point roughly 40 m east of it. */
const SHOREDITCH = { latitude: 51.5265, longitude: -0.0785 };
const NEXT_DOOR = { latitude: 51.5265, longitude: -0.078 };
/** Manchester — far outside any sane radius from London. */
const MANCHESTER = { latitude: 53.4808, longitude: -2.2426 };

describe('the business module', () => {
  let dataSource: DataSource;
  let store: BusinessStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // Dropping `public` takes PostGIS with it, and `businesses.geom` is the
    // whole point of this suite.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      // Everything `businesses` and its eight neighbours reference:
      // `admin_audit`, `users`, `locations`, `categories`, `attributes`, plus
      // the two migrations between that the chain will not skip.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      // P30 gives `user_tokens` its payload columns, which the `UserToken`
      // entity now declares — a chain that stops short fails on the first
      // `issue()` with "column payload_encrypted does not exist".
      await new AddEmailChangeTokens1789002100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      // P82 · `PAGE-1`: `BusinessRow` declares `logo_media_id`, `cta_json` and
      // `slideshow_media_ids`, so a suite that maps the entity needs the columns
      // whether or not it reads them (the P69 rule — nine suites needed it then).
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      // TASK-254 · `BusinessSubmissionRow` declares the held-approval columns.
      await new SubmissionHeldApproval1789016600000().up(runner);
      // TASK-327 · where a badge withheld for its paid right is remembered.
      await new LicenceBadgeSuspensions1789020400000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE verifications, business_reports, business_submissions, business_closures, ' +
        'business_special_hours, business_attribute_values, business_categories, businesses, ' +
        'holiday_template_dates, holiday_templates CASCADE',
    );
    await dataSource.query('DELETE FROM categories');
    await dataSource.query('DELETE FROM locations');
    await dataSource.query('DELETE FROM users');

    // `users_identifier_check` (P11): an account holds an address, a number, or
    // both — never neither. `users_email_index_check` wants 64 hex characters,
    // and a uuid with its hyphens removed is 32 of them.
    await Promise.all(
      [USER, OTHER_USER].map(async (id) =>
        dataSource.query(
          `INSERT INTO users (id, status, country, email_index, email_encrypted)
           VALUES ($1, 'active', 'GB', $2, '\\x00'::bytea)`,
          [id, id.replaceAll('-', '').padEnd(64, '0')],
        ),
      ),
    );
    // `locations_root_check` (P15): a country is the only root, and every
    // country is one — so a city has to hang off one.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code) VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug) VALUES ($1, 'city', $2, 'London', 'london')`,
      [CITY, COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO categories (id, kind, name, slug) VALUES ($1, 'business', 'Restaurants', 'restaurants'), ($2, 'business', 'Bars', 'bars')`,
      [CATEGORY_A, CATEGORY_B],
    );

    store = new BusinessStore(dataSource);
  });

  /** A published listing with a pin, which most tests below need. */
  async function seedBusiness(
    overrides: { name?: string; slug?: string; phone?: string | null } = {},
    coordinates: { latitude: number; longitude: number } | null = SHOREDITCH,
  ): Promise<string> {
    const row = await store.insert(
      {
        slug: overrides.slug ?? 'joes-bakery',
        name: overrides.name ?? "Joe's Bakery",
        status: 'published',
        locationId: CITY,
        phone: overrides.phone ?? null,
      },
      coordinates,
    );
    return row.id;
  }

  /* ------------------------------------------------------------- migration */

  describe('the migration', () => {
    it('creates the nine tables', async () => {
      const rows: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );

      expect(rows.map((row) => row.table_name)).toEqual(
        expect.arrayContaining([
          'businesses',
          'business_categories',
          'business_attribute_values',
          'business_special_hours',
          'business_closures',
          'business_submissions',
          'business_reports',
          'holiday_templates',
          'holiday_template_dates',
          'verifications',
        ]),
      );
    });

    it('ships every one of them empty', async () => {
      for (const table of ['businesses', 'holiday_templates', 'verifications']) {
        // oxlint-disable-next-line no-await-in-loop
        const [row] = (await dataSource.query(`SELECT count(*)::int AS count FROM ${table}`)) as {
          count: number;
        }[];
        expect(row?.count, table).toBe(0);
      }
    });

    it('property 1 — refuses a slug another listing already holds', async () => {
      await seedBusiness();
      await expect(seedBusiness({ name: 'Another' })).rejects.toThrow(/slug/iu);
    });

    it('property 2 — refuses a second primary category on one listing', async () => {
      const id = await seedBusiness();
      await dataSource.query(
        `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
        [id, CATEGORY_A],
      );

      await expect(
        dataSource.query(
          `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
          [id, CATEGORY_B],
        ),
      ).rejects.toThrow(/business_categories_primary_idx/iu);
    });

    it('property 2 — allows any number of non-primary categories', async () => {
      const id = await seedBusiness();
      await store.setCategories(id, [
        { categoryId: CATEGORY_A, isPrimary: true },
        { categoryId: CATEGORY_B, isPrimary: false },
      ]);
      expect(await store.categoryIdsOf(id)).toHaveLength(2);
    });

    it('property 3 — refuses a venue-capable listing with no capacity', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(`UPDATE businesses SET venue_capable = true WHERE id = $1`, [id]),
      ).rejects.toThrow(/venue_capacity/iu);
    });

    it('property 4 — refuses a closed special date that carries intervals', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(
          `INSERT INTO business_special_hours (business_id, date, closed, intervals_json)
                VALUES ($1, '2026-12-25', true, '[{"opens":"10:00","closes":"14:00"}]'::jsonb)`,
          [id],
        ),
      ).rejects.toThrow(/closed_check/iu);
    });

    it('property 5 — refuses a permanent closure with an end date', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(
          `INSERT INTO business_closures (business_id, kind, starts_on, ends_on)
                VALUES ($1, 'permanent', '2026-01-01', '2026-02-01')`,
          [id],
        ),
      ).rejects.toThrow(/permanent_check/iu);
    });

    it('property 5 — refuses a closure that ends before it starts', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(
          `INSERT INTO business_closures (business_id, kind, starts_on, ends_on)
                VALUES ($1, 'temporary', '2026-02-01', '2026-01-01')`,
          [id],
        ),
      ).rejects.toThrow(/range_check/iu);
    });

    it('property 6 — refuses an approved submission with no decided_at', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_submissions (kind, payload_json, status)
                VALUES ('add', '{}'::jsonb, 'approved')`,
        ),
      ).rejects.toThrow(/decision_check/iu);
    });

    it('property 6 — refuses a pending submission that carries a decided_at', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_submissions (kind, payload_json, status, decided_at)
                VALUES ('add', '{}'::jsonb, 'pending', now())`,
        ),
      ).rejects.toThrow(/decision_check/iu);
    });

    it('property 7 — refuses a claim submission naming no listing', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_submissions (kind, payload_json) VALUES ('claim', '{}'::jsonb)`,
        ),
      ).rejects.toThrow(/subject_check/iu);
    });

    it('property 7 — allows an add submission naming none', async () => {
      const rows = await dataSource.query(
        `INSERT INTO business_submissions (kind, payload_json) VALUES ('add', '{}'::jsonb) RETURNING id`,
      );
      expect(rows).toHaveLength(1);
    });

    it('property 8 — indexes the pin with GIST', async () => {
      const rows: { indexdef: string }[] = await dataSource.query(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'businesses_geom_idx'`,
      );
      expect(rows[0]?.indexdef).toMatch(/USING gist/iu);
    });

    it('property 9 — a location merged away nulls the reference, not the listing', async () => {
      const id = await seedBusiness();
      await dataSource.query('DELETE FROM locations WHERE id = $1', [CITY]);

      const row = await store.findById(id);
      expect(row).toBeDefined();
      expect(row?.locationId).toBeNull();
    });

    it('property 10 — refuses a status that is not in the catalogue', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(`UPDATE businesses SET status = 'imaginary' WHERE id = $1`, [id]),
      ).rejects.toThrow(/status_check/iu);
    });

    it('refuses a price level outside one to four', async () => {
      const id = await seedBusiness();
      await expect(
        dataSource.query(`UPDATE businesses SET price_level = 7 WHERE id = $1`, [id]),
      ).rejects.toThrow(/price_level_check/iu);
    });

    it('reverts cleanly', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        // References `businesses`, so it goes down first and comes up last.
        await new LicenceBadgeSuspensions1789020400000().down(runner);
        await new CreateBusinessTables1789001200000().down(runner);
        const rows: { table_name: string }[] = await dataSource.query(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
        );
        expect(rows.map((row) => row.table_name)).not.toContain('businesses');

        await new CreateBusinessTables1789001200000().up(runner);
        /*
         * P82: and everything applied *after* it, or this test leaves the
         * schema at P19's shape while `BusinessRow` declares P82's columns —
         * which fails every test below it, not this one. A suite that builds
         * its schema from a hand-listed subset drifts (the P57 rule); a suite
         * that *rebuilds* a table mid-run has to replay the whole list.
         */
        await new CreateBusinessPageUpgrades1789006300000().up(runner);
        await new SubmissionHeldApproval1789016600000().up(runner);
        await new LicenceBadgeSuspensions1789020400000().up(runner);
      } finally {
        await runner.release();
      }
    });

    it('leaves the schema the entity expects, so the tests after it still run', async () => {
      // The assertion the previous test needs and cannot make about itself:
      // `BusinessRow` maps these three, so a rebuild that forgot them turns
      // every later insert into "column … does not exist".
      const rows: { column_name: string }[] = await dataSource.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'businesses'",
      );
      expect(rows.map((row) => row.column_name)).toEqual(
        expect.arrayContaining(['logo_media_id', 'cta_json', 'slideshow_media_ids']),
      );
    });
  });

  /* ---------------------------------------------------------------- PostGIS */

  describe('the map pin', () => {
    it('round-trips through ST_MakePoint and ST_Y/ST_X', async () => {
      const id = await seedBusiness();
      const pin = await store.coordinatesOf(id);

      expect(pin?.latitude).toBeCloseTo(SHOREDITCH.latitude, 6);
      expect(pin?.longitude).toBeCloseTo(SHOREDITCH.longitude, 6);
    });

    it('is stored in SRID 4326, which is what the geography cast assumes', async () => {
      const id = await seedBusiness();
      const rows: { srid: number }[] = await dataSource.query(
        'SELECT ST_SRID(geom) AS srid FROM businesses WHERE id = $1',
        [id],
      );
      expect(rows[0]?.srid).toBe(4326);
    });

    it('clears to null', async () => {
      const id = await seedBusiness();
      await store.setCoordinates(id, null);
      expect(await store.coordinatesOf(id)).toBeNull();
    });
  });

  describe('the venue search', () => {
    async function seedVenue(
      slug: string,
      coordinates: { latitude: number; longitude: number },
      capacity: number,
      categoryId = CATEGORY_A,
    ): Promise<string> {
      const row = await store.insert(
        { slug, name: slug, status: 'published', venueCapable: true, venueCapacity: capacity },
        coordinates,
      );
      await store.setCategories(row.id, [{ categoryId, isPrimary: true }]);
      return row.id;
    }

    it('finds a venue inside the radius and not one outside it', async () => {
      const near = await seedVenue('near-hall', NEXT_DOOR, 80);
      await seedVenue('far-hall', MANCHESTER, 80);

      const hits = await store.searchVenues({
        center: SHOREDITCH,
        radiusM: 1_000,
        limit: 20,
        offset: 0,
      });

      expect(hits.map((hit) => hit.id)).toEqual([near]);
      expect(hits[0]?.distanceM).toBeLessThan(100);
    });

    it('orders by distance, nearest first', async () => {
      const nearest = await seedVenue('nearest', SHOREDITCH, 40);
      const next = await seedVenue('next', NEXT_DOOR, 40);

      const hits = await store.searchVenues({
        center: SHOREDITCH,
        radiusM: 10_000,
        limit: 20,
        offset: 0,
      });
      expect(hits.map((hit) => hit.id)).toEqual([nearest, next]);
    });

    it('carries every result’s categories, so eligibility can filter them', async () => {
      const id = await seedVenue('the-hall', SHOREDITCH, 80, CATEGORY_B);
      const hits = await store.searchVenues({ limit: 20, offset: 0 });
      expect(hits.find((hit) => hit.id === id)?.categoryIds).toEqual([CATEGORY_B]);
    });

    it('excludes a listing that is not published, and one that is not venue-capable', async () => {
      await store.insert(
        {
          slug: 'draft-hall',
          name: 'Draft',
          status: 'draft',
          venueCapable: true,
          venueCapacity: 9,
        },
        SHOREDITCH,
      );
      await store.insert({ slug: 'plain-shop', name: 'Shop', status: 'published' }, SHOREDITCH);
      const live = await seedVenue('live-hall', SHOREDITCH, 80);

      const hits = await store.searchVenues({ limit: 20, offset: 0 });
      expect(hits.map((hit) => hit.id)).toEqual([live]);
    });

    it('filters on minimum capacity', async () => {
      await seedVenue('small', SHOREDITCH, 10);
      const big = await seedVenue('big', SHOREDITCH, 200);

      const hits = await store.searchVenues({ minCapacity: 100, limit: 20, offset: 0 });
      expect(hits.map((hit) => hit.id)).toEqual([big]);
    });

    it('answers with no centre at all, and reports no distance', async () => {
      const id = await seedVenue('the-hall', SHOREDITCH, 80);
      const hits = await store.searchVenues({ limit: 20, offset: 0 });
      expect(hits.map((hit) => hit.id)).toEqual([id]);
      expect(hits[0]?.distanceM).toBeNull();
    });
  });

  /* ------------------------------------------------------ duplicate candidates */

  describe('the duplicate candidate query', () => {
    it('finds a trigram-similar name', async () => {
      const id = await seedBusiness({ name: "Joe's Bakery", slug: 'joes-bakery' });

      const rows = await store.duplicateCandidates(
        { name: 'Joes Bakery', coordinates: null, phone: null },
        2_000,
        50,
      );
      expect(rows.map((row) => row.id)).toContain(id);
    });

    it('finds a listing whose pin is close, whatever it is called', async () => {
      const id = await seedBusiness({ name: 'Shoreditch Barbers', slug: 'shoreditch-barbers' });

      const rows = await store.duplicateCandidates(
        { name: 'Completely Different', coordinates: NEXT_DOOR, phone: null },
        2_000,
        50,
      );
      expect(rows.map((row) => row.id)).toContain(id);
    });

    it('finds a listing on the same phone number', async () => {
      const id = await seedBusiness({
        name: 'Something Else',
        slug: 'something-else',
        phone: '+442071234567',
      });

      const rows = await store.duplicateCandidates(
        { name: 'Unrelated', coordinates: MANCHESTER, phone: '+442071234567' },
        2_000,
        50,
      );
      expect(rows.map((row) => row.id)).toContain(id);
    });

    it('returns the pin so the scorer can measure it', async () => {
      await seedBusiness({ name: "Joe's Bakery" });
      const rows = await store.duplicateCandidates(
        { name: "Joe's Bakery", coordinates: SHOREDITCH, phone: null },
        2_000,
        50,
      );
      expect(rows[0]?.coordinates?.latitude).toBeCloseTo(SHOREDITCH.latitude, 6);
    });

    it('never offers a removed listing as a candidate', async () => {
      const id = await seedBusiness({ name: "Joe's Bakery" });
      await store.update(id, { status: 'removed' });

      const rows = await store.duplicateCandidates(
        { name: "Joe's Bakery", coordinates: SHOREDITCH, phone: null },
        2_000,
        50,
      );
      expect(rows).toHaveLength(0);
    });
  });

  /* ------------------------------------------------------------ attributes */

  describe('attribute answers', () => {
    let attributeSequence = 0;

    async function seedAttribute(): Promise<string> {
      // A fresh key per call: `attribute_groups` is seeded by P16's migration
      // and is deliberately not truncated between these tests, so reusing
      // `payment_methods` would collide with the row already there.
      attributeSequence += 1;
      const groups = await dataSource.query(
        `INSERT INTO attribute_groups (key, label) VALUES ($1, 'Test group') RETURNING id`,
        [`test_group_${String(attributeSequence)}`],
      );
      const rows = await dataSource.query(
        `INSERT INTO attributes (group_id, key, label, type) VALUES ($1, $2, 'Accepts', 'multi_select') RETURNING id`,
        // `attributes.key` is unique platform-wide, not per group, so it needs
        // the same sequence the group's does.
        [(groups as { id: string }[])[0]?.id, `accepts_${String(attributeSequence)}`],
      );
      return (rows as { id: string }[])[0]?.id as string;
    }

    it('upserts one answer per attribute rather than accumulating rows', async () => {
      const id = await seedBusiness();
      const attributeId = await seedAttribute();

      await store.putAttribute(id, attributeId, ['cash']);
      await store.putAttribute(id, attributeId, ['cash', 'card']);

      const held = await store.attributesOf(id);
      expect(held).toHaveLength(1);
      expect(held[0]?.value).toEqual(['cash', 'card']);
    });

    it('takes the answers with the listing', async () => {
      const id = await seedBusiness();
      const attributeId = await seedAttribute();
      await store.putAttribute(id, attributeId, [true]);

      await dataSource.query('DELETE FROM businesses WHERE id = $1', [id]);
      const [row] = (await dataSource.query(
        'SELECT count(*)::int AS count FROM business_attribute_values',
      )) as { count: number }[];
      expect(row?.count).toBe(0);
    });
  });

  /* ----------------------------------------------------------- the claim flow */

  describe('the claim, on stored rows', () => {
    it('goes from unclaimed to owned, and the submission points at the listing', async () => {
      const id = await seedBusiness();

      const submission = await store.insertSubmission({
        kind: 'claim',
        businessId: id,
        submittedBy: USER,
        payload: { kind: 'claim', businessId: id },
        contactEmail: 'owner@example.com',
      });

      await store.updateSubmission(submission.id, { emailVerifiedAt: new Date() });
      await store.update(id, { ownerUserId: USER, claimedAt: new Date() });
      const decided = await store.updateSubmission(submission.id, {
        status: 'approved',
        decidedBy: OTHER_USER,
        decidedAt: new Date(),
      });

      expect(decided?.status).toBe('approved');
      expect((await store.findById(id))?.ownerUserId).toBe(USER);
    });

    it('refuses a duplicate reference to a listing that was removed, by nulling it', async () => {
      const id = await seedBusiness();
      const other = await seedBusiness({ name: 'Other', slug: 'other' });
      const submission = await store.insertSubmission({
        kind: 'add',
        payload: {},
        duplicateOfId: other,
      });

      await dataSource.query('DELETE FROM businesses WHERE id = $1', [other]);
      expect((await store.findSubmission(submission.id))?.duplicateOfId).toBeNull();
      expect(await store.findById(id)).toBeDefined();
    });

    it('finds a submission by its token hash, and only one can hold it', async () => {
      const id = await seedBusiness();
      await store.insertSubmission({
        kind: 'claim',
        businessId: id,
        payload: {},
        verifyTokenHash: 'deadbeef',
      });

      expect((await store.findSubmissionByTokenHash('deadbeef'))?.businessId).toBe(id);
      await expect(
        store.insertSubmission({ kind: 'add', payload: {}, verifyTokenHash: 'deadbeef' }),
      ).rejects.toThrow(/verify_token_idx/iu);
    });
  });

  /* --------------------------------------------------------------- erasure */

  describe('erasure (AUTH-6, ADR-026)', () => {
    it('unclaims the listing and deletes the personal half', async () => {
      const id = await seedBusiness();
      await store.update(id, { ownerUserId: USER, claimedAt: new Date() });
      await store.insertSubmission({
        kind: 'claim',
        businessId: id,
        submittedBy: USER,
        payload: {},
        contactEmail: 'owner@example.com',
      });
      await store.insertReport({
        businessId: id,
        kind: 'fraud',
        payload: {},
        reporterUserId: USER,
      });
      await store.insertVerification({
        subjectType: 'business',
        subjectId: id,
        kind: 'license',
        submittedBy: USER,
      });

      const contributor = new BusinessDataRightsContributor(dataSource, {
        register: () => undefined,
      } as never);
      const outcome = await (
        contributor as never as {
          erase(userId: string): Promise<{
            removed: Record<string, number>;
            retained?: Record<string, number>;
          }>;
        }
      ).erase(USER);

      const listing = await store.findById(id);
      expect(listing).toBeDefined();
      expect(listing?.ownerUserId).toBeNull();
      expect(listing?.claimedAt).toBeNull();

      expect(outcome.removed).toEqual({
        business_submissions: 1,
        business_reports: 1,
        verifications: 1,
      });
      expect(outcome.retained).toEqual({ businesses_unclaimed: 1 });
    });

    it('keeps the listing even when the users row itself is deleted', async () => {
      // The database half of the same decision: `ON DELETE SET NULL`, so a
      // listing survives an erasure whose contributor never ran.
      const id = await seedBusiness();
      await store.update(id, { ownerUserId: USER, claimedAt: new Date() });

      await dataSource.query('DELETE FROM users WHERE id = $1', [USER]);

      const listing = await store.findById(id);
      expect(listing).toBeDefined();
      expect(listing?.ownerUserId).toBeNull();
    });

    it('leaves a decision record behind with its submitter nulled', async () => {
      const id = await seedBusiness();
      const submission = await store.insertSubmission({
        kind: 'claim',
        businessId: id,
        submittedBy: OTHER_USER,
        payload: {},
        status: 'rejected',
        decidedBy: USER,
        decidedAt: new Date(),
      });

      await dataSource.query('DELETE FROM users WHERE id = $1', [OTHER_USER]);
      const row = await store.findSubmission(submission.id);
      expect(row?.status).toBe('rejected');
      expect(row?.submittedBy).toBeNull();
    });
  });

  /* --------------------------------------------------- holiday templates */

  describe('holiday templates', () => {
    it('replaces a calendar as a set', async () => {
      const template = await store.insertTemplate({ key: 'uk-2026', name: 'UK 2026' });
      await store.setTemplateDates(template.id, [
        { date: '2026-12-25', closed: true, intervals: [], label: 'Christmas Day' },
        { date: '2026-12-26', closed: true, intervals: [], label: 'Boxing Day' },
      ]);
      await store.setTemplateDates(template.id, [
        { date: '2026-12-25', closed: true, intervals: [], label: 'Christmas Day' },
      ]);

      expect(await store.templateDates(template.id)).toHaveLength(1);
    });

    it('lets a listing adopt one, and survives the template being deleted', async () => {
      const id = await seedBusiness();
      const template = await store.insertTemplate({ key: 'uk-2026', name: 'UK 2026' });
      await store.update(id, { holidayTemplateId: template.id });

      await store.deleteTemplate(template.id);

      const listing = await store.findById(id);
      expect(listing).toBeDefined();
      expect(listing?.holidayTemplateId).toBeNull();
    });

    it('refuses a date named twice in one template', async () => {
      const template = await store.insertTemplate({ key: 'uk-2026', name: 'UK 2026' });
      await expect(
        dataSource.query(
          `INSERT INTO holiday_template_dates (template_id, date) VALUES ($1, '2026-12-25'), ($1, '2026-12-25')`,
          [template.id],
        ),
      ).rejects.toThrow(/pkey/iu);
    });
  });

  /* ------------------------------------------------------ verification expiry */

  describe('verification expiry', () => {
    it('expires a lapsed licence and clears the badge in one statement', async () => {
      const id = await seedBusiness();
      const verification = await store.insertVerification({
        subjectType: 'business',
        subjectId: id,
        kind: 'license',
        status: 'approved',
        decidedBy: USER,
        decidedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-06-01T00:00:00Z'),
      });
      await store.update(id, { licenseVerifiedAt: new Date('2026-01-01T00:00:00Z') });

      const expired = await store.expireVerifications(new Date('2026-07-01T00:00:00Z'));

      expect(expired).toEqual([verification.id]);
      expect((await store.findVerification(verification.id))?.status).toBe('expired');
      expect((await store.findById(id))?.licenseVerifiedAt).toBeNull();
    });

    it('leaves a licence that has not lapsed alone', async () => {
      const id = await seedBusiness();
      await store.insertVerification({
        subjectType: 'business',
        subjectId: id,
        kind: 'license',
        status: 'approved',
        decidedBy: USER,
        decidedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
      await store.update(id, { licenseVerifiedAt: new Date('2026-01-01T00:00:00Z') });

      expect(await store.expireVerifications(new Date('2026-07-01T00:00:00Z'))).toEqual([]);
      expect((await store.findById(id))?.licenseVerifiedAt).not.toBeNull();
    });

    it('keeps the badge when a renewed licence’s old row lapses, and takes it when the renewal does (TASK-327)', async () => {
      const id = await seedBusiness();
      const approved = (expiresAt: Date) =>
        store.insertVerification({
          subjectType: 'business',
          subjectId: id,
          kind: 'license',
          status: 'approved',
          decidedBy: USER,
          decidedAt: new Date('2026-01-01T00:00:00Z'),
          expiresAt,
        });
      const old = await approved(new Date('2026-06-01T00:00:00Z'));
      const renewal = await approved(new Date('2027-06-01T00:00:00Z'));
      await store.update(id, { licenseVerifiedAt: new Date('2026-05-01T00:00:00Z') });

      // The old row lapses: it is expired, and the badge the renewal earned stays.
      const first = await store.expireVerificationRows(new Date('2026-07-01T00:00:00Z'));
      expect(first).toEqual([
        {
          id: old.id,
          subjectType: 'business',
          subjectId: id,
          kind: 'license',
          badgeCleared: false,
        },
      ]);
      expect((await store.findVerification(old.id))?.status).toBe('expired');
      expect((await store.findById(id))?.licenseVerifiedAt).not.toBeNull();
      expect((await store.liveLicenceOf(id, new Date('2026-07-01T00:00:00Z')))?.id).toBe(
        renewal.id,
      );

      // A year on the renewal lapses too, and nothing stands behind the badge.
      const second = await store.expireVerificationRows(new Date('2027-07-01T00:00:00Z'));
      expect(second).toEqual([
        {
          id: renewal.id,
          subjectType: 'business',
          subjectId: id,
          kind: 'license',
          badgeCleared: true,
        },
      ]);
      expect((await store.findById(id))?.licenseVerifiedAt).toBeNull();
      expect(await store.liveLicenceOf(id, new Date('2027-07-01T00:00:00Z'))).toBeUndefined();
    });

    it('clears the badge when two rows lapse in the same sweep, and warns only about the last one standing (TASK-327)', async () => {
      const id = await seedBusiness();
      const approved = (expiresAt: Date) =>
        store.insertVerification({
          subjectType: 'business',
          subjectId: id,
          kind: 'license',
          status: 'approved',
          decidedBy: USER,
          decidedAt: new Date('2026-01-01T00:00:00Z'),
          expiresAt,
        });
      const earlier = await approved(new Date('2026-06-01T09:00:00Z'));
      const later = await approved(new Date('2026-06-20T09:00:00Z'));
      await store.update(id, { licenseVerifiedAt: new Date('2026-01-01T00:00:00Z') });

      // Only the later one is what the badge will stand on last.
      expect(await store.licencesExpiringOn('2026-06-01', 10)).toEqual([]);
      expect((await store.licencesExpiringOn('2026-06-20', 10)).map((row) => row.id)).toEqual([
        later.id,
      ]);

      const expired = await store.expireVerificationRows(new Date('2026-07-01T00:00:00Z'));
      expect(expired.map((row) => row.id).toSorted()).toEqual([earlier.id, later.id].toSorted());
      expect(expired.every((row) => row.badgeCleared)).toBe(true);
      expect((await store.findById(id))?.licenseVerifiedAt).toBeNull();
    });

    it('withholds a badge and returns it with its date, but not once the licence has lapsed (TASK-327)', async () => {
      const id = await seedBusiness();
      const earned = new Date('2026-01-01T00:00:00Z');
      const licence = await store.insertVerification({
        subjectType: 'business',
        subjectId: id,
        kind: 'license',
        status: 'approved',
        decidedBy: USER,
        decidedAt: earned,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
      await store.update(id, { licenseVerifiedAt: earned });
      const now = new Date('2026-07-01T00:00:00Z');

      expect((await store.licenceBadgeHolders(null, 500)).map((row) => row.id)).toContain(id);
      expect((await store.licenceBadgesSuspended(null, 500)).map((row) => row.id)).not.toContain(
        id,
      );

      // Withheld once; the second ask finds no badge to withhold.
      expect(await store.suspendLicenceBadge(id, now)).toBe(true);
      expect(await store.suspendLicenceBadge(id, now)).toBe(false);
      expect((await store.findById(id))?.licenseVerifiedAt).toBeNull();
      expect((await store.findVerification(licence.id))?.status).toBe('approved');
      expect((await store.licenceBadgeHolders(null, 500)).map((row) => row.id)).not.toContain(id);
      expect((await store.licenceBadgesSuspended(null, 500)).map((row) => row.id)).toContain(id);

      // Returned with the instant it was earned, and no longer remembered.
      expect(await store.restoreLicenceBadge(id, now)).toBe(true);
      expect((await store.findById(id))?.licenseVerifiedAt).toEqual(earned);
      expect((await store.licenceBadgesSuspended(null, 500)).map((row) => row.id)).not.toContain(
        id,
      );
      expect(await store.restoreLicenceBadge(id, now)).toBe(false);

      // Withheld again, and the licence lapses meanwhile: nothing comes back.
      expect(await store.suspendLicenceBadge(id, now)).toBe(true);
      const afterExpiry = new Date('2027-02-01T00:00:00Z');
      expect(await store.restoreLicenceBadge(id, afterExpiry)).toBe(false);
      expect((await store.findById(id))?.licenseVerifiedAt).toBeNull();
      expect((await store.licenceBadgesSuspended(null, 500)).map((row) => row.id)).not.toContain(
        id,
      );
    });

    it('leaves a business verification’s badge alone when a licence lapses', async () => {
      const id = await seedBusiness();
      await store.insertVerification({
        subjectType: 'business',
        subjectId: id,
        kind: 'license',
        status: 'approved',
        decidedBy: USER,
        decidedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-06-01T00:00:00Z'),
      });
      await store.update(id, {
        licenseVerifiedAt: new Date('2026-01-01T00:00:00Z'),
        verifiedAt: new Date('2026-01-01T00:00:00Z'),
      });

      await store.expireVerifications(new Date('2026-07-01T00:00:00Z'));
      const listing = await store.findById(id);
      expect(listing?.licenseVerifiedAt).toBeNull();
      // The two badges are independent — feature map §7 renders them separately.
      expect(listing?.verifiedAt).not.toBeNull();
    });
  });
});

/** Narrows what `rejects.toThrow` matched, for readability above. */
export type _QueryFailure = QueryFailedError;
