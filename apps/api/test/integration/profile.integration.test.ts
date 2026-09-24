/**
 * The profile against a real PostgreSQL (`PROF-1`, `PROF-2`, `PROF-3`,
 * `PROF-5`, `AUTH-6`).
 *
 * Four groups, each something a fake cannot prove:
 *
 * 1. **The migration's own properties** — the completion CHECK, the badge
 *    revocation CHECK, the two cascades, the `ON DELETE SET NULL` on a home
 *    location — because a constraint either refuses or it does not, and only
 *    PostgreSQL can say.
 * 2. **The sensitive-field correction**, which is conditional on
 *    `updated_by IS NULL` and therefore only observable against rows a seeder
 *    actually wrote. This is the one statement in the migration that touches
 *    data somebody may already have edited.
 * 3. **The store's upserts**, against the real primary keys: one answer per
 *    field, and a re-grant that clears a revocation rather than violating the
 *    CHECK that forbids holding and revoking at once.
 * 4. **The erasure**, which has to remove rows from three tables and is the
 *    `AUTH-6` property the registry exists for.
 *
 * The schema is built once and the rows are truncated between tests, the
 * arrangement `taxonomy.integration.test.ts` explains.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SENSITIVE_PROFILE_FIELD_KEYS } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateProfileRecommendations1789007600000 } from '../../src/migrations/1789007600000-CreateProfileRecommendations.js';
import { ProfileDataRightsContributor } from '../../src/modules/profile/profile-data-rights.contributor.js';
import { ProfileRecommendationStore } from '../../src/modules/profile/recommend/profile-recommendation.store.js';
import { ProfileStore } from '../../src/modules/profile/profile.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const USER = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'aaaaaaaa-0000-4000-8000-00000000000b';

describe('the profile module', () => {
  let dataSource: DataSource;
  let store: ProfileStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // Dropping `public` takes PostGIS with it, and `locations` needs it —
    // `profiles.home_location_id` references that table. The Testcontainers
    // image is `postgis/postgis`, so the role may create it; the same line
    // `geo.integration.test.ts` runs, for the same reason.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      // Everything `profiles` and its two children reference: `admin_audit`
      // (the badge console writes it), `users`, `locations`, `profile_fields`.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      // P70 · `GEO-3`: the profile contributor erases the Travel Mode destination too.
      await new CreateProfileTravel1789005100000().up(runner);
      // P87d · `PROF-6`: and the recommendation links it sent, was named by and
      // accepted. A suite that hand-lists migrations drifts the moment another
      // prompt gives its contributor a fifth table (P86c).
      await new CreateProfileRecommendations1789007600000().up(runner);
    } finally {
      await runner.release();
    }
  }, 120_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE user_badges, profile_field_values, profiles CASCADE');
    await dataSource.query('DELETE FROM users');
    await dataSource.query('DELETE FROM locations');

    await Promise.all(
      [USER, OTHER].map(async (id) =>
        dataSource.query(
          `INSERT INTO users (id, status, email_index, email_encrypted)
           VALUES ($1, 'active', $2, '\\x00'::bytea)`,
          // `users_email_index_check` wants 64 hex characters, and a uuid's
          // hyphens removed is 32 of them.
          [id, id.replaceAll('-', '').padEnd(64, '0')],
        ),
      ),
    );

    store = new ProfileStore(dataSource);
  });

  const fieldId = async (key: string): Promise<string> => {
    const [row]: [{ id: string }] = await dataSource.query(
      'SELECT id FROM profile_fields WHERE key = $1',
      [key],
    );
    return row.id;
  };

  /* ------------------------------------------------------------- migration */

  describe('the migration', () => {
    it('fills in PDD §5.2’s `profiles` row and adds the two tables', async () => {
      const columns: { column_name: string }[] = await dataSource.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'profiles'",
      );

      expect(columns.map((row) => row.column_name)).toEqual(
        expect.arrayContaining([
          'display_name',
          'bio',
          'home_location_id',
          'language',
          'dating_enabled',
          'completion_pct',
          'privacy_json',
          'spotify_connected_at',
        ]),
      );

      const tables: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      expect(tables.map((row) => row.table_name)).toEqual(
        expect.arrayContaining(['profile_field_values', 'user_badges']),
      );
    });

    it('refuses a completion percentage outside 0–100', async () => {
      // Denormalised numbers with no constraint are one bad write away from
      // rendering "-3% complete" forever.
      await store.ensure(USER);

      await expect(
        dataSource.query('UPDATE profiles SET completion_pct = 101 WHERE user_id = $1', [USER]),
      ).rejects.toThrow(/completion_pct/u);
      await expect(
        dataSource.query('UPDATE profiles SET completion_pct = -1 WHERE user_id = $1', [USER]),
      ).rejects.toThrow(/completion_pct/u);
    });

    it('nulls a home location that is deleted rather than deleting the profile', async () => {
      // A country: `locations_root_check` makes a parentless row a country and
      // every country parentless, so this is the only kind that stands alone.
      const [location]: [{ id: string }] = await dataSource.query(
        `INSERT INTO locations (kind, name, slug, code)
         VALUES ('country', 'Germany', 'de', 'DE') RETURNING id`,
      );
      await store.upsert(USER, { homeLocationId: location.id });

      await dataSource.query('DELETE FROM locations WHERE id = $1', [location.id]);

      const profile = await store.find(USER);
      expect(profile).not.toBeNull();
      expect(profile?.homeLocationId).toBeNull();
    });

    it('refuses an answer to a field that does not exist', async () => {
      await store.ensure(USER);

      await expect(
        dataSource.query(
          `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
           VALUES ($1, gen_random_uuid(), '"x"'::jsonb, 'public')`,
          [USER],
        ),
      ).rejects.toThrow(/profile_field_values_field_fkey/u);
    });

    it('refuses a visibility the platform has no branch for', async () => {
      await store.ensure(USER);

      await expect(
        dataSource.query(
          `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
           VALUES ($1, $2, '"x"'::jsonb, 'friends')`,
          [USER, await fieldId('occupation')],
        ),
      ).rejects.toThrow(/visibility_check/u);
    });

    it('refuses an uncatalogued badge, and a badge that is held and revoked at once', async () => {
      await store.ensure(USER);

      await expect(
        dataSource.query(
          `INSERT INTO user_badges (user_id, badge_key, reason) VALUES ($1, 'rps_champion', 'x')`,
          [USER],
        ),
      ).rejects.toThrow(/user_badges_key_check/u);

      await expect(
        dataSource.query(
          `INSERT INTO user_badges (user_id, badge_key, reason, status, revoked_at)
           VALUES ($1, 'elite_gold', 'x', 'active', now())`,
          [USER],
        ),
      ).rejects.toThrow(/revocation_check/u);
    });
  });

  /* ---------------------------------------------- the sensitive correction */

  describe('the sensitive-field correction', () => {
    it('leaves every one of the four hidden and off the recommendation signal', async () => {
      const rows: { key: string; visibility_default: string; rec_signal: boolean }[] =
        await dataSource.query(
          'SELECT key, visibility_default, rec_signal FROM profile_fields WHERE key = ANY($1)',
          [[...SENSITIVE_PROFILE_FIELD_KEYS]],
        );

      expect(rows).toHaveLength(SENSITIVE_PROFILE_FIELD_KEYS.length);
      for (const row of rows) {
        expect(row.visibility_default, row.key).toBe('hidden');
        expect(row.rec_signal, row.key).toBe(false);
      }
    });

    it('matches nothing on a fresh installation, because the seed already writes it', async () => {
      // The seed derives `hidden` from `SENSITIVE_PROFILE_FIELD_KEYS`, so the
      // UPDATE exists for installations seeded *before* P18 and has nothing to
      // do here — which is what makes running the migration twice safe.
      const rows: { count: string }[] = await dataSource.query(
        `SELECT count(*)::text AS count FROM profile_fields
          WHERE key = ANY($1) AND (visibility_default <> 'hidden' OR rec_signal)`,
        [[...SENSITIVE_PROFILE_FIELD_KEYS]],
      );
      expect(rows[0]?.count).toBe('0');
    });

    it('would leave an administrator’s own decision alone', async () => {
      // `updated_by IS NULL` is the guard. Simulated by editing a row as an
      // administrator would and re-running the statement the migration runs.
      await dataSource.query(
        `UPDATE profile_fields SET visibility_default = 'public', updated_by = $1 WHERE key = 'religion'`,
        [USER],
      );

      await dataSource.query(
        `UPDATE profile_fields SET visibility_default = 'hidden', rec_signal = false
          WHERE key = ANY($1) AND updated_by IS NULL`,
        [[...SENSITIVE_PROFILE_FIELD_KEYS]],
      );

      const [row]: [{ visibility_default: string }] = await dataSource.query(
        `SELECT visibility_default FROM profile_fields WHERE key = 'religion'`,
      );
      expect(row.visibility_default).toBe('public');
    });
  });

  /* ----------------------------------------------------------------- store */

  describe('the store', () => {
    it('creates the profile row lazily, and only once', async () => {
      await store.ensure(USER);
      await store.ensure(USER);

      const rows: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM profiles WHERE user_id = $1',
        [USER],
      );
      expect(rows[0]?.count).toBe('1');
    });

    it('keeps one answer per field however many times it is written', async () => {
      const occupation = await fieldId('occupation');

      await store.putValue({
        userId: USER,
        fieldId: occupation,
        value: 'Engineer',
        visibility: 'public',
      });
      const second = await store.putValue({
        userId: USER,
        fieldId: occupation,
        value: 'Architect',
        visibility: 'matches',
      });

      expect(second.value).toBe('Architect');
      expect(await store.values(USER)).toHaveLength(1);
    });

    it('creates the profile row when the first thing written is an answer', async () => {
      // `profile_field_values` has a foreign key onto `profiles`, so a service
      // that forgot `ensure` would fail here rather than silently.
      await store.putValue({
        userId: OTHER,
        fieldId: await fieldId('occupation'),
        value: 'Engineer',
        visibility: 'public',
      });

      expect(await store.find(OTHER)).not.toBeNull();
    });

    it('clears the revocation when a revoked badge is granted again', async () => {
      await store.grantBadge({
        userId: USER,
        badgeKey: 'elite_gold',
        reason: 'ticket 4471',
        grantedBy: null,
      });
      expect(await store.revokeBadge(USER, 'elite_gold', 'appeal 8871', null)).toBe(true);

      // The CHECK forbids an active row with a `revoked_at`, so an upsert that
      // did not clear it would fail here.
      const regranted = await store.grantBadge({
        userId: USER,
        badgeKey: 'elite_gold',
        reason: 'appeal upheld',
        grantedBy: null,
      });

      expect(regranted).toMatchObject({ status: 'active', revokedAt: null });
      expect(await store.badges(USER)).toHaveLength(1);
    });

    it('reports `false` when there is no active badge to revoke', async () => {
      expect(await store.revokeBadge(USER, 'elite_gold', 'nothing to do', null)).toBe(false);
    });
  });

  /* --------------------------------------------------------------- erasure */

  describe('erasure and export (AUTH-6)', () => {
    it('removes rows from all three tables and reports each count', async () => {
      const registry = new DataRightsRegistry();
      new ProfileDataRightsContributor(
        dataSource,
        registry,
        new ProfileRecommendationStore(dataSource),
      ).onModuleInit();

      await store.putValue({
        userId: USER,
        fieldId: await fieldId('occupation'),
        value: 'Engineer',
        visibility: 'public',
      });
      await store.putValue({
        userId: USER,
        fieldId: await fieldId('interests'),
        value: ['climbing'],
        visibility: 'public',
      });
      await store.grantBadge({
        userId: USER,
        badgeKey: 'elite_gold',
        reason: 'ticket 4471',
        grantedBy: null,
      });

      const [result] = await registry.eraseAll(USER);

      expect(result).toMatchObject({
        ok: true,
        removed: { profile_field_values: 2, user_badges: 1, profiles: 1 },
      });
      expect(await store.find(USER)).toBeNull();
      expect(await store.values(USER)).toEqual([]);
      expect(await store.badges(USER)).toEqual([]);
    });

    it('exports the answers by their catalogue key, and the badges', async () => {
      const registry = new DataRightsRegistry();
      new ProfileDataRightsContributor(
        dataSource,
        registry,
        new ProfileRecommendationStore(dataSource),
      ).onModuleInit();

      await store.upsert(USER, { displayName: 'Ada', language: 'en' });
      await store.putValue({
        userId: USER,
        fieldId: await fieldId('occupation'),
        value: 'Engineer',
        visibility: 'matches',
      });
      await store.grantBadge({
        userId: USER,
        badgeKey: 'elite_gold',
        reason: 'ticket 4471',
        grantedBy: null,
      });
      await store.revokeBadge(USER, 'elite_gold', 'appeal 8871', null);

      const [section] = await registry.exportAll(USER);
      const data = section?.data as {
        displayName: string;
        fields: { fieldKey: string; visibility: string }[];
        badges: { badgeKey: string; status: string }[];
      };

      expect(data.displayName).toBe('Ada');
      // Keyed by what the subject answered under, not by a uuid they never saw.
      expect(data.fields).toEqual([
        expect.objectContaining({ fieldKey: 'occupation', visibility: 'matches' }),
      ]);
      // A revoked badge is exported: it is a fact the platform still holds.
      expect(data.badges).toEqual([
        expect.objectContaining({ badgeKey: 'elite_gold', status: 'revoked' }),
      ]);
    });

    it('exports `null` for an account that never wrote a profile', async () => {
      const registry = new DataRightsRegistry();
      new ProfileDataRightsContributor(
        dataSource,
        registry,
        new ProfileRecommendationStore(dataSource),
      ).onModuleInit();

      const [section] = await registry.exportAll(OTHER);
      expect(section?.data).toBeNull();
    });
  });
});
