/* oxlint-disable no-await-in-loop -- the fixture is written one person at a time, in order,
   so a failed insert names the person rather than a settled promise. */
/**
 * The candidate engine against real stores (P65 · `DATE-2`; PDD §10, §18;
 * ADR-073).
 *
 * PostgreSQL holds the people (`profiles`, `profile_field_values`,
 * `user_badges`, `dating_preferences`), the real `DatingProfilesService` and
 * `PeopleSearchContributor` turn them into documents, the real
 * `SearchIndexService` writes them with the application's own mapping, and
 * the real `CandidateEngine` builds and runs the query bodies the unit tests
 * only inspect. What this suite proves and nothing else can:
 *
 *  - the task's **filter combinations** actually select the right people on
 *    OpenSearch — age (exact at the birthday), distance, the viewer's gender
 *    preference and both mutual-fit clauses, verified, languages, similar
 *    interests, a premium select, a premium range, ethnicity;
 *  - a non-public answer is **not filterable** because it is not indexed;
 *  - Date Mode off is a deleted document, a hidden one is kept and unseen;
 *  - "show others" appends relaxed candidates after the strict pool;
 *  - **ranking determinism**: the same day gives the same order with Redis
 *    flushed, and a cursor pages the identical sequence;
 *  - the **premium deny** with the real resolver over an empty matrix, and
 *    the ethnicity key's three probes against a real `eligibility_rules` row.
 *
 * The matrix is `EntitlementMatrixService` over the real tables; the other
 * five pipeline steps are the entitlement fakes, except geo, which is the
 * real `EligibilityHook` where the test is about it.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import {
  decodeCursor,
  DatingCandidateCursorSchema,
  DEFAULT_DATING_WEIGHTS,
  type DatingWeights,
} from '@jeiger/contracts';

import type { EnvService } from '../../src/env/env.service.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateRbacAndEligibility1789000600000 } from '../../src/migrations/1789000600000-CreateRbacAndEligibility.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateDatingPreferences1789003800000 } from '../../src/migrations/1789003800000-CreateDatingPreferences.js';
import { CreateDatingSwipes1789004000000 } from '../../src/migrations/1789004000000-CreateDatingSwipes.js';
import { CreateMatches1789004100000 } from '../../src/migrations/1789004100000-CreateMatches.js';
import { InstantMatchAtEvents1789007500000 } from '../../src/migrations/1789007500000-InstantMatchAtEvents.js';
import { CreateDatingConsumables1789004400000 } from '../../src/migrations/1789004400000-CreateDatingConsumables.js';
import { SpotlightMultiplier1789008930000 } from '../../src/migrations/1789008930000-SpotlightMultiplier.js';
import { CreateDateShares1789004700000 } from '../../src/migrations/1789004700000-CreateDateShares.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateMatchVerificationRequests1789005200000 } from '../../src/migrations/1789005200000-CreateMatchVerificationRequests.js';
import { DatingVisibilityStore } from '../../src/modules/dating/visibility/dating-visibility.store.js';
import { SnoozeVisibilityContributor } from '../../src/modules/dating/visibility/snooze-visibility.contributor.js';
import { CreateDatingVisibility1789005400000 } from '../../src/migrations/1789005400000-CreateDatingVisibility.js';
import { DateShareStore } from '../../src/modules/dating/share-date/date-share.store.js';
import { DatingConsumablesStore } from '../../src/modules/dating/consumables/dating-consumables.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { EligibilityRuleRow } from '../../src/modules/config/eligibility/entities/eligibility-rule.entity.js';
import { EligibilityHook } from '../../src/modules/config/eligibility/eligibility.hook.js';
import { EligibilityService } from '../../src/modules/config/eligibility/eligibility.service.js';
import { CandidateCache } from '../../src/modules/dating/candidates/candidate-cache.js';
import { CandidateEngine } from '../../src/modules/dating/candidates/candidate-engine.service.js';
import { CandidateExclusionRegistry } from '../../src/modules/dating/candidates/candidate-exclusion.registry.js';
import {
  NoIncomingLikes,
  type IncomingLikes,
} from '../../src/modules/dating/candidates/incoming-likes.port.js';
import { SwipeLikesReader } from '../../src/modules/dating/swipes/swipe-likes.reader.js';
import { SwipeLogService } from '../../src/modules/dating/swipes/swipe-log.service.js';
import { SwipeStore } from '../../src/modules/dating/swipes/swipe.store.js';
import { MatchStore } from '../../src/modules/dating/matches/match.store.js';
import { InstantMatchStore } from '../../src/modules/dating/instant-match/instant-match.store.js';
import { DatingDataRightsContributor } from '../../src/modules/dating/dating-data-rights.contributor.js';
import { CandidateVisibilityRegistry } from '../../src/modules/dating/index/candidate-visibility.registry.js';
import { PeopleSearchContributor } from '../../src/modules/dating/index/people-search.contributor.js';
import { DatingFiltersService } from '../../src/modules/dating/preferences/dating-filters.service.js';
import { DatingPreferencesStore } from '../../src/modules/dating/preferences/dating-preferences.store.js';
import { EntitlementResolver } from '../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { PlanEntitlementRow } from '../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { GeoEligibilityRegistry } from '../../src/modules/entitlement/geo/geo-eligibility.registry.js';
import { EntitlementMatrixService } from '../../src/modules/entitlement/matrix/entitlement-matrix.service.js';
import { insertPlanDefaults } from '../../src/modules/entitlement/plans/seed/plan-defaults.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { LocationService } from '../../src/modules/geo/locations/location.service.js';
import { DatingProfilesService } from '../../src/modules/profile/directory/dating-profiles.service.js';
import { ProfileFieldService } from '../../src/modules/profile/fields/profile-field.service.js';
import { insertProfileFieldDefaults } from '../../src/modules/profile/seed/profile-field-defaults.js';
import { SearchDocumentRegistry } from '../../src/modules/search/index/document-source.registry.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import { PeopleIndexService } from '../../src/modules/search/query/people-index.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import {
  FakeConfigStore,
  FakeFlags,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  StepLog,
} from '../modules/entitlement/support/fakes.js';
import { FakeResolver, FakeSocialGraph } from '../modules/dating/support/dating-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const realEnv = {
  get: (key: string) => {
    const value = process.env[key];
    if (value === undefined) throw new Error(`integration env has no ${key}`);
    return key === 'OPENSEARCH_TLS_REJECT_UNAUTHORIZED' ? value === 'true' : value;
  },
  optional: (key: string) => process.env[key],
  isProduction: false,
} as unknown as EnvService;

const NOW = new Date('2026-09-17T12:00:00.000Z');

/* Accounts. The viewer is a 30-year-old woman in London seeking men. */
const VIEWER = 'd0000000-0000-4000-8000-000000000001';
const NEAR_MAN = 'd0000000-0000-4000-8000-000000000002'; // 28, verified, en, hiking
const FAR_MAN = 'd0000000-0000-4000-8000-000000000003'; // 32, in Edinburgh
const OLD_MAN = 'd0000000-0000-4000-8000-000000000004'; // 45
const WOMAN = 'd0000000-0000-4000-8000-000000000005'; // a woman — outside the viewer's seeking
const PICKY_MAN = 'd0000000-0000-4000-8000-000000000006'; // seeks women 35+, so not the viewer
const NARROW_MAN = 'd0000000-0000-4000-8000-000000000007'; // seeks nonbinary only
const PRIVATE_MAN = 'd0000000-0000-4000-8000-000000000008'; // drinking answered, hidden
const OFF_MAN = 'd0000000-0000-4000-8000-000000000009'; // Date Mode off
const SNOOZED_MAN = 'd0000000-0000-4000-8000-00000000000a'; // hidden by a contributor
const BIRTHDAY_MAN = 'd0000000-0000-4000-8000-00000000000b'; // turns 35 tomorrow

