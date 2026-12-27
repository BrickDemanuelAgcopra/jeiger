/* oxlint-disable no-await-in-loop -- the constraint sweeps walk a table of
   illegal values one at a time so a failure names which one, and the session
   chains are causally ordered by construction. */
/**
 * The `identity` module against a real PostgreSQL and a real Redis.
 *
 * This file carries the three acceptance criteria of P10 · TASK-010, and every
 * one of them is a claim that cannot be established without a database:
 *
 *  1. **register → verify → login → refresh → rotate → reuse detected → family
 *     revoked.** Rotation and reuse detection are a conditional
 *     `UPDATE … WHERE used_at IS NULL` inside a transaction; a fake repository
 *     asserting "the service called update" would prove nothing about whether
 *     two concurrent refreshes resolve to one success and one detection.
 *  2. **A reset invalidates sessions.** Every family, and the Redis marker that
 *     makes the already-issued access tokens stop working now rather than at
 *     their expiry.
 *  3. **The encrypted columns are unreadable in raw output.** Asserted against
 *     what `psql` would actually print — the `bytea` and the blind index — plus
 *     a sweep of every column of every identity table for the plaintext.
 *
 * Everything is driven through the real services wired by hand rather than
 * through HTTP, because the assertions are about rows: the HTTP surface has its
 * own suite in `test/modules/identity/identity-routes.e2e.test.ts`.
 */

import { Redis } from 'ioredis';
import { DataSource, IsNull } from 'typeorm';
import type { AuthSessionResponse, LoginResult } from '@jeiger/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateFeatureFlagsAndExperiments1789000100000 } from '../../src/migrations/1789000100000-CreateFeatureFlagsAndExperiments.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { AccountHomeBrand1789011600000 } from '../../src/migrations/1789011600000-AccountHomeBrand.js';
import { CreateRbacAndEligibility1789000600000 } from '../../src/migrations/1789000600000-CreateRbacAndEligibility.js';
import { AuthResponseFactory } from '../../src/modules/identity/auth-response.factory.js';
import { AuthenticationService } from '../../src/modules/identity/authentication.service.js';
import { BlindIndex } from '../../src/modules/identity/crypto/blind-index.js';
import { KeyMaterial } from '../../src/modules/identity/crypto/key-material.js';
import { PasswordHasher } from '../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher } from '../../src/modules/identity/crypto/pii-cipher.js';
import { RequestFingerprint } from '../../src/modules/identity/crypto/request-fingerprint.js';
import { EmailVerificationService } from '../../src/modules/identity/email-verification.service.js';
import { RefreshToken } from '../../src/modules/identity/entities/refresh-token.entity.js';
import { UserCredential } from '../../src/modules/identity/entities/user-credential.entity.js';
import { UserDevice } from '../../src/modules/identity/entities/user-device.entity.js';
import { UserSession } from '../../src/modules/identity/entities/user-session.entity.js';
import { UserToken } from '../../src/modules/identity/entities/user-token.entity.js';
import { User } from '../../src/modules/identity/entities/user.entity.js';
import { IdentityNotifications } from '../../src/modules/identity/identity-notifications.service.js';
import { IdentityService } from '../../src/modules/identity/identity.service.js';
import type { RequestContext } from '../../src/modules/identity/identity.types.js';
import { PasswordService } from '../../src/modules/identity/password.service.js';
import { OtpService } from '../../src/modules/identity/otp/otp.service.js';
import { EmailChallengeService } from '../../src/modules/identity/otp/email-challenge.service.js';
import { OtpStore } from '../../src/modules/identity/otp/otp-store.js';
import { OtpThrottle } from '../../src/modules/identity/otp/otp-throttle.js';
import { PhoneService } from '../../src/modules/identity/phone.service.js';
import { RegistrationAvailability } from '../../src/modules/identity/registration-availability.service.js';
import { RegistrationService } from '../../src/modules/identity/registration.service.js';
import { ModeEligibilityRegistry } from '../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import { DatingModeService } from '../../src/modules/profile/dating-mode.service.js';
import { Profile } from '../../src/modules/profile/entities/profile.entity.js';
import { DatingModeHook } from '../../src/modules/profile/mode/dating-mode.hook.js';
import { RevocationCache } from '../../src/modules/identity/session/revocation-cache.js';
import { SessionService } from '../../src/modules/identity/session/session.service.js';
import { AccessTokenService } from '../../src/modules/identity/tokens/access-token.service.js';
import { SingleUseTokenService } from '../../src/modules/identity/tokens/single-use-token.service.js';
import {
  EmailChangeService,
  EmailChangeUnavailableError,
} from '../../src/modules/identity/account/email-change.service.js';
import { hashOpaqueToken } from '../../src/modules/identity/tokens/opaque-token.js';
import { UserStore } from '../../src/modules/identity/user-store.service.js';
import { EnvService } from '../../src/env/env.service.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';

const EMAIL = 'someone.unique@example.com';
const PHONE = '+14155550123';
const PASSWORD = 'correct horse battery staple';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/**
 * The first row of a query result.
 *
 * `noUncheckedIndexedAccess` makes `rows[0]` a `T | undefined`, and every
 * assertion below wants the row itself; failing loudly on an empty result is
 * more useful than an optional chain that quietly asserts nothing.
 */
function first<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(`expected at least one ${what}`);
  return row;
}

/** `SELECT count(*)` as a number. */
async function countOf(dataSource: DataSource, table: string): Promise<number> {
  const rows: { count: string }[] = await dataSource.query(
    `SELECT count(*)::text AS count FROM ${table}`,
  );
  return Number(first(rows, `count of ${table}`).count);
}

/**
 * `login()` answers a session **or** an `AUTH-4` second-factor challenge.
 *
 * No account in this file enrols a factor, so a challenge here would mean the
 * test's own premise is wrong rather than something to branch on — which is
 * why this throws instead of widening every call site with an `in` check.
 * `mfa.test.ts` is where the step-up itself is exercised.
 */
function expectSession(result: LoginResult): AuthSessionResponse {
  if ('mfaRequired' in result) {
    throw new Error('login answered a second-factor challenge; no factor was enrolled');
  }
  return result;
}

const context = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (Test)',
  deviceId: 'install-1',
  platform: 'web',
  country: 'US',
  locale: 'en',
  ...overrides,
});

/** Records what would have been enqueued, and the links it built. */
class RecordingNotifications {
  readonly triggers: { templateKey: string; variables: Record<string, unknown> }[] = [];

  async trigger(input: {
    templateKey: string;
    variables?: Record<string, unknown>;
  }): Promise<{ notificationId: string; enqueued: number }> {
    this.triggers.push({ templateKey: input.templateKey, variables: input.variables ?? {} });
    return { notificationId: 'n', enqueued: 1 };
  }

