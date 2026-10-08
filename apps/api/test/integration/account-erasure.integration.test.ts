/* oxlint-disable no-await-in-loop -- the table sweep queries one table at a
   time against a single connection; a `Promise.all` would only make a failure
   harder to attribute to a table. */
/**
 * The `AUTH-6` acceptance criterion, against real stores: **erasure removes
 * rows in every store**.
 *
 * PDD §15 says "28-day soft delete then hard erasure across Postgres,
 * Cassandra, search and object store", and all four are real here — a
 * PostgreSQL with the identity schema, a Cassandra with the activity trail and
 * the delivery log, an OpenSearch index holding the account's document, and a
 * MinIO bucket holding its objects. Nothing in this file is faked except the
 * queue, because "did the row disappear" is precisely the claim a mock cannot
 * settle.
 *
 * It also covers the two things around the erasure that only real stores prove:
 *
 *  - **the sweep reads `restore_until`**, so an account inside its window is
 *    left alone and one past it is not;
 *  - **the receipt survives**, because `admin_audit` is append-only by database
 *    trigger and is the one thing about the account that is meant to.
 *
 * The export is here too, and for the same reason: the acceptance criterion
 * says the job "produces valid JSON", and the JSON is only interesting once it
 * has been built from rows that actually exist across four stores.
 */

import { randomUUID } from 'node:crypto';

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { Client as CassandraClient } from 'cassandra-driver';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataExportManifestSchema } from '@jeiger/contracts';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { StorageService } from '../../src/infra/storage/storage.service.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateFeatureFlagsAndExperiments1789000100000 } from '../../src/migrations/1789000100000-CreateFeatureFlagsAndExperiments.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateProfileRecommendations1789007600000 } from '../../src/migrations/1789007600000-CreateProfileRecommendations.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { AccountHomeBrand1789011600000 } from '../../src/migrations/1789011600000-AccountHomeBrand.js';
import { CreateDeviceTokens1789002300000 } from '../../src/migrations/1789002300000-CreateDeviceTokens.js';
import { CreateRbacAndEligibility1789000600000 } from '../../src/migrations/1789000600000-CreateRbacAndEligibility.js';
import { CreateMfaAndDataRequests1789000500000 } from '../../src/migrations/1789000500000-CreateMfaAndDataRequests.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { DeviceTokenRow } from '../../src/modules/notification/devices/device-token.entity.js';
import { DeviceTokenService } from '../../src/modules/notification/devices/device-token.service.js';
import { DeviceTokenStore } from '../../src/modules/notification/devices/device-token.store.js';
import { InboxItemRow } from '../../src/modules/notification/entities/inbox-item.entity.js';
import { NotificationPreferenceRow } from '../../src/modules/notification/entities/notification-preference.entity.js';
import { NotificationDataRightsContributor } from '../../src/modules/notification/notification-data-rights.contributor.js';
import { Profile } from '../../src/modules/profile/entities/profile.entity.js';
import { ProfileDataRightsContributor } from '../../src/modules/profile/profile-data-rights.contributor.js';
import { ProfileRecommendationStore } from '../../src/modules/profile/recommend/profile-recommendation.store.js';
import { AccountExportService } from '../../src/modules/identity/account/account-export.service.js';
import { DataRequestService } from '../../src/modules/identity/account/data-request.service.js';
import { DeletionService } from '../../src/modules/identity/account/deletion.service.js';
import { ErasureService } from '../../src/modules/identity/account/erasure.service.js';
import { ActivityTrailService } from '../../src/modules/identity/activity/activity-trail.service.js';
import { BlindIndex } from '../../src/modules/identity/crypto/blind-index.js';
import { KeyMaterial } from '../../src/modules/identity/crypto/key-material.js';
import { PasswordHasher } from '../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher } from '../../src/modules/identity/crypto/pii-cipher.js';
import { RequestFingerprint } from '../../src/modules/identity/crypto/request-fingerprint.js';
import { DataRequest } from '../../src/modules/identity/entities/data-request.entity.js';
import { RefreshToken } from '../../src/modules/identity/entities/refresh-token.entity.js';
import { UserCredential } from '../../src/modules/identity/entities/user-credential.entity.js';
import { UserDevice } from '../../src/modules/identity/entities/user-device.entity.js';
import { UserPasskey } from '../../src/modules/identity/entities/user-passkey.entity.js';
import { UserRecoveryCode } from '../../src/modules/identity/entities/user-recovery-code.entity.js';
import { UserSession } from '../../src/modules/identity/entities/user-session.entity.js';
import { UserIdentity } from '../../src/modules/identity/entities/user-identity.entity.js';
import { UserToken } from '../../src/modules/identity/entities/user-token.entity.js';
import { UserTotp } from '../../src/modules/identity/entities/user-totp.entity.js';
import { User } from '../../src/modules/identity/entities/user.entity.js';
import { USER_OBJECT_PREFIX } from '../../src/modules/identity/identity.constants.js';
import { PasskeyService } from '../../src/modules/identity/mfa/passkey.service.js';
import { RecoveryCodesService } from '../../src/modules/identity/mfa/recovery-codes.service.js';
import { TotpService } from '../../src/modules/identity/mfa/totp.service.js';
import { IdentityLinkStore } from '../../src/modules/identity/oauth/identity-link.store.js';
import { RevocationCache } from '../../src/modules/identity/session/revocation-cache.js';
import { SessionService } from '../../src/modules/identity/session/session.service.js';
import { SingleUseTokenService } from '../../src/modules/identity/tokens/single-use-token.service.js';
import { UserStore } from '../../src/modules/identity/user-store.service.js';
import { EnvService } from '../../src/env/env.service.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';