const LONDON = { lat: 51.5074, lon: -0.1278 };
const CAMDEN = { lat: 51.539, lon: -0.1426 }; // ~4 km
const EDINBURGH = { lat: 55.9533, lon: -3.1883 }; // ~530 km

interface Person {
  readonly id: string;
  readonly name: string;
  readonly dating?: boolean;
  readonly location?: 'london' | 'camden' | 'edinburgh';
  readonly birthdate?: string;
  readonly gender?: string;
  readonly seeking?: string[];
  readonly languages?: string[];
  readonly interests?: string[];
  readonly drinking?: string;
  readonly drinkingVisibility?: 'public' | 'hidden';
  readonly height?: number;
  readonly ethnicity?: string[];
  readonly verified?: boolean;
  readonly ageMin?: number;
  readonly ageMax?: number;
}

const PEOPLE: Person[] = [
  {
    id: VIEWER,
    name: 'Viewer',
    location: 'london',
    birthdate: '1996-09-17',
    gender: 'woman',
    seeking: ['man'],
    languages: ['en'],
    interests: ['hiking', 'jazz'],
  },
  {
    id: NEAR_MAN,
    name: 'Near',
    location: 'camden',
    birthdate: '1998-03-01',
    gender: 'man',
    seeking: ['woman'],
    languages: ['en', 'fr'],
    interests: ['hiking'],
    drinking: 'never',
    height: 180,
    ethnicity: ['x'],
    verified: true,
  },
  {
    id: FAR_MAN,
    name: 'Far',
    location: 'edinburgh',
    birthdate: '1994-03-01',
    gender: 'man',
    seeking: ['woman'],
    languages: ['en'],
    interests: ['jazz'],
  },
  {
    id: OLD_MAN,
    name: 'Old',
    location: 'camden',
    birthdate: '1981-03-01',
    gender: 'man',
    seeking: ['woman'],
    languages: ['de'],
    interests: ['chess'],
    drinking: 'often',
    height: 170,
  },
  {
    id: WOMAN,
    name: 'Woman',
    location: 'camden',
    birthdate: '1997-03-01',
    gender: 'woman',
    seeking: ['man', 'woman'],
    languages: ['en'],
  },
  {
    id: PICKY_MAN,
    name: 'Picky',
    location: 'camden',
    birthdate: '1995-03-01',
    gender: 'man',
    seeking: ['woman'],
    ageMin: 35,
  },
  {
    id: NARROW_MAN,
    name: 'Narrow',
    location: 'camden',
    birthdate: '1995-03-01',
    gender: 'man',
    seeking: ['nonbinary'],
  },
  {
    id: PRIVATE_MAN,
    name: 'Private',
    location: 'camden',
    birthdate: '1995-03-01',
    gender: 'man',
    seeking: ['woman'],
    drinking: 'never',
    drinkingVisibility: 'hidden',
  },
  {
    id: OFF_MAN,
    name: 'Off',
    dating: false,
    location: 'camden',
    birthdate: '1995-03-01',
    gender: 'man',
    seeking: ['woman'],
  },
  {
    id: SNOOZED_MAN,
    name: 'Snoozed',
    location: 'camden',
    birthdate: '1995-03-01',
    gender: 'man',
    seeking: ['woman'],
  },
  {
    id: BIRTHDAY_MAN,
    name: 'Birthday',
    location: 'camden',
    // 34 on NOW (17 Sep 2026), 35 tomorrow.
    birthdate: '1991-09-18',
    gender: 'man',
    seeking: ['woman'],
  },
];

