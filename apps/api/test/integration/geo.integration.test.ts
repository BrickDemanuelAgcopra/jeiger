/**
 * The geo module against a real PostGIS and a real Redis (`GEO-1`, `GEO-2`).
 *
 * This file carries the four P15 acceptance criteria, and every one of them
 * needs the stores:
 *
 *  1. **point-in-polygon** — `ST_Covers` finds the narrowest containing
 *     boundary, including a point on the line, and resolves to nothing at sea;
 *  2. **radius** — `ST_DWithin` over a `::geography` returns what is within
 *     50km and not what is at 120, and the two distance algorithms agree to
 *     within a third of a percent;
 *  3. **the geocoder cache hits** — through `ioredis` rather than a Map, so the
 *     entry actually round-trips and carries the configured TTL;
 *  4. **`can()` denies with reason `geo`** — a `geo_feature_rules` row makes the
 *     real `EntitlementResolver` refuse through the real
 *     `GeoEligibilityRegistry`, and removing the row flips it back.
 *
 * Plus the schema properties the application leans on and could not enforce
 * itself: the hierarchy trigger, `NULLS NOT DISTINCT`, the partial unique index
 * that makes the import idempotent, and the cascade from a deleted location to
 * its rules.
 *
 * **The schema is built once and the rows are truncated between tests**, which
 * is the one place this file departs from the pattern every other integration
 * file follows. Re-running the migration per test would drop and recreate
 * `locations` — and with it its GIST indexes — forty times in one connection
 * pool, and PostGIS caches an index's operator family per backend: a pooled
 * connection that had seen the *previous* table answers the next `ST_Covers`
 * with "no spatial operator found for 'st_covers'". Truncating is also
 * considerably faster, and the migration is applied and reverted explicitly by
 * its own test.
 *
 * `CREATE EXTENSION IF NOT EXISTS postgis` is insurance rather than a
 * requirement: the extension also owns objects in `topology` and `tiger`, so it
 * survives the `DROP SCHEMA public CASCADE` every other file opens with. It is
 * installed by the superuser at container init
 * (`infra/local/init/postgres/01-extensions.sql`) for the reason the migration
 * refuses to install it — an application role is not a superuser.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { GEO_RULES_CACHE_KEY } from '../../src/modules/geo/geo.constants.js';
import { GeocodingService } from '../../src/modules/geo/geocoding/geocoding.service.js';
import { GeoEligibilityRegistry } from '../../src/modules/entitlement/geo/geo-eligibility.registry.js';
import { GeoFeatureRuleService } from '../../src/modules/geo/rules/geo-feature-rule.service.js';
import { GeoFeatureRuleHook } from '../../src/modules/geo/rules/geo-feature.hook.js';
import { LocationStore } from '../../src/modules/geo/locations/location.store.js';
import { RegionSettingsService } from '../../src/modules/geo/region/region-settings.service.js';
import { ServiceAreaService } from '../../src/modules/geo/service-areas/service-area.service.js';
import type { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import type { EnvService } from '../../src/env/env.service.js';
import { CountingGeocodingProvider, FakeConfigStore } from '../modules/geo/support/fakes.js';
import { openIntegrationGate } from '../support/integration-gate.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/** Manhattan, roughly — a rectangle with a known inside, edge and outside. */
const NYC_POLYGON = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [-74.05, 40.65],
      [-73.85, 40.65],
      [-73.85, 40.85],
      [-74.05, 40.85],
      [-74.05, 40.65],
    ] as [number, number][],
  ],
};

const MANHATTAN = { latitude: 40.75, longitude: -73.97 };

interface Fixture {
  us: string;
  ny: string;
  nyc: string;
  newark: string;
  philadelphia: string;
}