const EMAIL = 'erasure.subject@example.com';
const PHONE = '+14155559999';
const PASSWORD = 'correct horse battery staple';
const DAY = 24 * 60 * 60 * 1000;

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/** The env keys the real `StorageService` and `OpenSearchService` read. */
const realEnv = {
  get: (key: string) => {
    const value = process.env[key];
    if (value === undefined) throw new Error(`integration env has no ${key}`);
    return key === 'S3_FORCE_PATH_STYLE' ? value === 'true' : value;
  },
  optional: (key: string) => process.env[key],
  isProduction: false,
} as unknown as EnvService;

const context = () => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (Test)',
  deviceId: 'install-1',
  platform: 'web' as const,
  country: 'CA',
  locale: 'en',
});

/** `SELECT count(*)` for one user, as a number. */
async function countFor(dataSource: DataSource, table: string, userId: string): Promise<number> {
  const rows: { count: string }[] = await dataSource.query(
    `SELECT count(*)::text AS count FROM ${table} WHERE user_id = $1`,
    [userId],
  );
  return Number(rows[0]?.count ?? '0');
}

describe('account erasure across every store (AUTH-6)', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let cassandra: CassandraClient;
  let search: OpenSearchClient;
  let s3: S3Client;
  let keys: KeyMaterial;
  let storage: StorageService;
  let peopleIndex: string;

  /** The `core` keyspace client the two services share. */
  const keyspaceClient = () => ({
    for: () => ({
      execute: (cql: string, params: readonly unknown[] = []) =>
        cassandra.execute(cql, [...params], { prepare: true }),
      rows: async (cql: string, params: readonly unknown[] = []) =>
        (await cassandra.execute(cql, [...params], { prepare: true })).rows,
      firstRow: async (cql: string, params: readonly unknown[] = []) =>
        (await cassandra.execute(cql, [...params], { prepare: true })).rows[0],
    }),
  });

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();

    redis = new Redis(process.env['REDIS_URL'] ?? '');

    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace: process.env['CASSANDRA_KEYSPACE_CORE'] ?? '',
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();
    // The real migrations, not a hand-written `CREATE TABLE`: this suite has to
    // erase the tables the application actually creates, and a copy in a test
    // file is a copy that can drift from the one in production.
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_CORE'] ?? '',
      cqlMigrationsFor('core'),
    );

    search = new OpenSearchClient({
      node: process.env['OPENSEARCH_URL'] ?? '',
      auth: {
        username: process.env['OPENSEARCH_USERNAME'] ?? '',
        password: process.env['OPENSEARCH_PASSWORD'] ?? '',
      },
    });
    peopleIndex = `${process.env['OPENSEARCH_INDEX_PREFIX'] ?? ''}_people_index`;

    storage = new StorageService(realEnv);
    s3 = storage.client;

    keys = new KeyMaterial(realEnv);
    await keys.onModuleInit();
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
    await cassandra.shutdown();
    await search.close();
    s3.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateFeatureFlagsAndExperiments1789000100000().up(runner);
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateMfaAndDataRequests1789000500000().up(runner);
      // P13 adds `user_sessions.impersonated_by`, which the entity now declares.
      await new CreateRbacAndEligibility1789000600000().up(runner);
      // P18 filled `profiles` in (PDD §5.2's remaining five columns, plus
      // privacy and Spotify), and its two child tables reference `locations`
      // and `profile_fields` — so the chain this suite builds now reaches geo
      // and taxonomy. The `Profile` entity declares those columns, so a suite
      // that stopped at P11's migration would fail on the first `findOne`.
      await runner.query('CREATE EXTENSION IF NOT EXISTS postgis');
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      // P30 gives `user_tokens` its payload columns, which the `UserToken`
      // entity now declares — a chain that stops short fails on the first
      // `issue()` with "column payload_encrypted does not exist".
      await new AddEmailChangeTokens1789002100000().up(runner);
      // TASK-107b · `users.home_brand_id`, which the `User` entity declares.
      await new AccountHomeBrand1789011600000().up(runner);
      /*
       * P34 registers a data-rights contributor for `device_tokens`, and this
       * suite asserts that an erasure **finishes**. So a chain missing this
       * migration does not skip the new rows — `ErasureService` raises
       * `ErasureIncompleteError: relation "device_tokens" does not exist` and
       * six tests fail, which is the registry's contract working: a module
       * whose table is absent is a module whose rows would have survived.
       *
       * That is also the reminder this comment exists to leave. Every module
       * that registers with `DataRightsRegistry` has to appear here, because
       * the registry is built from whatever the process instantiated — and the
       * failure is loud only as long as the contributor is registered.
       */
      await new CreateDeviceTokens1789002300000().up(runner);
      // P70 · `GEO-3`: the profile contributor erases a dater's Travel Mode
      // destination — the same lesson, the next table.
      await new CreateProfileTravel1789005100000().up(runner);
      // P87d · `PROF-6`: and the recommendation links, in all three roles.
      await new CreateProfileRecommendations1789007600000().up(runner);
    } finally {
      await runner.release();
    }
    await redis.flushdb();
  });

  const build = (config = new FakeConfig()) => {
    const cipher = new PiiCipher(keys);
    const blindIndex = new BlindIndex(keys);
    const fingerprint = new RequestFingerprint(keys);
    const users = new UserStore(dataSource.getRepository(User), cipher, blindIndex);

    const sessions = new SessionService(
      dataSource.getRepository(UserSession),
      dataSource.getRepository(RefreshToken),
      dataSource.getRepository(UserDevice),
      dataSource,
      config as never,
      fingerprint,
      new RevocationCache(redis),
    );

    const activity = new ActivityTrailService(keyspaceClient() as never, config as never);
    const queue = { add: vi.fn(async () => ({})) };

    // The **real** contributors, registered the way their own modules register
    // them. The point of the registry is that `identity` erases the notification
    // engine's tables without knowing they exist; a suite that registered a fake
    // would prove the fan-out ran and not that it removed anything.
    const registry = new DataRightsRegistry();
    const deviceStore = new DeviceTokenStore(dataSource.getRepository(DeviceTokenRow));
    new NotificationDataRightsContributor(
      dataSource.getRepository(InboxItemRow),
      dataSource.getRepository(NotificationPreferenceRow),
      keyspaceClient() as never,
      new DeviceTokenService(deviceStore),
      deviceStore,
      registry,
    ).onModuleInit();
    // P18 widened this contributor to three tables, so it takes the
    // `DataSource` rather than one repository — which is what lets it delete the
    // children before the parent. P87d added a fifth table with a store of its
    // own (`PROF-6`'s links), so it takes that as well.
    new ProfileDataRightsContributor(
      dataSource,
      registry,
      new ProfileRecommendationStore(dataSource),
    ).onModuleInit();

    const totp = new TotpService(dataSource.getRepository(UserTotp), cipher);
    const passkeys = new PasskeyService(
      dataSource.getRepository(UserPasskey),
      {} as never,
      {} as never,
    );
    const recoveryCodes = new RecoveryCodesService(
      dataSource.getRepository(UserRecoveryCode),
      dataSource,
    );

    const requests = new DataRequestService(
      dataSource.getRepository(DataRequest),
      queue as never,
      storage,
      cipher,
      blindIndex,
      fingerprint,
      config as never,
    );

    const deletion = new DeletionService(
      dataSource.getRepository(User),
      dataSource.getRepository(UserCredential),
      dataSource.getRepository(DataRequest),
      dataSource,
      new PasswordHasher(config as never),
      sessions,
      new SingleUseTokenService(dataSource.getRepository(UserToken), config as never, cipher),
      { sendDeletionScheduled: async () => {} } as never,
      activity,
      fingerprint,
      queue as never,
      config as never,
    );

    const erasure = new ErasureService(
      dataSource,
      storage,
      { client: search } as never,
      keyspaceClient() as never,
      registry,
      new AuditService(dataSource),
      realEnv,
    );

    const exports = new AccountExportService(
      dataSource.getRepository(User),
      dataSource.getRepository(UserCredential),
      dataSource.getRepository(UserDevice),
      dataSource.getRepository(UserSession),
      dataSource.getRepository(DataRequest),
      users,
      totp,
      passkeys,
      recoveryCodes,
      new IdentityLinkStore(dataSource.getRepository(UserIdentity), blindIndex),
      activity,
      registry,
      storage,
    );

    return { users, sessions, activity, registry, deletion, erasure, exports, requests, queue };
  };

  /**
   * An account with something in all four stores.
   *
   * Deliberately more than the minimum: a passkey, a TOTP secret, recovery
   * codes, a session, a device, a data request, an activity line, a search
   * document and two objects. Erasure has to remove *all* of it, and a fixture
   * that only exercised `users` would pass whatever the cascade forgot.
   */
  const seed = async (wiring: ReturnType<typeof build>) => {
    const user = await wiring.users.create({
      email: EMAIL,
      phone: PHONE,
      displayName: 'Erasure Subject',
      country: 'CA',
      locale: 'en-CA',
      userType: 'consumer',
      emailVerified: true,
      phoneVerified: true,
    });

    await dataSource.getRepository(UserCredential).save({
      userId: user.id,
      passwordHash: await new PasswordHasher(new FakeConfig() as never).hash(PASSWORD),
    });
    await wiring.sessions.open(user.id, context());

    await dataSource.getRepository(UserTotp).save({
      userId: user.id,
      secretEncrypted: new PiiCipher(keys).encrypt('user_totp.secret', 'A'.repeat(32)),
      confirmedAt: new Date(),
      expiresAt: new Date(Date.now() + DAY),
      lastUsedCounter: null,
    });
    await dataSource.getRepository(UserPasskey).save({
      userId: user.id,
      credentialId: `credential-${user.id}`,
      publicKey: Buffer.from('cose'),
      signCount: '0',
      aaguid: null,
      deviceType: 'multi_device',
      backedUp: true,
      attachment: 'platform',
      transports: [],
      label: 'This device',
    });
    await new RecoveryCodesService(
      dataSource.getRepository(UserRecoveryCode),
      dataSource,
    ).regenerate(user.id);
    // An `erasure` row rather than an `export` one: the export cooldown counts
    // from the last export *request*, so seeding one would make every later
    // `requestExport` in this file a 429 — which is the rule working, not a
    // fixture worth having.
    await dataSource
      .getRepository(DataRequest)
      .save({ userId: user.id, kind: 'erasure', status: 'completed' });

    await wiring.activity.record({ userId: user.id, action: 'login', context: context() });

    // The delivery log, written the way the notification engine writes it —
    // `recipient_key` is the user id for anyone who has an account.
    await cassandra.execute(
      `INSERT INTO notification_log (recipient_key, sent_at, notification_id, template_key, channel, outcome)
       VALUES (?, ?, uuid(), 'account.registration', 'email', 'sent')`,
      [user.id, new Date()],
      { prepare: true },
    );

    // The notification engine's and the profile module's own rows, so the
    // registry fan-out has something to remove. Neither table has a foreign key
    // that would take them with the account.
    await dataSource.getRepository(NotificationPreferenceRow).save({
      userId: user.id,
      category: 'account',
      email: true,
      sms: false,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });
    await dataSource.getRepository(InboxItemRow).save({
      userId: user.id,
      templateKey: 'account.registration',
      category: 'account',
      title: 'Welcome',
      body: 'Your account is ready.',
      linkWeb: null,
      linkApp: null,
      notificationId: randomUUID(),
      readAt: null,
    });
    await dataSource
      .getRepository(Profile)
      .save({ userId: user.id, datingEnabled: false, datingChangedAt: null });

    await search.index({
      index: peopleIndex,
      id: user.id,
      body: { user_id: user.id, display_name: 'Erasure Subject' },
      refresh: true,
    });

    await storage.putObject(
      'private',
      `${USER_OBJECT_PREFIX}/${user.id}/photos/one.jpg`,
      Buffer.from('private bytes'),
      'image/jpeg',
    );
    await storage.putObject(
      'public',
      `${USER_OBJECT_PREFIX}/${user.id}/avatar.jpg`,
      Buffer.from('public bytes'),
      'image/jpeg',
    );

    return user;
  };

  it('removes the account from PostgreSQL, Cassandra, OpenSearch and object storage', async () => {
    const wiring = build();
    const user = await seed(wiring);

    // Everything is there before, so a passing assertion below is a deletion
    // rather than an empty fixture.
    expect(await countFor(dataSource, 'user_sessions', user.id)).toBe(1);
    expect(await countFor(dataSource, 'user_passkeys', user.id)).toBe(1);
    expect(await countFor(dataSource, 'inbox_items', user.id)).toBe(1);
    expect(await storage.listPrefix('private', `${USER_OBJECT_PREFIX}/${user.id}/`)).toHaveLength(
      1,
    );

    const receipt = await wiring.erasure.eraseUser(user.id);

    /* PostgreSQL — the row and everything that cascades from it. */
    for (const table of [
      'users',
      'user_credentials',
      'user_sessions',
      'user_devices',
      'user_tokens',
      'user_totp',
      'user_passkeys',
      'user_recovery_codes',
      'data_requests',
      // Cleared by the notification and profile contributors, not by a cascade:
      // `inbox_items` and `notification_preferences` have no foreign key to
      // `users`, and `profiles` is deleted explicitly because the `users` row
      // goes last.
      'inbox_items',
      'notification_preferences',
      'profiles',
    ]) {
      const column = table === 'users' ? 'id' : 'user_id';
      const rows: { count: string }[] = await dataSource.query(
        `SELECT count(*)::text AS count FROM ${table} WHERE ${column} = $1`,
        [user.id],
      );
      expect(Number(rows[0]?.count ?? '0'), table).toBe(0);
    }

    /* Cassandra — this module's partition, and the notification engine's. */
    const trail = await cassandra.execute(
      'SELECT count(*) AS total FROM user_audit_trail WHERE user_id = ?',
      [user.id],
      { prepare: true },
    );
    expect(Number(trail.rows[0]?.get('total') ?? 0)).toBe(0);

    const log = await cassandra.execute(
      'SELECT count(*) AS total FROM notification_log WHERE recipient_key = ?',
      [user.id],
      { prepare: true },
    );
    expect(Number(log.rows[0]?.get('total') ?? 0)).toBe(0);

    /* OpenSearch — the account's document. */
    const found = await search.search({
      index: peopleIndex,
      body: { query: { ids: { values: [user.id] } } },
    });
    expect((found.body.hits.total as { value: number }).value).toBe(0);

    /* Object storage — both buckets, under the account's prefix. */
    expect(await storage.listPrefix('private', `${USER_OBJECT_PREFIX}/${user.id}/`)).toEqual([]);
    expect(await storage.listPrefix('public', `${USER_OBJECT_PREFIX}/${user.id}/`)).toEqual([]);
    await expect(
      s3.send(
        new GetObjectCommand({
          Bucket: storage.bucketFor('private'),
          Key: `${USER_OBJECT_PREFIX}/${user.id}/photos/one.jpg`,
        }),
      ),
    ).rejects.toMatchObject({ name: 'NoSuchKey' });

    expect(receipt.failures).toEqual([]);
  }, 60_000);

  it('leaves exactly one append-only receipt, and nothing else about the account', async () => {
    const wiring = build();
    const user = await seed(wiring);
    await wiring.erasure.eraseUser(user.id);

    const audit: {
      action: string;
      entity_id: string;
      after_json: unknown;
      actor_id: string | null;
    }[] = await dataSource.query('SELECT action, entity_id, after_json, actor_id FROM admin_audit');

    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe('user.erase');
    expect(audit[0]?.entity_id).toBe(user.id);
    // A system-originated mutation, not attributed to an administrator.
    expect(audit[0]?.actor_id).toBeNull();
    // Counts and an id: enough to answer "was this account erased", and nothing
    // that would make the receipt itself a copy of what was erased.
    expect(JSON.stringify(audit[0]?.after_json)).not.toContain(EMAIL);
    expect(JSON.stringify(audit[0]?.after_json)).not.toContain(PHONE);

    // And the trigger holds: "prove you erased me" is a right too.
    await expect(dataSource.query(`UPDATE admin_audit SET action = 'tampered'`)).rejects.toThrow();
  }, 60_000);

  it('is idempotent, so a redelivered job finishes rather than failing', async () => {
    const wiring = build();
    const user = await seed(wiring);

    await wiring.erasure.eraseUser(user.id);
    // BullMQ redelivers a job whose worker died mid-run.
    const second = await wiring.erasure.eraseUser(user.id);
    expect(second.removed['postgres_users']).toBe(0);
    expect(second.failures).toEqual([]);
  }, 60_000);

  it('erases only the account it was asked about', async () => {
    const wiring = build();
    const victim = await seed(wiring);
    const bystander = await wiring.users.create({
      email: 'bystander@example.com',
      displayName: null,
      country: null,
      locale: null,
      userType: 'consumer',
    });
    await search.index({
      index: peopleIndex,
      id: bystander.id,
      body: { user_id: bystander.id },
      refresh: true,
    });
    await storage.putObject(
      'private',
      `${USER_OBJECT_PREFIX}/${bystander.id}/photos/one.jpg`,
      Buffer.from('bytes'),
      'image/jpeg',
    );

    await wiring.erasure.eraseUser(victim.id);

    expect(await wiring.users.findById(bystander.id)).not.toBeNull();
    const stillIndexed = await search.search({
      index: peopleIndex,
      body: { query: { ids: { values: [bystander.id] } } },
    });
    expect((stillIndexed.body.hits.total as { value: number }).value).toBe(1);
    expect(
      await storage.listPrefix('private', `${USER_OBJECT_PREFIX}/${bystander.id}/`),
    ).toHaveLength(1);
  }, 60_000);

  it('sweeps an account past its window and leaves one inside it alone', async () => {
    const wiring = build();
    const due = await seed(wiring);
    const waiting = await wiring.users.create({
      email: 'waiting@example.com',
      displayName: null,
      country: null,
      locale: null,
      userType: 'consumer',
    });

    await dataSource.getRepository(User).update(
      { id: due.id },
      {
        status: 'deleted',
        deletedAt: new Date(Date.now() - 40 * DAY),
        restoreUntil: new Date(Date.now() - DAY),
      },
    );
    await dataSource.getRepository(User).update(
      { id: waiting.id },
      {
        status: 'deleted',
        deletedAt: new Date(),
        restoreUntil: new Date(Date.now() + 20 * DAY),
      },
    );

    // `restore_until`, never the config row: an account keeps the deadline it
    // was promised even if an operator later shortens the window.
    expect(await wiring.erasure.findErasable(100)).toEqual([due.id]);
  }, 60_000);

  it('runs a deletion end to end: window, sessions, then the sweep', async () => {
    const wiring = build();
    const user = await seed(wiring);

    const scheduled = await wiring.deletion.requestDeletion(
      (await wiring.users.findById(user.id)) as User,
      PASSWORD,
      'no longer needed',
      context(),
    );

    // Signed out everywhere, including the device that asked.
    expect(scheduled.sessionsRevoked).toBeGreaterThan(0);
    expect(await wiring.sessions.listActive(user.id)).toHaveLength(0);
    expect(await wiring.erasure.findErasable(100)).toEqual([]);

    // Waive the window; the sweep then picks it up.
    await wiring.deletion.requestImmediateErasure(
      (await wiring.users.findById(user.id)) as User,
      context(),
    );
    expect(await wiring.erasure.findErasable(100)).toEqual([user.id]);

    await wiring.erasure.eraseUser(user.id);
    expect(await wiring.users.findById(user.id)).toBeNull();
  }, 60_000);

  it('builds an export that satisfies its contract and holds no ciphertext', async () => {
    const wiring = build();
    const user = await seed(wiring);

    const request = await wiring.requests.requestExport(user.id, 'CA', context());
    const manifest = await wiring.exports.build(request.id, user.id);

    // The acceptance criterion: valid JSON, in the shape a recipient's tooling
    // reads — built from rows that exist across four real stores.
    expect(DataExportManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.account.email).toBe(EMAIL);
    expect(manifest.account.phone).toBe(PHONE);
    expect(manifest.security.totpEnabledAt).not.toBeNull();
    expect(manifest.security.passkeys).toHaveLength(1);
    expect(manifest.security.recoveryCodesRemaining).toBe(10);
    expect(manifest.activity.length).toBeGreaterThan(0);
    // The media manifest names the private object without inlining it.
    expect(manifest.media.map((entry) => entry.key)).toEqual([
      `${USER_OBJECT_PREFIX}/${user.id}/photos/one.jpg`,
    ]);

    const serialised = wiring.exports.serialise(manifest).toString('utf8');
    for (const secret of [
      'passwordHash',
      'code_hash',
      'secretEncrypted',
      `credential-${user.id}`,
    ]) {
      expect(serialised).not.toContain(secret);
    }
  }, 60_000);

  it('writes the export to the account’s own prefix, so an erasure takes it too', async () => {
    const wiring = build();
    const user = await seed(wiring);

    const request = await wiring.requests.requestExport(user.id, 'CA', context());
    const manifest = await wiring.exports.build(request.id, user.id);
    const key = `${USER_OBJECT_PREFIX}/${user.id}/exports/${request.id}.json`;
    await storage.putObject('private', key, wiring.exports.serialise(manifest), 'application/json');

    await wiring.erasure.eraseUser(user.id);

    // The erasure deletes by prefix and knows nothing about exports; putting the
    // file under `users/<id>/` is what makes that enough.
    await expect(
      s3.send(new GetObjectCommand({ Bucket: storage.bucketFor('private'), Key: key })),
    ).rejects.toMatchObject({ name: 'NoSuchKey' });
  }, 60_000);

  it('writes and reads an object through the same storage service the app uses', async () => {
    // `PutObject` is P12's first server-side write; a bucket that silently
    // rejected it would make every assertion above vacuous.
    const key = `${USER_OBJECT_PREFIX}/roundtrip/one.txt`;
    await storage.putObject('private', key, 'hello', 'text/plain');

    const stored = await s3.send(
      new GetObjectCommand({ Bucket: storage.bucketFor('private'), Key: key }),
    );
    expect(await stored.Body?.transformToString()).toBe('hello');

    expect(await storage.deletePrefix('private', `${USER_OBJECT_PREFIX}/roundtrip/`)).toBe(1);
    expect(await storage.listPrefix('private', `${USER_OBJECT_PREFIX}/roundtrip/`)).toEqual([]);
    // Idempotent: a prefix that is already empty deletes nothing and succeeds.
    expect(await storage.deletePrefix('private', `${USER_OBJECT_PREFIX}/roundtrip/`)).toBe(0);
  }, 60_000);
});