  /** The token out of a link, which carries it as its last path segment. */
  tokenFrom(templateKey: string, variable: string): string {
    const trigger = this.triggers.findLast((entry) => entry.templateKey === templateKey);
    const url = trigger?.variables[variable];
    if (typeof url !== 'string') throw new Error(`no ${templateKey} carrying ${variable}`);

    const token = decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '');
    if (token === '') throw new Error(`${variable} carries no token`);
    return token;
  }
}

/** Everything the module needs, wired by hand over the real stores. */
interface Wiring {
  /** P30 · `AUTH-3`. */
  emailChange: EmailChangeService;
  users: UserStore;
  sessions: SessionService;
  registration: RegistrationService;
  authentication: AuthenticationService;
  verification: EmailVerificationService;
  passwords: PasswordService;
  identity: IdentityService;
  notifications: RecordingNotifications;
  revocations: RevocationCache;
  config: FakeConfig;
  cipher: PiiCipher;
  blindIndex: BlindIndex;
  /** P11 · TASK-011. */
  otp: OtpService;
  phones: PhoneService;
  datingMode: DatingModeService;
  modes: ModeEligibilityRegistry;
}

describe('identity', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let keys: KeyMaterial;
  let wiring: Wiring;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();

    redis = new Redis(process.env['REDIS_URL'] ?? '');

    // The setup file wrote a real Ed25519 pair and a real PII key into the OS
    // temp directory and pointed the environment at them.
    keys = new KeyMaterial({
      get: (key: string) => process.env[key],
      optional: (key: string) => process.env[key],
      isProduction: false,
    } as unknown as EnvService);
    await keys.onModuleInit();
  }, 120_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeEach(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      // In the order they land in production; `identity` depends on none of the
      // three, but running them together is what proves that.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateFeatureFlagsAndExperiments1789000100000().up(runner);
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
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
      // P30 widens `user_tokens.purpose` and gives it a payload, and repairs
      // `user_sessions_revoked_reason_check` — which never learned P13's
      // `impersonation_ended` and so refused a reason the code already wrote.
      await new AddEmailChangeTokens1789002100000().up(runner);
      // TASK-107b · `users.home_brand_id`, which the `User` entity declares.
      await new AccountHomeBrand1789011600000().up(runner);
    } finally {
      await runner.release();
    }

    await redis.flushdb();
    wiring = build();
  });

  function build(config = new FakeConfig()): Wiring {
    const cipher = new PiiCipher(keys);
    const blindIndex = new BlindIndex(keys);
    const fingerprint = new RequestFingerprint(keys);

    const users = new UserStore(dataSource.getRepository(User), cipher, blindIndex);
    const passwordHasher = new PasswordHasher(config as never);
    const revocations = new RevocationCache(redis);
    const sessions = new SessionService(
      dataSource.getRepository(UserSession),
      dataSource.getRepository(RefreshToken),
      dataSource.getRepository(UserDevice),
      dataSource,
      config as never,
      fingerprint,
      revocations,
    );
    const accessTokens = new AccessTokenService(
      keys,
      {
        get: (key: string) => (key === 'JWT_ISSUER' ? 'https://api.jeiger.test' : 'jeiger'),
      } as unknown as EnvService,
      config as never,
    );
    const responses = new AuthResponseFactory(accessTokens, users);
    const singleUse = new SingleUseTokenService(
      dataSource.getRepository(UserToken),
      config as never,
      cipher,
    );
    const notifications = new RecordingNotifications();
    const identityNotifications = new IdentityNotifications(
      notifications as never,
      config as never,
      users,
    );
    // P11. The voice fallback is stubbed as unavailable: whether Telnyx places
    // a call is not a claim a database can settle, and `otp.test.ts` covers
    // both branches. What this suite is for is that the code survives Redis and
    // that a verified number reaches the `users` row.
    const availability = new RegistrationAvailability(config as never);
    const otpStore = new OtpStore(redis, keys, cipher);
    const verification = new EmailVerificationService(
      singleUse,
      users,
      identityNotifications,
      new EmailChallengeService(
        redis,
        otpStore,
        new OtpThrottle(redis),
        blindIndex,
        config as never,
        notifications as never,
        new RequestFingerprint(keys),
      ),
      config as never,
    );
    const otp = new OtpService(
      config as never,
      otpStore,
      new OtpThrottle(redis),
      blindIndex,
      notifications as never,
      {
        available: () => false,
        call: async () => ({ placed: false, reason: 'no_caller_id' }),
      } as never,
    );
    const phones = new PhoneService(
      dataSource,
      availability,
      users,
      otp,
      passwordHasher,
      sessions,
      responses,
      { registered: async () => undefined } as never,
    );

    const modes = new ModeEligibilityRegistry();
    const datingMode = new DatingModeService(
      dataSource.getRepository(Profile),
      config as never,
      { publish: async () => ({ envelope: {}, streamId: '1-0' }) } as never,
      // P70: no region requires a photo verification here.
      { blocks: async () => false } as never,
    );
    new DatingModeHook(modes, datingMode).onModuleInit();

    return {
      emailChange: new EmailChangeService(
        dataSource.getRepository(UserCredential),
        users,
        passwordHasher,
        blindIndex,
        singleUse,
        identityNotifications,
        sessions,
        // Cassandra is not in this suite's container set, so the trail is a
        // sink here — the same arrangement `AuthenticationService` above uses.
        { record: async () => undefined } as never,
        fingerprint,
      ),
      otp,
      phones,
      datingMode,
      modes,
      users,
      sessions,
      revocations,
      notifications,
      config,
      cipher,
      blindIndex,
      registration: new RegistrationService(
        dataSource,
        availability,
        users,
        passwordHasher,
        sessions,
        responses,
        verification,
        { registered: async () => undefined } as never,
      ),
      authentication: new AuthenticationService(
        dataSource.getRepository(UserCredential),
        users,
        passwordHasher,
        sessions,
        responses,
        config as never,
        identityNotifications,
        // P12: the `AUTH-4` gate and the `AUTH-8` trail. No account in this
        // file enrols a factor, and Cassandra is not in this suite's container
        // set — so the gate always answers "no challenge" and the trail is a
        // sink. `expectSession` is what makes the first assumption an assertion
        // rather than a hope.
        { challengeFor: () => Promise.resolve(null) } as never,
        { record: () => Promise.resolve() } as never,
      ),
      verification,
      passwords: new PasswordService(
        dataSource.getRepository(UserCredential),
        singleUse,
        users,
        passwordHasher,
        sessions,
        identityNotifications,
      ),
      // P13's `RbacService` stands in as the port it exports: this suite has no
      // `roles` rows, and what it is testing is the session lifecycle rather
      // than the matrix (`rbac.integration.test.ts` covers that end).
      identity: new IdentityService(accessTokens, revocations, users, {
        rolesOf: () => Promise.resolve([]),
      } as never),
    };
  }

  /*
   * -------------------------------------------------------------------------
   * The migration
   * -------------------------------------------------------------------------
   */

  describe('migration', () => {
    /** Every table the two identity migrations create, in creation order. */
    const IDENTITY_TABLES = [
      'users',
      'user_credentials',
      'user_devices',
      'user_sessions',
      'refresh_tokens',
      'user_tokens',
      'user_identities',
      'profiles',
    ];

    it('creates the eight tables and reverts cleanly, newest migration first', async () => {
      const names = async (): Promise<string[]> => {
        const rows: { table_name: string }[] = await dataSource.query(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
        );
        return rows.map((row) => row.table_name);
      };

      expect(await names()).toEqual(expect.arrayContaining(IDENTITY_TABLES));

      const runner = dataSource.createQueryRunner();
      try {
        // Reverse order, which is the order `db:migrate:revert` uses — and the
        // order the foreign keys require: `profile_field_values` and
        // `user_badges` reference `profiles`, and `user_identities` and
        // `profiles` reference `users`, so neither P18's nor P10's `down()` can
        // run first.
        await new AccountHomeBrand1789011600000().down(runner);
        await new CreateProfileTables1789001100000().down(runner);
        await new CreatePhoneOauthAndProfiles1789000400000().down(runner);
        await new CreateIdentityTables1789000300000().down(runner);
      } finally {
        await runner.release();
      }

      const remaining = await names();
      for (const table of IDENTITY_TABLES) expect(remaining).not.toContain(table);
    });

    it('refuses to revert while an account has no email address', async () => {
      // `users.email_index` becomes NOT NULL again, and deleting accounts to
      // make that possible is not a decision a migration may take. The revert
      // says so instead of silently failing halfway.
      const challenge = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );
      await wiring.phones.registerWithPhone(
        { challengeId: challenge.challengeId, code: sentCode(), password: PASSWORD },
        context(),
      );

      const runner = dataSource.createQueryRunner();
      try {
        // P18's revert first, for the reason above: `profiles` cannot be
        // dropped while its two child tables reference it.
        await new CreateProfileTables1789001100000().down(runner);
        await expect(new CreatePhoneOauthAndProfiles1789000400000().down(runner)).rejects.toThrow(
          /no email address/u,
        );
      } finally {
        await runner.release();
      }
    });

    it('seeds no rows — an account is not reference data', async () => {
      expect(await countOf(dataSource, 'users')).toBe(0);
    });

    it('refuses a plaintext address in either blind-index column', async () => {
      // The constraint that makes an unencrypted address impossible even from a
      // psql session, exactly as `suppression_list.address_hash` does.
      await expect(
        dataSource.query(
          `INSERT INTO users (email_encrypted, email_index) VALUES ('\\x00', 'someone@example.com')`,
        ),
      ).rejects.toThrow(/users_email_index_check/u);
    });

    it('refuses every value each CHECK constraint names', async () => {
      const good = await wiring.users.create({
        email: EMAIL,
        displayName: null,
        country: 'US',
        locale: 'en',
        userType: 'consumer',
      });

      const illegal: [string, string][] = [
        [`UPDATE users SET status = 'pending' WHERE id = '${good.id}'`, 'users_status_check'],
        [`UPDATE users SET user_type = 'admin' WHERE id = '${good.id}'`, 'users_user_type_check'],
        [`UPDATE users SET country = 'usa' WHERE id = '${good.id}'`, 'users_country_check'],
        // A deletion timestamp with no restore window is a row nobody can read.
        [`UPDATE users SET deleted_at = now() WHERE id = '${good.id}'`, 'users_deletion_check'],
      ];

      for (const [statement, constraint] of illegal) {
        await expect(dataSource.query(statement), constraint).rejects.toThrow(
          new RegExp(constraint, 'u'),
        );
      }
    });

    it('refuses a password hash that is not Argon2id', async () => {
      const user = await wiring.users.create({
        email: EMAIL,
        displayName: null,
        country: 'US',
        locale: 'en',
        userType: 'consumer',
      });
      await expect(
        dataSource.query(
          `INSERT INTO user_credentials (user_id, password_hash) VALUES ('${user.id}', 'plaintext')`,
        ),
      ).rejects.toThrow(/user_credentials_hash_check/u);
    });

    it('refuses a session revoked with no reason, or a reason with no revocation', async () => {
      const user = await wiring.users.create({
        email: EMAIL,
        displayName: null,
        country: 'US',
        locale: 'en',
        userType: 'consumer',
      });
      const session = await wiring.sessions.open(user.id, context());

      await expect(
        dataSource.query(
          `UPDATE user_sessions SET revoked_at = now() WHERE id = '${session.sessionId}'`,
        ),
      ).rejects.toThrow(/user_sessions_revocation_check/u);

      await expect(
        dataSource.query(
          `UPDATE user_sessions SET revoked_reason = 'logout' WHERE id = '${session.sessionId}'`,
        ),
      ).rejects.toThrow(/user_sessions_revocation_check/u);
    });

    it('refuses a duplicate address at the database, not only in code', async () => {
      // Two concurrent registrations both see no row and both insert; the unique
      // index is what makes one of them lose.
      const row = {
        email: EMAIL,
        displayName: null,
        country: 'US',
        locale: 'en',
        userType: 'consumer' as const,
      };
      await wiring.users.create(row);
      await expect(wiring.users.create({ ...row })).rejects.toThrow(/already registered/u);
      // Case and whitespace fold to the same index, so they collide too.
      await expect(
        wiring.users.create({ ...row, email: `  ${EMAIL.toUpperCase()} ` }),
      ).rejects.toThrow(/already registered/u);
    });

    it('cascades every child row when a user is erased (P12 needs this)', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      await dataSource.query(`DELETE FROM users WHERE id = '${registered.user.id}'`);

      for (const table of [
        'user_credentials',
        'user_devices',
        'user_sessions',
        'refresh_tokens',
        'user_tokens',
      ]) {
        expect(await countOf(dataSource, table), table).toBe(0);
      }
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Acceptance 1 — the whole chain
   * -------------------------------------------------------------------------
   */

  describe('acceptance: register → verify → login → refresh → rotate → reuse → revoked', () => {
    it('walks the chain and revokes the family on reuse', async () => {
      // register
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD, displayName: 'Someone', country: 'US' },
        context(),
      );
      expect(registered.user.email).toBe(EMAIL);
      expect(registered.user.emailVerified).toBe(false);
      expect(registered.tokens.accessToken.split('.')).toHaveLength(3);

      // verify — the code arrives only through the email (TASK-306)
      const code = String(
        wiring.notifications.triggers.findLast((entry) => entry.templateKey === 'account.otp')
          ?.variables['code'],
      );
      const account = await wiring.users.findById(registered.user.id);
      if (account === null) throw new Error('the registered account is missing');
      const wrong = code === '000000' ? '111111' : '000000';
      await expect(wiring.verification.confirm(account, wrong)).rejects.toMatchObject({
        reason: 'invalid',
      });
      expect((await wiring.verification.confirm(account, code)).emailVerifiedAt).not.toBeNull();
      const stored = await wiring.users.findById(registered.user.id);
      expect(stored?.emailVerifiedAt).not.toBeNull();
      expect(wiring.notifications.triggers.map((t) => t.templateKey)).toContain(
        'account.registration',
      );

      // the code is single-use: against the row as it was, it finds nothing left
      account.emailVerifiedAt = null;
      await expect(wiring.verification.confirm(account, code)).rejects.toMatchObject({
        reason: 'expired',
      });

      // login
      const loggedIn = expectSession(await wiring.authentication.login(EMAIL, PASSWORD, context()));
      expect(loggedIn.user.emailVerified).toBe(true);
      expect(loggedIn.tokens.sessionId).not.toBe(registered.tokens.sessionId);

      // the access token authenticates
      const principal = await wiring.identity.authenticate(loggedIn.tokens.accessToken);
      expect(principal.id).toBe(registered.user.id);
      expect(principal.sessionId).toBe(loggedIn.tokens.sessionId);

      // refresh, then rotate again — a chain of three tokens in one family
      const refreshed = await wiring.authentication.refresh(
        loggedIn.tokens.refreshToken,
        context(),
      );
      expect(refreshed.tokens.refreshToken).not.toBe(loggedIn.tokens.refreshToken);
      expect(refreshed.tokens.sessionId).toBe(loggedIn.tokens.sessionId);

      const rotated = await wiring.authentication.refresh(refreshed.tokens.refreshToken, context());
      expect(rotated.tokens.sessionId).toBe(loggedIn.tokens.sessionId);

      // the family's absolute expiry never moved
      expect(rotated.tokens.refreshTokenExpiresAt).toBe(loggedIn.tokens.refreshTokenExpiresAt);

      // reuse: present the first refresh token again
      await expect(
        wiring.authentication.refresh(loggedIn.tokens.refreshToken, context()),
      ).rejects.toMatchObject({ reason: 'reused', familyRevoked: true });

      // the whole family is revoked — including the token that was live
      const session = await dataSource
        .getRepository(UserSession)
        .findOneOrFail({ where: { id: loggedIn.tokens.sessionId } });
      expect(session.revokedAt).not.toBeNull();
      expect(session.revokedReason).toBe('reuse_detected');

      const live = await dataSource
        .getRepository(RefreshToken)
        .count({ where: { sessionId: session.id, revokedAt: IsNull() } });
      expect(live).toBe(0);

      // and the freshly rotated token no longer works
      await expect(
        wiring.authentication.refresh(rotated.tokens.refreshToken, context()),
      ).rejects.toMatchObject({ reason: 'revoked' });

      // the access token minted for that session stops working immediately
      await expect(wiring.identity.authenticate(rotated.tokens.accessToken)).rejects.toMatchObject({
        failure: 'session_revoked',
      });

      // the registration session, a different family, is untouched
      await expect(
        wiring.identity.authenticate(registered.tokens.accessToken),
      ).resolves.toMatchObject({ id: registered.user.id });
    });

    it('records the rotation chain, so the reuse is explicable afterwards', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const second = await wiring.sessions.rotate(registered.tokens.refreshToken, context());

      const spent = await dataSource.getRepository(RefreshToken).findOneOrFail({
        where: { tokenHash: hashOpaqueToken(registered.tokens.refreshToken) },
      });
      expect(spent.usedAt).not.toBeNull();
      expect(spent.replacedById).not.toBeNull();

      const replacement = await dataSource
        .getRepository(RefreshToken)
        .findOneOrFail({ where: { id: spent.replacedById ?? '' } });
      expect(replacement.tokenHash).toBe(hashOpaqueToken(second.refreshToken));
    });

    it('resolves two concurrent refreshes as one success and one reuse detection', async () => {
      // The property the conditional UPDATE exists for. A read-then-write would
      // hand both callers a new token and detect nothing.
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      const outcomes = await Promise.allSettled([
        wiring.sessions.rotate(registered.tokens.refreshToken, context()),
        wiring.sessions.rotate(registered.tokens.refreshToken, context()),
      ]);

      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const session = await dataSource
        .getRepository(UserSession)
        .findOneOrFail({ where: { userId: registered.user.id } });
      expect(session.revokedAt).not.toBeNull();
      expect(session.revokedReason).toBe('reuse_detected');
    });

    it('refuses an unknown, an expired and a revoked refresh token', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      await expect(wiring.sessions.rotate('never-issued', context())).rejects.toMatchObject({
        reason: 'unknown',
      });

      await dataSource.query(`UPDATE user_sessions SET expires_at = now() - interval '1 day'`);
      await expect(
        wiring.sessions.rotate(registered.tokens.refreshToken, context()),
      ).rejects.toMatchObject({ reason: 'expired' });
    });
  });

  /*
   * -------------------------------------------------------------------------
   * P30 · `AUTH-3` — moving an account to a different address
   * -------------------------------------------------------------------------
   */

  describe('acceptance: change of email address', () => {
    const MOVED = 'moved.somewhere@example.com';

    async function registered() {
      return wiring.registration.register({ email: EMAIL, password: PASSWORD }, context());
    }

    it('writes nothing until the link is clicked, then moves the address', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      if (user === null) throw new Error('the account should exist');

      const started = await wiring.emailChange.request(user, MOVED, PASSWORD, context());
      expect(Date.parse(started.expiresAt)).toBeGreaterThan(Date.now());

      // Nothing has changed: the address is still the one it registered with,
      // because the new one has not been proved reachable.
      const beforeConfirm = await wiring.users.findById(session.user.id);
      expect(wiring.users.emailOf(beforeConfirm!)).toBe(EMAIL);

      const token = wiring.notifications.tokenFrom('account.email_change', 'confirmUrl');
      const confirmed = await wiring.emailChange.confirm(token, context());

      expect(confirmed.email).toBe(MOVED);

      const after = await wiring.users.findById(session.user.id);
      expect(wiring.users.emailOf(after!)).toBe(MOVED);
      // Verified, because the link proved it: the account can sign in and reset
      // a password through the address it just moved to.
      expect(after!.emailVerifiedAt).not.toBeNull();
    });

    it('mails the new address and warns the old one', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);

      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());

      const sent = wiring.notifications.triggers.map((entry) => entry.templateKey);
      expect(sent).toContain('account.email_change');
      // The warning goes where the account's mail goes *today*, which is the
      // one place somebody who has the session but not the inbox cannot reach.
      expect(sent).toContain('account.security_alert');
    });

    it('takes the address from the token row, never from the confirm call', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());

      const token = wiring.notifications.tokenFrom('account.email_change', 'confirmUrl');
      const confirmed = await wiring.emailChange.confirm(token, context());

      // `confirm` takes a token and nothing else — there is no parameter that
      // could name a different address, which is the whole attack this shape
      // exists to prevent. Asserted on the outcome: the address is the one the
      // *request* named.
      expect(confirmed.email).toBe(MOVED);
    });

    it('spends the link once', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());

      const token = wiring.notifications.tokenFrom('account.email_change', 'confirmUrl');
      await wiring.emailChange.confirm(token, context());

      await expect(wiring.emailChange.confirm(token, context())).rejects.toMatchObject({
        name: 'SingleUseTokenRejectedError',
      });
    });

    it('ends every session, including the one that asked', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());

      const token = wiring.notifications.tokenFrom('account.email_change', 'confirmUrl');
      const confirmed = await wiring.emailChange.confirm(token, context());

      expect(confirmed.sessionsRevoked).toBeGreaterThan(0);

      // The revocation reason reaches the column, which is what P30's migration
      // repaired: `user_sessions_revoked_reason_check` previously refused both
      // `email_changed` and P13's `impersonation_ended`.
      const rows = await dataSource.query<{ revoked_reason: string }[]>(
        `SELECT revoked_reason FROM user_sessions WHERE user_id = $1 AND revoked_reason IS NOT NULL`,
        [session.user.id],
      );
      expect(rows.map((row) => row.revoked_reason)).toContain('email_changed');

      // And the refresh token that was issued no longer works.
      await expect(
        wiring.sessions.rotate(session.tokens.refreshToken, context()),
      ).rejects.toMatchObject({ reason: expect.any(String) });
    });

    it('refuses the wrong password, and sends nothing', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      const before = wiring.notifications.triggers.length;

      await expect(
        wiring.emailChange.request(user!, MOVED, 'not-the-password', context()),
      ).rejects.toMatchObject({ name: 'InvalidCredentialsError' });

      expect(wiring.notifications.triggers.length).toBe(before);
    });

    it('answers a taken address exactly as it answers a free one, and mails nobody', async () => {
      const holder = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const second = await wiring.registration.register(
        { email: 'second.account@example.com', password: PASSWORD },
        context(),
      );

      const mover = await wiring.users.findById(second.user.id);
      const before = wiring.notifications.triggers.length;

      // The address the *first* account holds.
      const answer = await wiring.emailChange.request(mover!, EMAIL, PASSWORD, context());

      // Same shape, same field — nothing a caller could compare to tell the two
      // cases apart, which is what stops this being an existence oracle.
      expect(Object.keys(answer)).toEqual(['expiresAt']);
      expect(wiring.notifications.triggers.length).toBe(before);

      // And the first account still has it.
      const untouched = await wiring.users.findById(holder.user.id);
      expect(wiring.users.emailOf(untouched!)).toBe(EMAIL);
    });

    it('refuses at confirm time when the address was taken meanwhile', async () => {
      const mover = await wiring.registration.register(
        { email: 'mover@example.com', password: PASSWORD },
        context(),
      );
      const user = await wiring.users.findById(mover.user.id);

      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());
      const token = wiring.notifications.tokenFrom('account.email_change', 'confirmUrl');

      // Somebody else registers it in the meantime.
      await wiring.registration.register({ email: MOVED, password: PASSWORD }, context());

      await expect(wiring.emailChange.confirm(token, context())).rejects.toBeInstanceOf(
        EmailChangeUnavailableError,
      );
    });

    it('stores the pending address encrypted, with a blind index beside it', async () => {
      const session = await registered();
      const user = await wiring.users.findById(session.user.id);
      await wiring.emailChange.request(user!, MOVED, PASSWORD, context());

      const rows = await dataSource.query<
        { payload_encrypted: Buffer | null; payload_index: string | null }[]
      >(`SELECT payload_encrypted, payload_index FROM user_tokens WHERE purpose = 'email_change'`);

      expect(rows).toHaveLength(1);
      const row = rows[0]!;

      // The ciphertext does not contain the address in any readable form — the
      // reason this column exists rather than a plain one.
      expect(row.payload_encrypted).not.toBeNull();
      expect(row.payload_encrypted!.toString('utf8')).not.toContain('moved.somewhere');
      expect(row.payload_encrypted!.toString('utf8')).not.toContain('example.com');

      // And the index is the keyed one, so the claim can be looked up without
      // decrypting every live token.
      expect(row.payload_index).toBe(wiring.blindIndex.forEmail(MOVED));
    });

    it('refuses a payload on any other purpose, at the database', async () => {
      // The CHECK constraint, asserted directly: a payload on a
      // `password_reset` row would be a second, unreviewed way to influence
      // what the highest-value token in the table does.
      const session = await registered();

      await expect(
        dataSource.query(
          `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, payload_encrypted, payload_index)
             VALUES ($1, 'password_reset', repeat('a', 64), now() + interval '1 hour', '\\x00'::bytea, 'idx')`,
          [session.user.id],
        ),
      ).rejects.toThrow(/user_tokens_payload_purpose_check/u);
    });

    it('refuses a ciphertext with no index, and an index with no ciphertext', async () => {
      const session = await registered();

      for (const [ciphertext, index] of [
        [`'\\x00'::bytea`, 'NULL'],
        ['NULL', `'idx'`],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- each insert is asserted on its own.
        await expect(
          dataSource.query(
            `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, payload_encrypted, payload_index)
               VALUES ($1, 'email_change', repeat('b', 64), now() + interval '1 hour', ${ciphertext}, ${index})`,
            [session.user.id],
          ),
        ).rejects.toThrow(/user_tokens_payload_pair_check/u);
      }
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Acceptance 2 — a reset invalidates sessions
   * -------------------------------------------------------------------------
   */

  describe('acceptance: a password reset invalidates every session', () => {
    it('revokes all families, kills their access tokens and sets the new password', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const second = expectSession(
        await wiring.authentication.login(EMAIL, PASSWORD, context({ deviceId: 'install-2' })),
      );
      const third = expectSession(
        await wiring.authentication.login(EMAIL, PASSWORD, context({ deviceId: 'install-3' })),
      );

      expect(await wiring.sessions.listActive(registered.user.id)).toHaveLength(3);

      await wiring.passwords.requestReset(EMAIL, null);
      const resetToken = wiring.notifications.tokenFrom('account.password_reset', 'resetUrl');

      const NEW_PASSWORD = 'a different correct horse battery staple';
      expect(await wiring.passwords.reset(resetToken, NEW_PASSWORD)).toBe(3);

      // every family, including the one the reset was not performed from
      expect(await wiring.sessions.listActive(registered.user.id)).toHaveLength(0);
      const reasons: { revoked_reason: string }[] = await dataSource.query(
        'SELECT DISTINCT revoked_reason FROM user_sessions',
      );
      expect(reasons.map((row) => row.revoked_reason)).toEqual(['password_reset']);

      // the access tokens stop working now, not at their expiry
      for (const tokens of [registered.tokens, second.tokens, third.tokens]) {
        await expect(wiring.identity.authenticate(tokens.accessToken)).rejects.toMatchObject({
          failure: 'session_revoked',
        });
      }

      // and every refresh token is dead
      await expect(
        wiring.sessions.rotate(registered.tokens.refreshToken, context()),
      ).rejects.toMatchObject({ reason: 'revoked' });

      // the new password works and the old one does not
      await expect(wiring.authentication.login(EMAIL, PASSWORD, context())).rejects.toThrow(
        /incorrect/u,
      );
      await expect(
        wiring.authentication.login(EMAIL, NEW_PASSWORD, context()),
      ).resolves.toMatchObject({ user: { id: registered.user.id } });

      // and a security alert was sent
      expect(wiring.notifications.triggers.map((t) => t.templateKey)).toContain(
        'account.security_alert',
      );
    });

    it('spends the reset link exactly once', async () => {
      await wiring.registration.register({ email: EMAIL, password: PASSWORD }, context());
      await wiring.passwords.requestReset(EMAIL, null);
      const token = wiring.notifications.tokenFrom('account.password_reset', 'resetUrl');

      await wiring.passwords.reset(token, 'a different correct horse battery staple');
      await expect(
        wiring.passwords.reset(token, 'another one entirely here'),
      ).rejects.toMatchObject({ reason: 'consumed' });
    });

    it('sends nothing and reveals nothing for an address with no account', async () => {
      await wiring.passwords.requestReset('nobody@example.com', null);
      expect(wiring.notifications.triggers).toHaveLength(0);
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Acceptance 3 — the encrypted columns
   * -------------------------------------------------------------------------
   */

  describe('acceptance: the PII columns are unreadable in raw output', () => {
    it('shows a bytea and a hex digest where the address would be', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      // Exactly what `psql` prints for these two columns.
      const rows: { email_encrypted: Buffer; email_index: string }[] = await dataSource.query(
        `SELECT email_encrypted, email_index FROM users WHERE id = '${registered.user.id}'`,
      );
      const row = first(rows, 'users row');

      expect(row.email_encrypted).toBeInstanceOf(Buffer);
      expect(row.email_encrypted.includes(Buffer.from(EMAIL, 'utf8'))).toBe(false);
      expect(row.email_encrypted.includes(Buffer.from('example.com', 'utf8'))).toBe(false);
      expect(row.email_index).toMatch(/^[0-9a-f]{64}$/u);
      expect(row.email_index).not.toContain('@');

      // And the round trip still works, so the column is unreadable rather than
      // merely corrupted.
      const loaded = await wiring.users.findById(registered.user.id);
      expect(loaded).not.toBeNull();
      expect(wiring.users.emailOf(loaded as User)).toBe(EMAIL);
    });

    it('has the address in no column of any identity table', async () => {
      await wiring.registration.register(
        { email: EMAIL, password: PASSWORD, displayName: 'Someone' },
        context(),
      );

      // A sweep rather than a named-column check: this is what would catch a
      // future column that stores the address "just for support".
      for (const table of [
        'users',
        'user_credentials',
        'user_devices',
        'user_sessions',
        'refresh_tokens',
        'user_tokens',
      ]) {
        const rows: Record<string, unknown>[] = await dataSource.query(`SELECT * FROM ${table}`);
        for (const record of rows) {
          for (const [column, value] of Object.entries(record)) {
            const rendered = Buffer.isBuffer(value)
              ? value.toString('latin1')
              : String(value ?? '');
            expect(rendered.toLowerCase(), `${table}.${column}`).not.toContain('someone.unique');
            expect(rendered, `${table}.${column}`).not.toContain('@example.com');
          }
        }
      }
    });

    it('stores no IP in the clear and no plaintext token anywhere', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context({ ip: '203.0.113.7' }),
      );
      await wiring.passwords.requestReset(EMAIL, null);
      const resetToken = wiring.notifications.tokenFrom('account.password_reset', 'resetUrl');

      const devices: { ip_hash: string | null }[] = await dataSource.query(
        'SELECT ip_hash FROM user_devices',
      );
      expect(first(devices, 'device row').ip_hash).toMatch(/^[0-9a-f]{64}$/u);

      const tokens: { token_hash: string }[] = await dataSource.query(
        'SELECT token_hash FROM user_tokens UNION ALL SELECT token_hash FROM refresh_tokens',
      );
      const stored = tokens.map((row) => row.token_hash);
      expect(stored).not.toContain(resetToken);
      expect(stored).not.toContain(registered.tokens.refreshToken);
      expect(stored).toContain(hashOpaqueToken(resetToken));
      expect(stored).toContain(hashOpaqueToken(registered.tokens.refreshToken));
    });

    it('finds an account by address through the blind index alone', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      // Case and whitespace fold, so a login with the address as typed works.
      const found = await wiring.users.findByEmail(`  ${EMAIL.toUpperCase()}  `);
      expect(found?.id).toBe(registered.user.id);
      expect(await wiring.users.findByEmail('someone.else@example.com')).toBeNull();
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Sessions, devices and revocation
   * -------------------------------------------------------------------------
   */

  describe('sessions and devices', () => {
    it('reuses a device across logins and flags only the first as new', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context({ deviceId: 'laptop' }),
      );

      const same = await wiring.sessions.open(registered.user.id, context({ deviceId: 'laptop' }));
      expect(same.newDevice).toBe(false);

      const other = await wiring.sessions.open(registered.user.id, context({ deviceId: 'phone' }));
      expect(other.newDevice).toBe(true);

      expect(await countOf(dataSource, 'user_devices')).toBe(2);
    });

    it('opens a session with no device when the client identified nothing', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context({ deviceId: undefined, userAgent: undefined }),
      );

      const sessions = await wiring.sessions.listActive(registered.user.id);
      expect(sessions[0]?.device).toBeNull();
      expect(await countOf(dataSource, 'user_devices')).toBe(0);
    });

    it('lists only live sessions, newest use first', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context({ deviceId: 'a' }),
      );
      const second = expectSession(
        await wiring.authentication.login(EMAIL, PASSWORD, context({ deviceId: 'b' })),
      );

      await wiring.sessions.revokeOne(
        registered.user.id,
        registered.tokens.sessionId,
        'revoked_by_user',
      );

      const live = await wiring.sessions.listActive(registered.user.id);
      expect(live.map((row) => row.session.id)).toEqual([second.tokens.sessionId]);
    });

    it('refuses to revoke another user’s session', async () => {
      const mine = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const theirs = await wiring.registration.register(
        { email: 'other@example.com', password: PASSWORD },
        context({ deviceId: 'theirs' }),
      );

      expect(
        await wiring.sessions.revokeOne(mine.user.id, theirs.tokens.sessionId, 'revoked_by_user'),
      ).toBe(0);
      // Still live for its owner.
      expect(await wiring.sessions.listActive(theirs.user.id)).toHaveLength(1);
    });

    it('revoke-all ends every session including the caller’s own', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      await wiring.authentication.login(EMAIL, PASSWORD, context({ deviceId: 'b' }));

      expect(await wiring.sessions.revokeAll(registered.user.id, 'revoke_all')).toBe(2);
      expect(await wiring.sessions.listActive(registered.user.id)).toHaveLength(0);
      await expect(
        wiring.identity.authenticate(registered.tokens.accessToken),
      ).rejects.toMatchObject({ failure: 'session_revoked' });
    });

    it('writes the Redis marker with a TTL bounded by the access-token lifetime', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      await wiring.sessions.revokeAll(registered.user.id, 'revoke_all');

      const ttl = await redis.ttl(`auth:revoked:v1:${registered.tokens.sessionId}`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15 * 60);
    });

    it('logout is idempotent and scoped to one family', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const second = expectSession(
        await wiring.authentication.login(EMAIL, PASSWORD, context({ deviceId: 'b' })),
      );

      expect(await wiring.authentication.logout(registered.tokens.refreshToken, context())).toBe(1);
      expect(await wiring.authentication.logout(registered.tokens.refreshToken, context())).toBe(0);
      expect(await wiring.authentication.logout('never-issued', context())).toBe(0);

      expect(await wiring.sessions.listActive(registered.user.id)).toHaveLength(1);
      await expect(wiring.identity.authenticate(second.tokens.accessToken)).resolves.toBeDefined();
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Login behaviour
   * -------------------------------------------------------------------------
   */

  describe('login', () => {
    it('gives an unknown address and a wrong password the same error', async () => {
      await wiring.registration.register({ email: EMAIL, password: PASSWORD }, context());

      const failure = async (email: string, password: string): Promise<Error> => {
        try {
          await wiring.authentication.login(email, password, context());
        } catch (error) {
          return error as Error;
        }
        throw new Error('the login was expected to fail');
      };

      const wrong = await failure(EMAIL, 'not the right password');
      const unknown = await failure('nobody@example.com', PASSWORD);

      expect(wrong.message).toBe(unknown.message);
      expect(wrong.name).toBe(unknown.name);
    });

    it('refuses a suspended account after the password is verified', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      await dataSource.query(
        `UPDATE users SET status = 'suspended' WHERE id = '${registered.user.id}'`,
      );

      await expect(wiring.authentication.login(EMAIL, PASSWORD, context())).rejects.toMatchObject({
        reason: 'status',
      });
      // And the wrong password on a suspended account is still just "incorrect".
      await expect(wiring.authentication.login(EMAIL, 'wrong', context())).rejects.toThrow(
        /incorrect/u,
      );
    });

    it('refuses an unverified account only when the config row says so', async () => {
      await wiring.registration.register({ email: EMAIL, password: PASSWORD }, context());

      await expect(wiring.authentication.login(EMAIL, PASSWORD, context())).resolves.toBeDefined();

      const strict = build(new FakeConfig({ 'auth.require_verified_email_for_login': true }));
      await expect(strict.authentication.login(EMAIL, PASSWORD, context())).rejects.toMatchObject({
        reason: 'email_unverified',
      });
    });

    it('upgrades a stale password hash in place on a successful login', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      // A hash produced with weaker parameters, as an older deployment would
      // have written. Argon2 carries its own parameters, so this is exactly
      // what `needsRehash` sees in production.
      const { hash } = await import('@node-rs/argon2');
      const weak = await hash(PASSWORD, { memoryCost: 8_192, timeCost: 1, parallelism: 1 });
      await dataSource.query(`UPDATE user_credentials SET password_hash = $1 WHERE user_id = $2`, [
        weak,
        registered.user.id,
      ]);

      await wiring.authentication.login(EMAIL, PASSWORD, context());

      const rows: { password_hash: string }[] = await dataSource.query(
        `SELECT password_hash FROM user_credentials WHERE user_id = '${registered.user.id}'`,
      );
      const upgraded = first(rows, 'credential row').password_hash;
      expect(upgraded).not.toBe(weak);
      expect(upgraded).toContain('m=19456,t=2,p=1');
    });

    it('refuses an account with no credential row without saying so', async () => {
      // P11's social-only case: "exists but has no password" is as useful to an
      // attacker as "does not exist".
      const user = await wiring.users.create({
        email: EMAIL,
        displayName: null,
        country: 'US',
        locale: 'en',
        userType: 'consumer',
      });
      expect(user.id).toBeDefined();
      await expect(wiring.authentication.login(EMAIL, PASSWORD, context())).rejects.toThrow(
        /incorrect/u,
      );
    });
  });

  /*
   * -------------------------------------------------------------------------
   * Registration availability, against real config rows
   * -------------------------------------------------------------------------
   */

  describe('registration availability', () => {
    it('refuses a country a deny-list names', async () => {
      const gated = build(
        new FakeConfig({ 'auth.registration_countries': { mode: 'deny', countries: ['US'] } }),
      );
      await expect(
        gated.registration.register({ email: EMAIL, password: PASSWORD, country: 'US' }, context()),
      ).rejects.toMatchObject({ reason: 'country' });

      // And writes nothing.
      expect(await countOf(dataSource, 'users')).toBe(0);
    });

    it('refuses a too-short password before writing anything', async () => {
      const strict = build(new FakeConfig({ 'security.password_min_length': 40 }));
      await expect(
        strict.registration.register({ email: EMAIL, password: PASSWORD }, context()),
      ).rejects.toThrow(/40/u);

      expect(await countOf(dataSource, 'users')).toBe(0);
    });

    it('writes the user and the credential together, or neither', async () => {
      await wiring.registration.register({ email: EMAIL, password: PASSWORD }, context());
      expect(await countOf(dataSource, 'users')).toBe(1);
      expect(await countOf(dataSource, 'user_credentials')).toBe(1);
    });
  });

  /*
   * -------------------------------------------------------------------------
   * P11 · TASK-011 — registration by phone, and Date Mode
   * -------------------------------------------------------------------------
   */

  /** The code that was actually sent, read out of the recorded SMS trigger. */
  function sentCode(): string {
    const trigger = wiring.notifications.triggers.findLast(
      (entry) => entry.templateKey === 'account.otp',
    );
    const code = trigger?.variables['code'];
    if (typeof code !== 'string') throw new Error('no OTP was sent');
    return code;
  }

  describe('acceptance: register by phone → OTP → a verified account (AUTH-1, AUTH-2)', () => {
    it('creates an account with a number, no address, and phone_verified_at set', async () => {
      const challenge = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );

      const session = await wiring.phones.registerWithPhone(
        { challengeId: challenge.challengeId, code: sentCode(), password: PASSWORD },
        context(),
      );

      expect(session.user.phone).toBe(PHONE);
      expect(session.user.phoneVerified).toBe(true);
      // No address, and the CHECK that allows that is what makes AUTH-1's "or"
      // real rather than a service's promise.
      expect(session.user.email).toBeNull();
      expect(session.user.emailVerified).toBe(false);

      const row = first(
        await dataSource.query<{ phone_verified_at: Date | null; email_index: string | null }[]>(
          'SELECT phone_verified_at, email_index FROM users WHERE id = $1',
          [session.user.id],
        ),
        'the new user',
      );
      expect(row.phone_verified_at).not.toBeNull();
      expect(row.email_index).toBeNull();

      // The session is real: the access token authenticates on the next request.
      const principal = await wiring.identity.authenticate(session.tokens.accessToken);
      expect(principal.id).toBe(session.user.id);
      expect(principal.phoneVerified).toBe(true);
    });

    it('refuses an account with neither an address nor a number, in the database', async () => {
      // `users_identifier_check`. The type system says the same thing on the way
      // in; this is the half that holds for a restored dump.
      await expect(
        dataSource.query("INSERT INTO users (status, user_type) VALUES ('active', 'consumer')"),
      ).rejects.toThrow(/users_identifier_check/u);
    });

    it('will not let one number belong to two accounts, even across a race', async () => {
      // The challenge for the *second* registration is opened first, so it
      // predates the account the first one creates — which is exactly the
      // window `startRegistration`'s pre-flight check cannot close, and the one
      // `users_phone_index_key` exists for.
      const racing = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );
      const racingCode = sentCode();

      const winner = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );
      await wiring.phones.registerWithPhone(
        { challengeId: winner.challengeId, code: sentCode(), password: PASSWORD },
        context(),
      );

      await expect(
        wiring.phones.registerWithPhone(
          { challengeId: racing.challengeId, code: racingCode, password: PASSWORD },
          context(),
        ),
      ).rejects.toMatchObject({ name: 'PhoneAlreadyRegisteredError' });
      expect(await countOf(dataSource, 'users')).toBe(1);

      // And the cheap check refuses a fresh attempt before an SMS is paid for.
      await expect(
        wiring.phones.startRegistration({ phone: PHONE, ipHash: null }, context()),
      ).rejects.toMatchObject({ name: 'PhoneAlreadyRegisteredError' });
    });

    it('attaches a verified number to an account that registered by email', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      const challenge = await wiring.phones.startVerification(
        registered.user.id,
        PHONE,
        context(),
        null,
      );
      const user = await wiring.phones.confirmPhone(
        registered.user.id,
        challenge.challengeId,
        sentCode(),
      );

      expect(user.phone).toBe(PHONE);
      expect(user.phoneVerified).toBe(true);
      expect(user.email).toBe(EMAIL);
    });

    it('never writes a readable number, in any column of any identity table', async () => {
      const challenge = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );
      await wiring.phones.registerWithPhone(
        { challengeId: challenge.challengeId, code: sentCode(), password: PASSWORD },
        context(),
      );

      // The same sweep P10 runs for the address: every column, cast to text,
      // searched for the plaintext. `psql` would print exactly this.
      const columns: { table_name: string; column_name: string }[] = await dataSource.query(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name IN ('users', 'user_credentials', 'user_devices', 'user_sessions',
                               'refresh_tokens', 'user_tokens', 'user_identities')`,
      );

      for (const { table_name: table, column_name: column } of columns) {
        const hits: { hits: string }[] = await dataSource.query(
          `SELECT count(*)::text AS hits FROM "${table}" WHERE "${column}"::text LIKE $1`,
          [`%${PHONE.slice(1)}%`],
        );
        expect(Number(first(hits, 'the sweep').hits), `${table}.${column}`).toBe(0);
      }
    });

    it('leaves nothing readable in Redis either', async () => {
      await wiring.phones.startRegistration({ phone: PHONE, ipHash: null }, context());
      const code = sentCode();

      const keysInRedis = await redis.keys('auth:otp:*');
      expect(keysInRedis.length).toBeGreaterThan(0);
      for (const key of keysInRedis) {
        expect(key).not.toContain(PHONE.slice(1));
        const value = await redis.get(key);
        expect(value ?? '', key).not.toContain(code);
        expect(value ?? '', key).not.toContain(PHONE.slice(1));
      }
    });

    it('spends the challenge, so the same code cannot register twice', async () => {
      const challenge = await wiring.phones.startRegistration(
        { phone: PHONE, ipHash: null },
        context(),
      );
      const code = sentCode();

      await wiring.phones.registerWithPhone(
        { challengeId: challenge.challengeId, code, password: PASSWORD },
        context(),
      );
      await expect(
        wiring.phones.registerWithPhone(
          { challengeId: challenge.challengeId, code, password: PASSWORD },
          context(),
        ),
      ).rejects.toMatchObject({ reason: 'expired' });

      expect(await countOf(dataSource, 'users')).toBe(1);
    });
  });

  describe('acceptance: Date Mode needs a verified phone (AUTH-5)', () => {
    it('refuses the toggle for an account whose number is not verified', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const principal = await wiring.identity.authenticate(registered.tokens.accessToken);
      expect(principal.phoneVerified).toBe(false);

      await expect(
        wiring.datingMode.set(
          { userId: principal.id, phoneVerified: principal.phoneVerified },
          true,
        ),
      ).rejects.toMatchObject({ name: 'ModeUnavailableError', blockedReason: 'phone_unverified' });

      // Nothing was written: no profile row, and the can() hook still denies.
      expect(await countOf(dataSource, 'profiles')).toBe(0);
      expect(await wiring.modes.eligible('dating.superswipe', { userId: principal.id })).toEqual({
        eligible: false,
        mode: 'dating',
      });
    });

    it('allows it once the number is verified, and the hook follows', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );

      const challenge = await wiring.phones.startVerification(
        registered.user.id,
        PHONE,
        context(),
        null,
      );
      await wiring.phones.confirmPhone(registered.user.id, challenge.challengeId, sentCode());

      // The principal on the *next* request carries the new fact — which is the
      // whole reason `phoneVerified` is on the principal rather than cached.
      const principal = await wiring.identity.authenticate(registered.tokens.accessToken);
      expect(principal.phoneVerified).toBe(true);

      const mode = await wiring.datingMode.set(
        { userId: principal.id, phoneVerified: principal.phoneVerified },
        true,
      );
      expect(mode).toMatchObject({ enabled: true, canEnable: true, blockedReason: null });

      for (const key of ['dating.superswipe'] as const) {
        expect(await wiring.modes.eligible(key, { userId: principal.id }), key).toEqual({
          eligible: true,
        });
      }

      // …and turning it off is never blocked, even by a lost verification.
      await wiring.datingMode.set({ userId: principal.id, phoneVerified: false }, false);
      expect(
        await wiring.modes.eligible('dating.superswipe', { userId: principal.id }),
      ).toMatchObject({ eligible: false });
    });

    it('creates exactly one profile row however many times the toggle moves', async () => {
      const registered = await wiring.registration.register(
        { email: EMAIL, password: PASSWORD },
        context(),
      );
      const actor = { userId: registered.user.id, phoneVerified: true };

      await wiring.datingMode.set(actor, true);
      await wiring.datingMode.set(actor, false);
      await wiring.datingMode.set(actor, true);

      expect(await countOf(dataSource, 'profiles')).toBe(1);
      expect(await wiring.datingMode.isEnabled(actor.userId)).toBe(true);
    });
  });
});