const OPTIONS: Record<string, string[]> = {
  gender: ['man', 'woman', 'nonbinary'],
  who_i_want_to_date: ['man', 'woman', 'nonbinary'],
  languages: ['en', 'fr', 'de'],
  drinking: ['never', 'sometimes', 'often'],
  ethnicity: ['x', 'y'],
};

function configStore(values: Record<string, unknown>): ConfigStore {
  const fallback = new FakeConfigStore();
  return {
    get: async (key: string) => (key in values ? values[key] : fallback.get(key)),
  } as unknown as ConfigStore;
}

describe('dating candidates against PostgreSQL, OpenSearch and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let opensearch: OpenSearchService;
  let client: OpenSearchClient;
  let index: SearchIndexService;
  let contributor: PeopleSearchContributor;
  let visibilityStore: DatingVisibilityStore;
  let visibility: CandidateVisibilityRegistry;
  let preferences: DatingPreferencesStore;
  let fieldService: ProfileFieldService;
  let profiles: DatingProfilesService;
  let social: FakeSocialGraph;
  let exclusions: CandidateExclusionRegistry;
  let priority: FakeResolver;
  let locations: { london: string; camden: string; edinburgh: string; gb: string };
  const weights: { current: DatingWeights } = { current: DEFAULT_DATING_WEIGHTS };
  const settings: Record<string, unknown> = {
    'search.synonyms': [],
    'search.vector': { enabled: false, dimension: null },
    'search.index_rules': { business: true, product: true, group: true, event: true, people: true },
    'search.default_radius_km': 25,
    'search.max_radius_km': 1_000,
    'dating.candidate_pool_size': 50,
    'dating.candidate_cache_seconds': 300,
    get 'dating.weights'() {
      return weights.current;
    },
  };

  const fakeLocations = {
    ancestors: async (id: string) => {
      if (![locations.london, locations.camden, locations.edinburgh].includes(id)) {
        throw new Error(`No location ${id}.`);
      }
      return [
        {
          id: locations.gb,
          kind: 'country',
          name: 'United Kingdom',
          slug: 'gb',
          code: 'gb',
          supported: true,
        },
        { id, kind: 'city', name: 'City', slug: 'city', code: null, supported: true },
      ];
    },
  } as unknown as LocationService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    opensearch = new OpenSearchService(realEnv);
    client = opensearch.client;
    index = new SearchIndexService(
      opensearch,
      configStore(settings),
      new DocumentEmbedder(configStore(settings) as never, opensearch),
    );
    await index.ensureIndexes();

    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // Dropping `public` takes PostGIS with it, and `locations` needs it — the
    // line `profile.integration.test.ts` runs, for the same reason.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateRbacAndEligibility1789000600000().up(runner);
      await new CreatePlansAndQuotas1789000700000().up(runner);
      await new ListingUserSubscriptions1789019300000().up(runner);
      // TASK-092f · the plan columns the `Plan` entity maps.
      await new OrganizerPlanPricing1789008800000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      await new CreateDatingPreferences1789003800000().up(runner);
      await new CreateDatingSwipes1789004000000().up(runner);
      await new CreateMatches1789004100000().up(runner);
      // P87c: `matches.origin` is NOT NULL with no default, and the erasure reads `event_dating_codes`.
      await new InstantMatchAtEvents1789007500000().up(runner);
      await new CreateDatingConsumables1789004400000().up(runner);
      // TASK-092g · a window records the multiplier it was bought at.
      await new SpotlightMultiplier1789008930000().up(runner);
      await new CreateDateShares1789004700000().up(runner);
      // P70: the dating location reads `profile_travel`; the dating export reads the requests.
      await new CreateProfileTravel1789005100000().up(runner);
      await new CreateMatchVerificationRequests1789005200000().up(runner);
      // P71: Snooze and Incognito — the engine, the match timers and the export read it.
      await new CreateDatingVisibility1789005400000().up(runner);
    } finally {
      await runner.release();
    }
    await insertProfileFieldDefaults(dataSource.manager);
    await insertPlanDefaults(dataSource.manager);
    for (const [key, keys] of Object.entries(OPTIONS)) {
      await dataSource.query(`UPDATE profile_fields SET options_json = $2::jsonb WHERE key = $1`, [
        key,
        JSON.stringify({
          source: 'inline',
          options: keys.map((option, position) => ({ key: option, label: option, position })),
        }),
      ]);
    }

    const insertLocation = async (
      kind: string,
      name: string,
      parent: string | null,
      point: { lat: number; lon: number } | null,
    ): Promise<string> => {
      const rows: { id: string }[] = await dataSource.query(
        `INSERT INTO locations (kind, parent_id, name, slug, code, centroid)
         VALUES ($1, $2, $3, $4, $5, ${point === null ? 'NULL' : 'ST_SetSRID(ST_MakePoint($6, $7), 4326)'})
         RETURNING id`,
        point === null
          ? [
              kind,
              parent,
              name,
              name.toLowerCase().replaceAll(' ', '-'),
              kind === 'country' ? 'gb' : null,
            ]
          : [
              kind,
              parent,
              name,
              name.toLowerCase().replaceAll(' ', '-'),
              null,
              point.lon,
              point.lat,
            ],
      );
      return rows[0]!.id;
    };
    const gb = await insertLocation('country', 'United Kingdom', null, null);
    locations = {
      gb,
      london: await insertLocation('city', 'London', gb, LONDON),
      camden: await insertLocation('city', 'Camden', gb, CAMDEN),
      edinburgh: await insertLocation('city', 'Edinburgh', gb, EDINBURGH),
    };

    const fieldIds = new Map<string, string>(
      (
        await dataSource.query<{ id: string; key: string }[]>('SELECT id, key FROM profile_fields')
      ).map((row) => [row.key, row.id]),
    );
    const fieldId = (key: string): string => {
      const id = fieldIds.get(key);
      if (id === undefined) throw new Error(`no field ${key}`);
      return id;
    };
    const putValue = async (
      user: string,
      key: string,
      value: unknown,
      visibilityOf: 'public' | 'hidden' = 'public',
    ): Promise<void> => {
      await dataSource.query(
        `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility) VALUES ($1, $2, $3::jsonb, $4)`,
        [user, fieldId(key), JSON.stringify(value), visibilityOf],
      );
    };

    for (const person of PEOPLE) {
      await dataSource.query(
        `INSERT INTO users (id, status, email_index, email_encrypted) VALUES ($1, 'active', $2, '\\x00'::bytea)`,
        [person.id, person.id.replaceAll('-', '').padEnd(64, '0')],
      );
      await dataSource.query(
        `INSERT INTO profiles (user_id, display_name, dating_enabled, home_location_id) VALUES ($1, $2, $3, $4)`,
        [
          person.id,
          person.name,
          person.dating ?? true,
          person.location === undefined ? null : locations[person.location],
        ],
      );
      if (person.birthdate !== undefined) await putValue(person.id, 'birthdate', person.birthdate);
      if (person.gender !== undefined) await putValue(person.id, 'gender', person.gender);
      if (person.seeking !== undefined)
        await putValue(person.id, 'who_i_want_to_date', person.seeking);
      if (person.languages !== undefined) await putValue(person.id, 'languages', person.languages);
      if (person.interests !== undefined) await putValue(person.id, 'interests', person.interests);
      if (person.drinking !== undefined) {
        await putValue(
          person.id,
          'drinking',
          person.drinking,
          person.drinkingVisibility ?? 'public',
        );
      }
      if (person.height !== undefined) await putValue(person.id, 'height', person.height);
      if (person.ethnicity !== undefined) await putValue(person.id, 'ethnicity', person.ethnicity);
      if (person.verified === true) {
        await dataSource.query(
          `INSERT INTO user_badges (user_id, badge_key, status, reason) VALUES ($1, 'photo_verified', 'active', 'test')`,
          [person.id],
        );
      }
      if (person.ageMin !== undefined || person.ageMax !== undefined) {
        await dataSource.query(
          `INSERT INTO dating_preferences (user_id, age_min, age_max) VALUES ($1, $2, $3)`,
          [person.id, person.ageMin ?? null, person.ageMax ?? null],
        );
      }
    }

    profiles = new DatingProfilesService(
      dataSource,
      fakeLocations,
      { offered: async () => null } as never,
      // P75: no region requires a verification in this suite.
      { blocks: async () => false } as never,
    );
    preferences = new DatingPreferencesStore(dataSource);
    fieldService = new ProfileFieldService(dataSource, new AuditService(dataSource));
    visibility = new CandidateVisibilityRegistry();
    // P71: the real `'snooze'` contributor over a real `dating_visibility` row.
    visibilityStore = new DatingVisibilityStore(dataSource);
    await dataSource.query(
      `INSERT INTO dating_visibility (user_id, snoozed_at, snooze_status_key) VALUES ($1, now(), NULL)`,
      [SNOOZED_MAN],
    );
    new SnoozeVisibilityContributor(visibility, visibilityStore).onModuleInit();
    priority = new FakeResolver();
    contributor = new PeopleSearchContributor(
      new SearchDocumentRegistry(),
      profiles,
      preferences,
      visibility,
      priority as never,
      configStore(settings),
    );
    social = new FakeSocialGraph();
    exclusions = new CandidateExclusionRegistry();
  }, 240_000);

  afterAll(async () => {
    await client.indices.delete({ index: `${index.aliasOf('people')}*`, ignore_unavailable: true });
    await client.close();
    await redis.quit();
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  /** Rebuild the whole index from the rows, as a reindex would. */
  async function reindexAll(): Promise<void> {
    await client.deleteByQuery({
      index: index.aliasOf('people'),
      refresh: true,
      body: { query: { match_all: {} } },
    });
    const ids = PEOPLE.map((person) => person.id);
    const documents = await contributor.load(ids);
    const live = documents.filter((document) => document !== null);
    await index.bulk('people', live);
    await index.refresh('people');
  }

  function engineWith(
    resolver: { can: EntitlementResolver['can'] },
    likes: IncomingLikes = new NoIncomingLikes(),
  ): CandidateEngine {
    return new CandidateEngine(
      profiles,
      preferences,
      fieldService,
      social,
      exclusions,
      likes,
      new PeopleIndexService(index),
      new CandidateCache(redis),
      configStore(settings),
      resolver as never,
      {
        spotlightedAmong: async () => new Set<string>(),
        spotlightMultipliersAmong: async () => new Map<string, number>(),
      } as never,
      visibilityStore,
    );
  }

  const actor = {
    userId: VIEWER,
    entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'GB' },
  };

  async function idsFor(engine: CandidateEngine, limit = 50): Promise<string[]> {
    const page = await engine.page(actor, { limit, now: NOW });
    return page.items.map((item) => item.userId);
  }

  beforeEach(async () => {
    await redis.flushdb();
    await dataSource.query('DELETE FROM dating_preferences WHERE user_id = $1', [VIEWER]);
    await dataSource.query('TRUNCATE dating_swipes');
    await dataSource.query('DELETE FROM eligibility_rules');
    await dataSource.query('DELETE FROM entitlements');
    social.blocked = [];
    weights.current = DEFAULT_DATING_WEIGHTS;
    priority.denied.clear();
    await reindexAll();
  });

  /* ----------------------------------------------- the ordering (P66) */

  describe('the likedYou term over the real port (P66)', () => {
    it('ranks somebody who liked the viewer first, and leaves an undone pass out of it', async () => {
      const store = new SwipeStore(dataSource);
      const engine = engineWith(new FakeResolver(), new SwipeLikesReader(store));
      const without = await idsFor(engine);
      // Whoever the seeded tiebreak put last: a like must carry them to the front.
      const liker = without.at(-1)!;
      expect(without[0]).not.toBe(liker);

      await dataSource.query(
        `INSERT INTO dating_swipes (actor_id, target_id, action) VALUES ($1, $2, 'like')`,
        [liker, VIEWER],
      );
      await redis.flushdb();
      const withLike = await idsFor(engine);
      expect(withLike[0]).toBe(liker);
      expect(withLike.toSorted()).toEqual(without.toSorted());

      // A like the liker took back is not a like: the order is what it was.
      await dataSource.query(
        `UPDATE dating_swipes SET action = 'pass', undone_at = now() WHERE actor_id = $1`,
        [liker],
      );
      await redis.flushdb();
      expect(await idsFor(engine)).toEqual(without);
    });
  });

  /* ---------------------------------------------- Snooze and Incognito (P71) */

  describe('Snooze and Incognito over the real table (P71 · DATE-7)', () => {
    it('drops a person who snoozed after indexing at once, and the reindex hides the document', async () => {
      const engine = engineWith(new FakeResolver());
      const before = await idsFor(engine);
      expect(before).toContain(NEAR_MAN);

      await dataSource.query(
        `INSERT INTO dating_visibility (user_id, snoozed_at, snooze_until)
         VALUES ($1, now() - interval '1 minute', now() + interval '1 day')`,
        [NEAR_MAN],
      );
      // The index still holds the document and the ordering is cached: the
      // read-time filter is what hides him.
      expect(await idsFor(engine)).not.toContain(NEAR_MAN);

      const [document] = await contributor.load([NEAR_MAN]);
      expect(document?.searchable).toBe(false);
      await reindexAll();
      await redis.flushdb();
      expect(await idsFor(engine)).not.toContain(NEAR_MAN);

      await dataSource.query(`DELETE FROM dating_visibility WHERE user_id = $1`, [NEAR_MAN]);
      await reindexAll();
      await redis.flushdb();
      expect(await idsFor(engine)).toContain(NEAR_MAN);
    });

    it('shows an incognito person only to a viewer they liked', async () => {
      const store = new SwipeStore(dataSource);
      const engine = engineWith(new FakeResolver(), new SwipeLikesReader(store));
      await dataSource.query(
        `INSERT INTO dating_visibility (user_id, incognito) VALUES ($1, true)`,
        [OLD_MAN],
      );
      expect(await idsFor(engine)).not.toContain(OLD_MAN);

      await dataSource.query(
        `INSERT INTO dating_swipes (actor_id, target_id, action) VALUES ($1, $2, 'like')`,
        [OLD_MAN, VIEWER],
      );
      expect(await idsFor(engine)).toContain(OLD_MAN);

      await dataSource.query(`DELETE FROM dating_swipes WHERE actor_id = $1`, [OLD_MAN]);
      await dataSource.query(`DELETE FROM dating_visibility WHERE user_id = $1`, [OLD_MAN]);
    });

    it('refuses what the CHECKs refuse: an end before the start, a status with no snooze', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO dating_visibility (user_id, snoozed_at, snooze_until)
           VALUES ($1, now(), now() - interval '1 hour')`,
          [FAR_MAN],
        ),
      ).rejects.toThrow(/dating_visibility_until_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO dating_visibility (user_id, snooze_status_key) VALUES ($1, 'away')`,
          [FAR_MAN],
        ),
      ).rejects.toThrow(/dating_visibility_status_check/u);
    });
  });

  /* ------------------------------------------------------- the documents */

  describe('what the index holds', () => {
    it('indexes a dater with public answers under their own leaves, deletes Date Mode off, hides the snoozed', async () => {
      const documents = await contributor.load([NEAR_MAN, OFF_MAN, SNOOZED_MAN, PRIVATE_MAN]);
      expect(documents[0]).toMatchObject({
        id: NEAR_MAN,
        searchable: true,
        verified: true,
        region: 'GB',
        location: { lat: CAMDEN.lat, lon: CAMDEN.lon },
      });
      expect(documents[0]?.attributes.terms).toMatchObject({
        gender: ['man'],
        seeking: ['woman'],
        languages: ['en', 'fr'],
        interests: ['hiking'],
        drinking: ['never'],
        ethnicity: ['x'],
      });
      expect(documents[0]?.attributes.number).toMatchObject({ height: 180 });
      expect(documents[1]).toBeNull();
      expect(documents[2]?.searchable).toBe(false);
      // A hidden answer never reaches the document.
      expect(documents[3]?.attributes.terms).not.toHaveProperty('drinking');
    });
  });

  /* ------------------------------------------------ hard filters and combos */

  describe('filter combinations on OpenSearch', () => {
    it('with no preferences: within the default radius, the viewer’s seeking, and both mutual-fit clauses', async () => {
      const engine = engineWith(new FakeResolver());
      const ids = await idsFor(engine);
      // In: the near men who seek women and admit a 30-year-old.
      expect(ids.toSorted()).toEqual([NEAR_MAN, OLD_MAN, PRIVATE_MAN, BIRTHDAY_MAN].toSorted());
      // Out: the viewer, Edinburgh (530 km), a woman, the picky (35+), the narrow
      // (nonbinary only), Date Mode off, the snoozed.
      for (const id of [VIEWER, FAR_MAN, WOMAN, PICKY_MAN, NARROW_MAN, OFF_MAN, SNOOZED_MAN]) {
        expect(ids).not.toContain(id);
      }
    });

    it('distance widens the map; age is exact at the birthday; verified, languages and interests narrow', async () => {
      const engine = engineWith(new FakeResolver());
      await preferences.saveBasic(VIEWER, {
        ageMin: null,
        ageMax: null,
        distanceKm: 1_000,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      });
      expect(await idsFor(engine)).toContain(FAR_MAN);

      await preferences.saveBasic(VIEWER, {
        ageMin: 25,
        ageMax: 34,
        distanceKm: 1_000,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      });
      let ids = await idsFor(engine);
      expect(ids).toContain(BIRTHDAY_MAN); // 34 today
      expect(ids).not.toContain(OLD_MAN); // 45
      const tomorrow = await engine.page(actor, {
        limit: 50,
        now: new Date('2026-09-18T12:00:00.000Z'),
      });
      expect(tomorrow.items.map((item) => item.userId)).not.toContain(BIRTHDAY_MAN); // 35 tomorrow

      await preferences.saveBasic(VIEWER, {
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: true,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      });
      expect(await idsFor(engine)).toEqual([NEAR_MAN]);

      await preferences.saveBasic(VIEWER, {
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: false,
        languages: ['de'],
        similarInterests: false,
        showOthersWhenExhausted: false,
      });
      expect(await idsFor(engine)).toEqual([OLD_MAN]);

      await preferences.saveBasic(VIEWER, {
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: false,
        languages: [],
        similarInterests: true,
        showOthersWhenExhausted: false,
      });
      ids = await idsFor(engine);
      expect(ids).toEqual([NEAR_MAN]); // hiking; Far shares jazz but is 530 km away
    });

    it('a premium select, a premium range and the ethnicity filter apply when held, and a hidden answer cannot be matched', async () => {
      const engine = engineWith(new FakeResolver());
      await preferences.saveAdvanced(VIEWER, { drinking: ['never'] });
      // Near answered publicly, Private hid the same answer.
      expect(await idsFor(engine)).toEqual([NEAR_MAN]);

      await preferences.saveAdvanced(VIEWER, { height: { min: 175 } });
      expect(await idsFor(engine)).toEqual([NEAR_MAN]);
      await preferences.saveAdvanced(VIEWER, { height: { max: 175 } });
      expect(await idsFor(engine)).toEqual([OLD_MAN]);

      await preferences.saveAdvanced(VIEWER, { ethnicity: ['y'] });
      expect(await idsFor(engine)).toEqual([]);
      await preferences.saveAdvanced(VIEWER, { ethnicity: ['x'], drinking: ['never', 'often'] });
      expect(await idsFor(engine)).toEqual([NEAR_MAN]);
    });

    it('drops the premium and ethnicity filters, not the page, when the viewer no longer holds them', async () => {
      await preferences.saveAdvanced(VIEWER, { drinking: ['never'], ethnicity: ['x'] });
      const denied = new FakeResolver();
      denied.deny('filters.advanced');
      denied.deny('filters.ethnicity', 'geo');
      const ids = await idsFor(engineWith(denied));
      expect(ids.toSorted()).toEqual([NEAR_MAN, OLD_MAN, PRIVATE_MAN, BIRTHDAY_MAN].toSorted());
    });

    it('a block placed after the page was cached takes effect on the next read', async () => {
      const engine = engineWith(new FakeResolver());
      expect(await idsFor(engine)).toContain(NEAR_MAN);
      social.blocked = [NEAR_MAN];
      expect(await idsFor(engine)).not.toContain(NEAR_MAN);
    });
  });

  /* ------------------------------------------------------------- relaxation */

  describe('show others if I run out', () => {
    it('appends people outside the filters, marked relaxed, after the strict pool', async () => {
      const engine = engineWith(new FakeResolver());
      await preferences.saveBasic(VIEWER, {
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: true,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: true,
      });
      const page = await engine.page(actor, { limit: 50, now: NOW });
      expect(page.items[0]).toMatchObject({ userId: NEAR_MAN, relaxed: false });
      const relaxed = page.items.slice(1);
      expect(relaxed.every((item) => item.relaxed)).toBe(true);
      expect(relaxed.map((item) => item.userId).toSorted()).toEqual(
        [OLD_MAN, PRIVATE_MAN, BIRTHDAY_MAN].toSorted(),
      );
      // Still never: the hard layer holds.
      for (const id of [WOMAN, PICKY_MAN, NARROW_MAN, OFF_MAN, SNOOZED_MAN, FAR_MAN]) {
        expect(page.items.map((item) => item.userId)).not.toContain(id);
      }
    });
  });

  /* ------------------------------------------------------ ranking and paging */

  describe('ranking determinism', () => {
    it('the same day gives the same order with the cache flushed; priority comes first under the shipped weights', async () => {
      priority.denied.clear();
      // Everybody but Old is denied `fast_track`: Old is the one Premium+ candidate.
      const holders = new Set([OLD_MAN]);
      priority.can = async (context, key) =>
        key === 'fast_track' && !holders.has(context.userId ?? '')
          ? { allowed: false, reason: 'plan' }
          : { allowed: true };
      await reindexAll();

      const engine = engineWith(new FakeResolver());
      const first = await idsFor(engine);
      expect(first[0]).toBe(OLD_MAN);

      await redis.flushdb();
      expect(await idsFor(engine)).toEqual(first);

      // A different day may reorder the tied tail, never the priority head.
      const otherDay = await engine.page(actor, {
        limit: 50,
        now: new Date('2026-09-20T12:00:00.000Z'),
      });
      expect(otherDay.items[0]?.userId).toBe(OLD_MAN);
      expect(otherDay.items.map((item) => item.userId).toSorted()).toEqual(first.toSorted());
    });

    it('a weight change reorders, and the cursor pages the identical sequence', async () => {
      weights.current = { ...DEFAULT_DATING_WEIGHTS, proximity: 1, verified: 0 };
      const engine = engineWith(new FakeResolver());
      const whole = await idsFor(engine);
      // Nearest first now: every candidate here is in Camden at the same
      // distance, so proximity ties and the seeded order decides — but a
      // verified weight would put Near first.
      weights.current = { ...DEFAULT_DATING_WEIGHTS, verified: 5 };
      await redis.flushdb();
      expect((await idsFor(engine))[0]).toBe(NEAR_MAN);

      weights.current = { ...DEFAULT_DATING_WEIGHTS, proximity: 1, verified: 0 };
      await redis.flushdb();
      const one = await engine.page(actor, { limit: 1, now: NOW });
      const cursor = decodeCursor(DatingCandidateCursorSchema, one.nextCursor);
      expect(cursor?.after).toBe(whole[0]);
      const rest = await engine.page(actor, {
        limit: 50,
        cursor: one.nextCursor ?? undefined,
        now: NOW,
      });
      expect([...one.items, ...rest.items].map((item) => item.userId)).toEqual(whole);
      expect(rest.nextCursor).toBeNull();
    });
  });

  /* --------------------------------- the real matrix and the real geo rule */

  describe('premium deny for Free, and the ethnicity market rule', () => {
    function realResolver(geo: GeoEligibilityRegistry): EntitlementResolver {
      const log = new StepLog();
      const matrix = new EntitlementMatrixService(
        dataSource.getRepository(Plan),
        dataSource.getRepository(PlanEntitlementRow),
        dataSource.getRepository(UserSubscriptionRow),
        redis,
        new FakeConfigStore() as never,
      );
      return new EntitlementResolver(
        new FakeFlags(log) as never,
        geo as never,
        new FakeModes(log) as never,
        matrix,
        new FakeRbac(log) as never,
        new FakeQuotas(log) as never,
      );
    }

    it('an empty matrix denies the advanced route’s key with reason "plan", and the engine degrades', async () => {
      const resolver = realResolver(new GeoEligibilityRegistry());
      const decision = await resolver.can(actor.entitlement, 'filters.advanced', {
        consume: false,
      });
      expect(decision).toMatchObject({ allowed: false, reason: 'plan' });

      const filters = new DatingFiltersService(preferences, fieldService, profiles, resolver, {
        preferencesUpdated: async () => {},
      } as never);
      await expect(filters.saveAdvanced(actor, { ethnicity: ['x'] })).rejects.toMatchObject({
        reason: 'capability',
        details: { featureKey: 'filters.ethnicity', reason: 'plan' },
      });
      expect(await engineWith(resolver).access(actor)).toEqual({
        advanced: false,
        ethnicity: false,
      });
    });

    it('one allow row for US and CA confines the ethnicity key: inside, outside, and with no country', async () => {
      await dataSource.query(
        `INSERT INTO eligibility_rules (feature_keys, countries, effect, enabled) VALUES ('{filters.ethnicity}', '{US,CA}', 'allow', true)`,
      );
      const free: { id: string }[] = await dataSource.query(
        `SELECT id FROM plans WHERE slug = 'free'`,
      );
      await dataSource.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json) VALUES ($1, 'filters.ethnicity', 'true'::jsonb)`,
        [free[0]!.id],
      );
      const geo = new GeoEligibilityRegistry();
      new EligibilityHook(
        geo,
        new EligibilityService(
          dataSource.getRepository(EligibilityRuleRow),
          dataSource,
          redis,
          new AuditService(dataSource),
        ),
      ).onModuleInit();
      const resolver = realResolver(geo);
      const probe = (country: string | undefined) =>
        resolver.can(
          { userId: VIEWER, audience: 'consumer', ...(country === undefined ? {} : { country }) },
          'filters.ethnicity',
          { consume: false },
        );

      expect(await probe('US')).toMatchObject({ allowed: true });
      expect(await probe('CA')).toMatchObject({ allowed: true });
      expect(await probe('GB')).toMatchObject({ allowed: false, reason: 'geo' });
      expect(await probe(undefined)).toMatchObject({ allowed: false, reason: 'geo' });
    });
  });

  /* ------------------------------------------------------------- erasure */

  describe('erasure', () => {
    it('removes the preferences row and exports it before', async () => {
      await preferences.saveBasic(VIEWER, {
        ageMin: 20,
        ageMax: 40,
        distanceKm: 10,
        verifiedOnly: false,
        languages: ['en'],
        similarInterests: false,
        showOthersWhenExhausted: false,
      });
      const registry = new DataRightsRegistry();
      // This suite has no Cassandra; the swipe history's erasure is proved in
      // `dating-swipes.integration.test.ts` against the real keyspace.
      const noHistory = {
        for: () => ({
          rows: async () => [],
          execute: async () => ({ rows: [] }),
          batch: async () => ({ rows: [] }),
        }),
      };
      new DatingDataRightsContributor(
        dataSource,
        noHistory as never,
        registry,
        new SwipeStore(dataSource),
        new SwipeLogService(noHistory as never),
        new MatchStore(dataSource),
        new InstantMatchStore(dataSource),
        new DatingConsumablesStore(dataSource),
        new DateShareStore(dataSource),
        new DatingVisibilityStore(dataSource),
      ).onModuleInit();

      const exported = await registry.exportAll(VIEWER);
      expect(JSON.stringify(exported)).toContain('"ageMin":20');
      const results = await registry.eraseAll(VIEWER);
      expect(JSON.stringify(results)).toContain('"dating_preferences":1');
      expect((await preferences.find(VIEWER)).basic.ageMin).toBeNull();
    });
  });
});