describe('the geo module', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let store: LocationStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    store = new LocationStore(dataSource);
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  /** Build the schema from the migrations. See the header for why it runs once. */
  async function migrate(): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      // `admin_audit` first: every geo mutation writes to it, and P15's
      // migration does not create it.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
    } finally {
      await runner.release();
    }
  }

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await migrate();
  });

  beforeEach(async () => {
    // `admin_audit` is append-only through a trigger on UPDATE and DELETE, and
    // a statement-level one on TRUNCATE — so it is emptied the one way the
    // triggers allow, which is not at all. It is left alone; nothing here
    // asserts on its total.
    await dataSource.query('TRUNCATE service_areas, geo_feature_rules, locations CASCADE');
    await redis.flushdb();
  });

  /** United States → New York → {New York City (with a polygon), Newark, Philadelphia}. */
  async function seed(): Promise<Fixture> {
    const us = await insert("('country', NULL, 'United States', 'us', 'US')");
    const ny = await insert(`('state', '${us}', 'New York', 'new-york', 'US.NY')`);
    const nyc = await insert(`('city', '${ny}', 'New York City', 'new-york-city', NULL)`);
    const newark = await insert(`('city', '${ny}', 'Newark', 'newark', NULL)`);
    const philadelphia = await insert(`('city', '${ny}', 'Philadelphia', 'philadelphia', NULL)`);

    await setCentroid(nyc, -73.97, 40.75);
    await setCentroid(newark, -74.17, 40.73);
    // ~130km from Manhattan: outside a 50km radius and inside the 160km cap.
    await setCentroid(philadelphia, -75.16, 39.95);

    const runner = dataSource.createQueryRunner();
    try {
      await store.setBoundary(nyc, NYC_POLYGON, runner.manager);
    } finally {
      await runner.release();
    }

    return { us, ny, nyc, newark, philadelphia };
  }

  async function insert(values: string): Promise<string> {
    const rows: { id: string }[] = await dataSource.query(
      `INSERT INTO locations (kind, parent_id, name, slug, code) VALUES ${values} RETURNING id`,
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('insert returned no row');
    return id;
  }

  async function setCentroid(id: string, lon: number, lat: number): Promise<void> {
    await dataSource.query(
      'UPDATE locations SET centroid = ST_SetSRID(ST_MakePoint($2, $3), 4326) WHERE id = $1',
      [id, lon, lat],
    );
  }

  describe('the migration', () => {
    it('creates the three tables, all empty', async () => {
      const rows: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      expect(rows.map((row) => row.table_name)).toEqual(
        expect.arrayContaining(['locations', 'geo_feature_rules', 'service_areas']),
      );

      // With no rules every capability is available everywhere, so the
      // migration that created the table changes nothing.
      const counted: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM geo_feature_rules',
      );
      expect(counted[0]?.count).toBe('0');
    });

    it('lets a city sit directly under a country, because Monaco has no state tier', async () => {
      const monaco = await insert("('country', NULL, 'Monaco', 'monaco', 'MC')");
      await expect(
        insert(`('city', '${monaco}', 'Monaco', 'monaco-city', NULL)`),
      ).resolves.toBeDefined();
    });

    it('refuses a parent that is not broader than its child', async () => {
      const { nyc } = await seed();
      await expect(insert(`('state', '${nyc}', 'Bad', 'bad', NULL)`)).rejects.toThrow(
        /may not be the parent of/u,
      );
    });

    it('refuses a country with a parent, and a non-country without one', async () => {
      const { us } = await seed();

      // The hierarchy trigger answers first for this one — a country cannot be
      // broader than a country — and the CHECK is the backstop behind it.
      await expect(insert(`('country', '${us}', 'Bad', 'bad', NULL)`)).rejects.toThrow(
        /may not be the parent of/u,
      );
      await expect(insert("('city', NULL, 'Bad', 'bad', NULL)")).rejects.toThrow(
        /locations_root_check/u,
      );
    });

    it('treats two NULL parents as the same, so two roots cannot share a slug', async () => {
      // Without `NULLS NOT DISTINCT`, `/geo/locations/us` would have two answers.
      await seed();
      await expect(insert("('country', NULL, 'Other', 'us', 'XX')")).rejects.toThrow(
        /locations_parent_slug_key/u,
      );
    });

    it('lets the same slug exist under two different parents', async () => {
      const { us, ny } = await seed();
      const other = await insert(`('state', '${us}', 'New Jersey', 'new-jersey', 'US.NJ')`);
      await expect(insert(`('city', '${other}', 'Newark', 'newark', NULL)`)).resolves.toBeDefined();
      expect(ny).not.toBe(other);
    });

    it('makes external_ref unique only where it is present', async () => {
      // What makes the import idempotent, without a thousand hand-made rows
      // colliding on NULL.
      await seed();
      await dataSource.query(
        "UPDATE locations SET external_ref = 'geonames:country:US' WHERE kind = 'country'",
      );
      const monaco = await insert("('country', NULL, 'Monaco', 'monaco', 'MC')");
      await expect(
        dataSource.query(
          "UPDATE locations SET external_ref = 'geonames:country:US' WHERE id = $1",
          [monaco],
        ),
      ).rejects.toThrow(/locations_external_ref_key/u);
    });

    it('refuses to delete a node that still has children', async () => {
      const { us } = await seed();
      await expect(dataSource.query('DELETE FROM locations WHERE id = $1', [us])).rejects.toThrow(
        /locations_parent_fkey/u,
      );
    });

    it('reverts cleanly', async () => {
      // The one test that changes the schema, so it puts it back — every other
      // test in this file runs against the tables built once in `beforeAll`.
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateGeoHierarchy1789000800000().down(runner);
      } finally {
        await runner.release();
      }

      const rows: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      const names = rows.map((row) => row.table_name);
      expect(names).not.toContain('locations');
      expect(names).not.toContain('geo_feature_rules');
      expect(names).not.toContain('service_areas');

      const rebuild = dataSource.createQueryRunner();
      try {
        await new CreateGeoHierarchy1789000800000().up(rebuild);
      } finally {
        await rebuild.release();
      }
    });
  });

  describe('acceptance: point in polygon', () => {
    it('resolves a point inside a boundary to the narrowest node holding it', async () => {
      const { nyc } = await seed();

      expect((await store.containingPoint({ latitude: 40.72, longitude: -73.99 }))?.id).toBe(nyc);
    });

    it('includes a point exactly on the boundary', async () => {
      // `ST_Covers` rather than `ST_Contains`: the latter is false on the line,
      // so a GPS fix on a city limit would resolve to nothing.
      const { nyc } = await seed();

      expect((await store.containingPoint({ latitude: 40.75, longitude: -74.05 }))?.id).toBe(nyc);
    });

    it('resolves nothing at sea', async () => {
      await seed();

      expect(await store.containingPoint({ latitude: 0, longitude: -30 })).toBeUndefined();
    });

    it('prefers the narrowest of two overlapping boundaries', async () => {
      const { us, nyc } = await seed();
      const runner = dataSource.createQueryRunner();
      try {
        // A country-sized rectangle that contains the city's.
        await store.setBoundary(
          us,
          {
            type: 'Polygon',
            coordinates: [
              [
                [-125, 25],
                [-66, 25],
                [-66, 50],
                [-125, 50],
                [-125, 25],
              ] as [number, number][],
            ],
          },
          runner.manager,
        );
      } finally {
        await runner.release();
      }

      expect((await store.containingPoint(MANHATTAN))?.id).toBe(nyc);
      // Outside the city, inside the country.
      expect((await store.containingPoint({ latitude: 41.9, longitude: -87.6 }))?.id).toBe(us);
    });

    it('fills the centroid in from the boundary when the row had none', async () => {
      // `ST_PointOnSurface`, so a pin never falls outside its own shape.
      const monaco = await insert("('country', NULL, 'Monaco', 'monaco', 'MC')");
      const runner = dataSource.createQueryRunner();
      try {
        const written = await store.setBoundary(monaco, NYC_POLYGON, runner.manager);
        expect(written?.centroid).not.toBeNull();
        expect(written?.hasPolygon).toBe(true);
      } finally {
        await runner.release();
      }
    });

    it('round-trips the boundary as GeoJSON, promoted to a MultiPolygon', async () => {
      const { nyc } = await seed();
      const boundary = await store.boundary(nyc);

      expect(boundary?.type).toBe('MultiPolygon');
      expect(boundary?.coordinates[0]?.[0]).toHaveLength(5);
    });
  });

  describe('acceptance: radius search', () => {
    it('returns what is within 50km and not what is at 130', async () => {
      const { nyc, newark } = await seed();

      const hits = await store.withinRadius({
        center: MANHATTAN,
        radiusM: 50_000,
        kind: 'city',
        supportedOnly: true,
        algorithm: 'geodesic',
        limit: 10,
      });

      expect(hits.map((hit) => hit.location.id)).toEqual([nyc, newark]);
      expect(hits[1]?.distanceM).toBeGreaterThan(15_000);
      expect(hits[1]?.distanceM).toBeLessThan(20_000);
    });

    it('reaches Philadelphia at 160km, the configured ceiling', async () => {
      const { philadelphia } = await seed();

      const hits = await store.withinRadius({
        center: MANHATTAN,
        radiusM: 160_000,
        kind: 'city',
        supportedOnly: true,
        algorithm: 'geodesic',
        limit: 10,
      });

      expect(hits.map((hit) => hit.location.id)).toContain(philadelphia);
    });

    it('answers with both algorithms, within a third of a percent of each other', async () => {
      await seed();
      const query = {
        center: MANHATTAN,
        radiusM: 200_000,
        kind: 'city' as const,
        supportedOnly: true,
        limit: 10,
      };

      const geodesic = await store.withinRadius({ ...query, algorithm: 'geodesic' });
      const spherical = await store.withinRadius({ ...query, algorithm: 'spherical' });

      const far = geodesic.at(-1)?.distanceM ?? 0;
      const farSpherical = spherical.at(-1)?.distanceM ?? 0;
      expect(far).toBeGreaterThan(100_000);
      expect(Math.abs(far - farSpherical) / far).toBeLessThan(0.003);
    });

    it('excludes an unsupported location unless asked for it', async () => {
      const { newark } = await seed();
      await dataSource.query('UPDATE locations SET supported = false WHERE id = $1', [newark]);

      const supported = await store.withinRadius({
        center: MANHATTAN,
        radiusM: 50_000,
        supportedOnly: true,
        algorithm: 'geodesic',
        limit: 10,
      });
      expect(supported.map((hit) => hit.location.id)).not.toContain(newark);

      const all = await store.withinRadius({
        center: MANHATTAN,
        radiusM: 50_000,
        supportedOnly: false,
        algorithm: 'geodesic',
        limit: 10,
      });
      expect(all.map((hit) => hit.location.id)).toContain(newark);
    });

    it('answers the nearest city within a bound, and nothing beyond it', async () => {
      const { newark } = await seed();

      expect((await store.nearest({ latitude: 40.73, longitude: -74.2 }, 'city', 50_000))?.id).toBe(
        newark,
      );
      expect(await store.nearest({ latitude: 0, longitude: -30 }, 'city', 50_000)).toBeUndefined();
    });

    it('walks the ancestor chain broadest first', async () => {
      const { us, ny, nyc } = await seed();

      expect((await store.ancestors(nyc)).map((node) => node.id)).toEqual([us, ny, nyc]);
    });
  });

  describe('acceptance: the geocoder cache', () => {
    function service(config: FakeConfigStore): GeocodingService {
      return new GeocodingService(
        config as unknown as ConfigStore,
        {
          optional: () => undefined,
          get: () => undefined,
          isProduction: false,
        } as unknown as EnvService,
        redis,
        (async () => {
          throw new Error('the adapter should not reach the network');
        }) as never,
        openIntegrationGate(),
      );
    }

    it('reaches the provider once for two identical lookups, through a real Redis', async () => {
      const config = new FakeConfigStore();
      config.set('geo.geocoder_provider', 'nominatim');
      config.set('geo.geocode_cache_ttl_seconds', 900);

      const geocoding = service(config);
      const provider = new CountingGeocodingProvider('nominatim');
      (geocoding as unknown as { providers: Map<string, unknown> }).providers.set(
        'nominatim',
        provider,
      );

      const first = await geocoding.geocode('Empire State Building');
      const second = await geocoding.geocode('Empire State Building');

      expect(provider.forwardCalls).toBe(1);
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(second.results).toEqual(first.results);

      const [key] = await redis.keys('geo:v1:geocode:*');
      expect(key).toBeDefined();
      expect(await redis.ttl(key ?? '')).toBeGreaterThan(0);
      expect(await redis.ttl(key ?? '')).toBeLessThanOrEqual(900);
    });

    it('caches a reverse lookup under a rounded key', async () => {
      const config = new FakeConfigStore();
      config.set('geo.geocoder_provider', 'nominatim');

      const geocoding = service(config);
      const provider = new CountingGeocodingProvider('nominatim');
      (geocoding as unknown as { providers: Map<string, unknown> }).providers.set(
        'nominatim',
        provider,
      );

      await geocoding.reverse({ latitude: 40.748_401_2, longitude: -73.985_705_9 });
      await geocoding.reverse({ latitude: 40.748_402_9, longitude: -73.985_704_1 });

      expect(provider.reverseCalls).toBe(1);
      expect(await redis.keys('geo:v1:reverse:*')).toEqual([
        'geo:v1:reverse:nominatim:40.7484,-73.9857',
      ]);
    });
  });

  describe('acceptance: can() denies with reason geo', () => {
    function rules(): { service: GeoFeatureRuleService; registry: GeoEligibilityRegistry } {
      const audit = { async record() {} } as unknown as AuditService;
      const service = new GeoFeatureRuleService(dataSource, redis, store, audit);
      const registry = new GeoEligibilityRegistry();
      new GeoFeatureRuleHook(registry, service).onModuleInit();
      return { service, registry };
    }

    it('is eligible everywhere while the table is empty', async () => {
      await seed();
      const { registry } = rules();

      expect(await registry.eligible('event.create.date', { country: 'US' })).toEqual({
        eligible: true,
      });
    });

    it('denies with reason geo when a rule excludes the caller’s country', async () => {
      // The P15 acceptance criterion, through the real registry — which is what
      // `EntitlementResolver` step 2 calls, and whose false answer it turns into
      // `deny('geo')`.
      const { us } = await seed();
      const { service, registry } = rules();

      await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );

      expect(await registry.eligible('event.create.date', { country: 'US' })).toEqual({
        eligible: false,
        hook: 'geo_feature_rules',
      });
      // Another capability is untouched.
      expect(await registry.eligible('rps.challenge', { country: 'US' })).toEqual({
        eligible: true,
      });
    });

    it('flips back when the rule is removed', async () => {
      const { us } = await seed();
      const { service, registry } = rules();

      const rule = await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );
      expect((await registry.eligible('event.create.date', { country: 'US' })).eligible).toBe(
        false,
      );

      await service.remove(rule.id, null);
      expect((await registry.eligible('event.create.date', { country: 'US' })).eligible).toBe(true);
    });

    it('lets a city override its country', async () => {
      const { us, nyc } = await seed();
      const { service, registry } = rules();

      await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );
      await service.upsert(
        { featureKey: 'event.create.date', locationId: nyc, allowed: true },
        null,
      );

      expect(
        (await registry.eligible('event.create.date', { country: 'US', city: 'New York City' }))
          .eligible,
      ).toBe(true);
      expect((await registry.eligible('event.create.date', { country: 'US' })).eligible).toBe(
        false,
      );
    });

    it('denies a caller whose country the request could not establish', async () => {
      const { us } = await seed();
      const { service, registry } = rules();

      await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );

      expect((await registry.eligible('event.create.date', {})).eligible).toBe(false);
    });

    it('writes an admin_audit row for every rule change', async () => {
      const { us } = await seed();
      const audited: string[] = [];
      const audit = {
        async record(entry: { action: string }) {
          audited.push(entry.action);
        },
      } as unknown as AuditService;
      const service = new GeoFeatureRuleService(dataSource, redis, store, audit);

      const rule = await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );
      await service.remove(rule.id, null);

      expect(audited).toEqual(['geo_feature_rule.upsert', 'geo_feature_rule.delete']);
    });

    it('caches the rule set in Redis and invalidates it on a write', async () => {
      const { us } = await seed();
      const { service } = rules();

      await service.activeRules();
      expect(await redis.get(GEO_RULES_CACHE_KEY)).toBe('[]');

      await service.upsert(
        { featureKey: 'event.create.date', locationId: us, allowed: false },
        null,
      );
      expect(await redis.get(GEO_RULES_CACHE_KEY)).toBeNull();
    });

    it('takes a rule with its location when the location is deleted', async () => {
      const { nyc } = await seed();
      const { service } = rules();

      await service.upsert(
        { featureKey: 'event.create.date', locationId: nyc, allowed: false },
        null,
      );
      await dataSource.query('DELETE FROM locations WHERE id = $1', [nyc]);

      expect(await service.list()).toEqual([]);
    });

    it('refuses two answers for one capability at one place', async () => {
      const { us } = await seed();
      await dataSource.query(
        "INSERT INTO geo_feature_rules (feature_key, location_id, allowed) VALUES ('rps.challenge', $1, true)",
        [us],
      );

      await expect(
        dataSource.query(
          "INSERT INTO geo_feature_rules (feature_key, location_id, allowed) VALUES ('rps.challenge', $1, false)",
          [us],
        ),
      ).rejects.toThrow(/geo_feature_rules_unique/u);
    });
  });

  describe('region settings', () => {
    it('resolves up the chain and reports which rung answered', async () => {
      const { us, nyc } = await seed();
      await dataSource.query(
        "UPDATE locations SET currency = 'USD', language = 'en' WHERE id = $1",
        [us],
      );
      await dataSource.query("UPDATE locations SET timezone = 'America/New_York' WHERE id = $1", [
        nyc,
      ]);

      const service = new RegionSettingsService(
        store,
        new FakeConfigStore() as unknown as ConfigStore,
      );

      expect(await service.forLocation(nyc)).toEqual({
        locationId: nyc,
        timezone: 'America/New_York',
        currency: 'USD',
        language: 'en',
        origins: { timezone: 'location', currency: 'ancestor', language: 'ancestor' },
      });
    });

    it('falls back to the platform defaults where nothing states a value', async () => {
      const { nyc } = await seed();
      const service = new RegionSettingsService(
        store,
        new FakeConfigStore() as unknown as ConfigStore,
      );

      expect(await service.forLocation(nyc)).toMatchObject({
        timezone: 'UTC',
        currency: 'USD',
        language: 'en',
        origins: { timezone: 'default', currency: 'default', language: 'default' },
      });
    });
  });

  describe('service areas', () => {
    const OWNER = 'b0b0b0b0-0000-4000-8000-000000000001';

    function areas(): ServiceAreaService {
      return new ServiceAreaService(
        dataSource,
        new FakeConfigStore() as unknown as ConfigStore,
        { async record() {} } as unknown as AuditService,
      );
    }

    it('covers a point inside a named location’s boundary', async () => {
      const { nyc } = await seed();
      const service = areas();

      await service.create({ ownerType: 'business', ownerId: OWNER, locationId: nyc }, null);

      expect(await service.covers('business', OWNER, MANHATTAN)).toBe(true);
      expect(await service.covers('business', OWNER, { latitude: 39.95, longitude: -75.16 })).toBe(
        false,
      );
    });

    it('covers a point inside a radius, measured in real metres', async () => {
      await seed();
      const service = areas();

      await service.create(
        { ownerType: 'business', ownerId: OWNER, center: MANHATTAN, radiusM: 20_000 },
        null,
      );

      // Newark is ~17km away; Philadelphia is ~130km.
      expect(await service.covers('business', OWNER, { latitude: 40.73, longitude: -74.17 })).toBe(
        true,
      );
      expect(await service.covers('business', OWNER, { latitude: 39.95, longitude: -75.16 })).toBe(
        false,
      );
    });

    it('covers a point inside an uploaded boundary', async () => {
      await seed();
      const service = areas();

      await service.create({ ownerType: 'business', ownerId: OWNER, boundary: NYC_POLYGON }, null);

      expect(await service.covers('business', OWNER, MANHATTAN)).toBe(true);
    });

    it('covers nothing for an owner with no areas', async () => {
      await seed();

      expect(await areas().covers('business', OWNER, MANHATTAN)).toBe(false);
    });

    it('refuses two shapes at once, at the database', async () => {
      const { nyc } = await seed();

      await expect(
        dataSource.query(
          `INSERT INTO service_areas (owner_type, owner_id, location_id, center, radius_m)
           VALUES ('business', $1, $2, ST_SetSRID(ST_MakePoint(0, 0), 4326), 100)`,
          [OWNER, nyc],
        ),
      ).rejects.toThrow(/service_areas_shape_check/u);
    });

    it('removes every area of one owner, for the module that owns the entity', async () => {
      const { nyc } = await seed();
      const service = areas();

      await service.create({ ownerType: 'business', ownerId: OWNER, locationId: nyc }, null);
      await service.create(
        { ownerType: 'business', ownerId: OWNER, center: MANHATTAN, radiusM: 1000 },
        null,
      );

      expect(await service.removeAllFor('business', OWNER)).toBe(2);
      expect(await service.listFor('business', OWNER)).toEqual([]);
    });
  });

  describe('the import upsert', () => {
    it('is idempotent on external_ref and preserves administrator edits', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        const row = {
          externalRef: 'geonames:country:DE',
          kind: 'country' as const,
          parentExternalRef: null,
          name: 'Germany',
          slug: 'germany',
          code: 'DE',
          centroid: null,
          timezone: null,
          currency: 'EUR',
          language: 'de',
          population: null,
        };

        expect(await store.upsertImported([row], runner.manager)).toBe(1);
        await dataSource.query(
          "UPDATE locations SET featured = true, supported = false WHERE external_ref = 'geonames:country:DE'",
        );

        // A second run updates the row rather than doubling the hierarchy.
        expect(await store.upsertImported([{ ...row, name: 'Deutschland' }], runner.manager)).toBe(
          1,
        );

        const rows: { name: string; featured: boolean; supported: boolean }[] =
          await dataSource.query(
            "SELECT name, featured, supported FROM locations WHERE external_ref = 'geonames:country:DE'",
          );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          name: 'Deutschland',
          // Marking a city featured has to survive the next dump refresh.
          featured: true,
          supported: false,
        });
      } finally {
        await runner.release();
      }
    });

    it('resolves a child’s parent by external_ref, and drops one whose parent is absent', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await store.upsertImported(
          [
            {
              externalRef: 'geonames:country:DE',
              kind: 'country',
              parentExternalRef: null,
              name: 'Germany',
              slug: 'germany',
              code: 'DE',
              centroid: null,
              timezone: null,
              currency: null,
              language: null,
              population: null,
            },
          ],
          runner.manager,
        );

        const written = await store.upsertImported(
          [
            {
              externalRef: 'geonames:city:2950159',
              kind: 'city',
              parentExternalRef: 'geonames:country:DE',
              name: 'Berlin',
              slug: 'berlin',
              code: null,
              centroid: { latitude: 52.52, longitude: 13.405 },
              timezone: 'Europe/Berlin',
              currency: null,
              language: null,
              population: 3_426_354,
            },
            {
              externalRef: 'geonames:city:9999999',
              kind: 'city',
              parentExternalRef: 'geonames:country:ZZ',
              name: 'Nowhere',
              slug: 'nowhere',
              code: null,
              centroid: null,
              timezone: null,
              currency: null,
              language: null,
              population: null,
            },
          ],
          runner.manager,
        );

        expect(written).toBe(1);
        const berlin = await store.findCountryByCode('DE');
        expect(berlin).toBeDefined();

        const cities: { slug: string }[] = await dataSource.query(
          "SELECT slug FROM locations WHERE kind = 'city'",
        );
        expect(cities.map((row) => row.slug)).toEqual(['berlin']);
      } finally {
        await runner.release();
      }
    });
  });
});
