/* oxlint-disable no-await-in-loop -- the error-mapping sweep walks a table of
   domain failures one at a time so a failure names which one. */
/**
 * The two controllers, the response factory, the user store and the login path,
 * over fakes.
 *
 * The integration suite proves these work against real stores; what is
 * established here is the part that is *not* about rows and would be tedious to
 * assert through a database: which error becomes which status, which body each
 * route answers with, that the two acknowledgement routes are identical for
 * every input, and that the session list flags the caller's own session.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  UnauthorizedException,
} from '@nestjs/common';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { AuthController } from '../../../src/modules/identity/auth.controller.js';
import { AuthResponseFactory } from '../../../src/modules/identity/auth-response.factory.js';
import { AuthenticationService } from '../../../src/modules/identity/authentication.service.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import type { KeyMaterial } from '../../../src/modules/identity/crypto/key-material.js';
import { PasswordHasher } from '../../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { RequestFingerprint } from '../../../src/modules/identity/crypto/request-fingerprint.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import {
  AccountNotUsableError,
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  RefreshRejectedError,
  RegistrationClosedError,
  SingleUseTokenRejectedError,
  type RequestContext,
} from '../../../src/modules/identity/identity.types.js';
import { SessionsController } from '../../../src/modules/identity/sessions.controller.js';
import { AccessTokenService } from '../../../src/modules/identity/tokens/access-token.service.js';
import { UserStore } from '../../../src/modules/identity/user-store.service.js';
import { FakeConfig, fakeEnv, realKeyMaterial } from './support/fakes.js';

const USER_ID = '11111111-2222-4333-8444-555555555555';
const SESSION_ID = '99999999-2222-4333-8444-555555555555';
/** A `data_requests` row id, for the P12 routes on `AuthController`. */
const REQUEST_ID = '77777777-2222-4333-8444-555555555555';
const OTHER_SESSION = '88888888-2222-4333-8444-555555555555';
const DEVICE_ID = '77777777-2222-4333-8444-555555555555';
const EMAIL = 'someone@example.com';
const PASSWORD = 'correct horse battery staple';

const now = new Date('2026-09-07T12:00:00.000Z');

const principal = {
  id: USER_ID,
  userType: 'consumer' as const,
  status: 'active' as const,
  emailVerified: true,
  phoneVerified: false,
  sessionId: SESSION_ID,
  roles: [],
  impersonatedBy: null,
};

const httpRequest = { ip: '203.0.113.7', headers: { 'user-agent': 'Mozilla/5.0' } };

const context = (): RequestContext => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0',
  deviceId: 'install-1',
  platform: 'web',
  country: 'US',
  locale: 'en',
});

/** `Repository.create` is identity for these tests: the values are the row. */
const passthroughCreate = (values: Record<string, unknown>): Record<string, unknown> => values;

let keys: KeyMaterial;
let cipher: PiiCipher;
let blindIndex: BlindIndex;

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  keys = material.keys;
  cipher = new PiiCipher(keys);
  blindIndex = new BlindIndex(keys);
});

/** A `users` row as the store would have loaded it. */
const row = (overrides: Partial<User> = {}): User =>
  ({
    id: USER_ID,
    emailEncrypted: cipher.encrypt('users.email', EMAIL),
    emailIndex: blindIndex.forEmail(EMAIL),
    emailVerifiedAt: now,
    phoneEncrypted: null,
    phoneIndex: null,
    phoneVerifiedAt: null,
    status: 'active',
    userType: 'consumer',
    displayName: 'Someone',
    country: 'US',
    locale: 'en',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    restoreUntil: null,
    ...overrides,
  }) as User;

/*
 * ---------------------------------------------------------------------------
 * UserStore
 * ---------------------------------------------------------------------------
 */

describe('UserStore', () => {
  const storeOver = (repository: Record<string, unknown>): UserStore =>
    new UserStore(repository as never, cipher, blindIndex);

  it('looks an account up by the blind index, never by the ciphertext', async () => {
    const findOne = vi.fn((_options: { where: { emailIndex: string } }) => Promise.resolve(row()));
    await storeOver({ findOne }).findByEmail(`  ${EMAIL.toUpperCase()}  `);

    expect(findOne.mock.calls[0]?.[0].where.emailIndex).toBe(blindIndex.forEmail(EMAIL));
  });

  it('encrypts the address and computes the index on the way in', async () => {
    const create = vi.fn((values: Record<string, unknown>) => values);
    const save = vi.fn((values: Record<string, unknown>) => Promise.resolve(values));
    await storeOver({ create, save }).create({
      email: EMAIL,
      displayName: 'Someone',
      country: 'US',
      locale: 'en',
      userType: 'consumer',
    });

    const written = create.mock.calls[0]?.[0] as { emailEncrypted: Buffer; emailIndex: string };
    expect(written.emailEncrypted.includes(Buffer.from(EMAIL, 'utf8'))).toBe(false);
    expect(written.emailIndex).toBe(blindIndex.forEmail(EMAIL));
  });

  it('turns a unique violation into the domain error, and rethrows anything else', async () => {
    const { QueryFailedError } = await import('typeorm');
    const conflict = new QueryFailedError('INSERT', [], new Error('duplicate'));
    // `23505` is PostgreSQL's unique_violation; `pg` puts it on `driverError`.
    (conflict as unknown as { driverError: { code: string } }).driverError = { code: '23505' };

    await expect(
      storeOver({ create: passthroughCreate, save: () => Promise.reject(conflict) }).create({
        email: EMAIL,
        displayName: null,
        country: null,
        locale: null,
        userType: 'consumer',
      }),
    ).rejects.toBeInstanceOf(EmailAlreadyRegisteredError);

    const other = new Error('the database is on fire');
    await expect(
      storeOver({ create: passthroughCreate, save: () => Promise.reject(other) }).create({
        email: EMAIL,
        displayName: null,
        country: null,
        locale: null,
        userType: 'consumer',
      }),
    ).rejects.toBe(other);
  });

  it('decrypts the address only when asked', () => {
    expect(storeOver({}).emailOf(row())).toBe(EMAIL);
  });

  it('serialises an account without any of its stored columns', () => {
    const serialised = storeOver({}).toAuthenticatedUser(row());

    expect(serialised).toEqual({
      id: USER_ID,
      email: EMAIL,
      phone: null,
      displayName: 'Someone',
      userType: 'consumer',
      status: 'active',
      emailVerified: true,
      phoneVerified: false,
      country: 'US',
      createdAt: now.toISOString(),
    });
    // The three columns that must never leave the process.
    const text = JSON.stringify(serialised);
    expect(text).not.toContain(blindIndex.forEmail(EMAIL));
    expect(Object.keys(serialised)).not.toContain('emailEncrypted');
  });

  it('reports verification from the timestamps, not from a flag', () => {
    const store = storeOver({});
    expect(store.toAuthenticatedUser(row({ emailVerifiedAt: null })).emailVerified).toBe(false);
    expect(store.toAuthenticatedUser(row({ phoneVerifiedAt: now })).phoneVerified).toBe(true);
  });

  it('marks an address verified through the repository', async () => {
    const update = vi.fn(() => Promise.resolve({ affected: 1 }));
    await storeOver({ update }).markEmailVerified(USER_ID);
    expect(update).toHaveBeenCalledOnce();
  });
});

/*
 * ---------------------------------------------------------------------------
 * AuthResponseFactory
 * ---------------------------------------------------------------------------
 */

describe('AuthResponseFactory', () => {
  const factory = (): AuthResponseFactory =>
    new AuthResponseFactory(
      new AccessTokenService(
        keys,
        fakeEnv({ privateKeyPath: 'x', publicKeyPath: 'y', piiKeyPath: 'z' }),
        new FakeConfig() as never,
      ),
      new UserStore({} as never, cipher, blindIndex),
    );

  const credentials = {
    sessionId: SESSION_ID,
    refreshToken: 'opaque-refresh',
    refreshTokenExpiresAt: new Date('2026-10-07T12:00:00.000Z'),
  };

  it('answers with the user and both tokens, expiries as absolute instants', async () => {
    const response = await factory().build(row(), credentials);

    expect(response.user.id).toBe(USER_ID);
    expect(response.tokens.tokenType).toBe('Bearer');
    expect(response.tokens.refreshToken).toBe('opaque-refresh');
    expect(response.tokens.sessionId).toBe(SESSION_ID);
    expect(response.tokens.refreshTokenExpiresAt).toBe(
      credentials.refreshTokenExpiresAt.toISOString(),
    );
    expect(Date.parse(response.tokens.accessTokenExpiresAt)).toBeGreaterThan(Date.now());
  });

  it('mints an access token that names the session and the account state', async () => {
    const service = new AccessTokenService(
      keys,
      fakeEnv({ privateKeyPath: 'x', publicKeyPath: 'y', piiKeyPath: 'z' }),
      new FakeConfig() as never,
    );
    const tokens = await new AuthResponseFactory(
      service,
      new UserStore({} as never, cipher, blindIndex),
    ).tokens(row({ emailVerifiedAt: null }), credentials);

    const claims = await service.verify(tokens.accessToken);
    expect(claims).toMatchObject({ userId: USER_ID, sessionId: SESSION_ID, emailVerified: false });
  });
});

/*
 * ---------------------------------------------------------------------------
 * AuthenticationService — the paths the integration suite cannot reach cheaply
 * ---------------------------------------------------------------------------
 */

describe('AuthenticationService', () => {
  const build = (options: {
    user?: User | null;
    credential?: { userId: string; passwordHash: string } | null;
    rotate?: () => Promise<{
      sessionId: string;
      userId: string;
      refreshToken: string;
      refreshTokenExpiresAt: Date;
    }>;
    config?: FakeConfig;
  }) => {
    const revokeAll = vi.fn(() => Promise.resolve(1));
    const sendSecurityAlert = vi.fn(() => Promise.resolve());
    const open = vi.fn(() =>
      Promise.resolve({
        sessionId: SESSION_ID,
        refreshToken: 'r',
        refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
        newDevice: false,
      }),
    );

    const service = new AuthenticationService(
      {
        findOne: () =>
          Promise.resolve(
            'credential' in options ? options.credential : { userId: USER_ID, passwordHash: '' },
          ),
        update: () => Promise.resolve({ affected: 1 }),
      } as never,
      {
        findByEmail: () => Promise.resolve('user' in options ? options.user : row()),
        findById: () => Promise.resolve('user' in options ? options.user : row()),
        emailOf: () => EMAIL,
        toAuthenticatedUser: (value: User) =>
          new UserStore({} as never, cipher, blindIndex).toAuthenticatedUser(value),
      } as never,
      new PasswordHasher((options.config ?? new FakeConfig()) as never),
      {
        open,
        revokeAll,
        rotate: options.rotate ?? (() => Promise.reject(new Error('unused'))),
      } as never,
      { build: () => Promise.resolve({ user: {}, tokens: {} }) } as never,
      (options.config ?? new FakeConfig()) as never,
      { sendSecurityAlert } as never,
      // P12: the MFA gate and the `AUTH-8` trail. `challengeFor` answering null
      // is "no second factor enrolled", which is what every case in this file
      // is about — the step-up itself is `mfa.test.ts`.
      { challengeFor: () => Promise.resolve(null) } as never,
      { record: () => Promise.resolve() } as never,
    );

    return { service, revokeAll, sendSecurityAlert, open };
  };

  it('revokes the family when a refresh names an account that no longer exists', async () => {
    const { service, revokeAll } = build({
      user: null,
      rotate: () =>
        Promise.resolve({
          sessionId: SESSION_ID,
          userId: USER_ID,
          refreshToken: 'r',
          refreshTokenExpiresAt: new Date(),
        }),
    });

    await expect(service.refresh('token', context())).rejects.toBeInstanceOf(RefreshRejectedError);
    expect(revokeAll).toHaveBeenCalledWith(USER_ID, 'account_status');
  });

  it('refuses a refresh for an account suspended since the session opened', async () => {
    const { service } = build({
      user: row({ status: 'suspended' }),
      rotate: () =>
        Promise.resolve({
          sessionId: SESSION_ID,
          userId: USER_ID,
          refreshToken: 'r',
          refreshTokenExpiresAt: new Date(),
        }),
    });

    await expect(service.refresh('token', context())).rejects.toMatchObject({ reason: 'status' });
  });

  it('names deletion differently from suspension, because a user can act on one', async () => {
    // Reached through `refresh`, which does not verify a password: the status
    // check deliberately runs *after* the password on the login path, so a
    // login with the wrong password on a deleted account is still just
    // "incorrect".
    const rotate = () =>
      Promise.resolve({
        sessionId: SESSION_ID,
        userId: USER_ID,
        refreshToken: 'r',
        refreshTokenExpiresAt: new Date(),
      });

    const deleted = build({ user: row({ status: 'deleted' }), rotate });
    await expect(deleted.service.refresh('token', context())).rejects.toThrow(/deleted/u);

    const suspended = build({ user: row({ status: 'suspended' }), rotate });
    await expect(suspended.service.refresh('token', context())).rejects.toMatchObject({
      name: 'AccountNotUsableError',
      reason: 'status',
      message: expect.stringContaining('suspended') as unknown as string,
    });
  });

  it('alerts on a sign-in from a device the account has not been seen on', async () => {
    const hasher = new PasswordHasher(new FakeConfig() as never);
    const passwordHash = await hasher.hash(PASSWORD);
    const sendSecurityAlert = vi.fn((_recipient: unknown, _description: string, _at: Date) =>
      Promise.resolve(),
    );

    const service = new AuthenticationService(
      {
        findOne: () => Promise.resolve({ userId: USER_ID, passwordHash }),
        update: () => Promise.resolve({ affected: 1 }),
      } as never,
      { findByEmail: () => Promise.resolve(row()), emailOf: () => EMAIL } as never,
      hasher,
      {
        open: () =>
          Promise.resolve({
            sessionId: SESSION_ID,
            refreshToken: 'r',
            refreshTokenExpiresAt: new Date(),
            newDevice: true,
          }),
      } as never,
      { build: () => Promise.resolve({ user: {}, tokens: {} }) } as never,
      new FakeConfig() as never,
      { sendSecurityAlert } as never,
      // P12: the MFA gate and the `AUTH-8` trail. `challengeFor` answering null
      // is "no second factor enrolled", which is what every case in this file
      // is about — the step-up itself is `mfa.test.ts`.
      { challengeFor: () => Promise.resolve(null) } as never,
      { record: () => Promise.resolve() } as never,
    );

    await service.login(EMAIL, PASSWORD, context());
    expect(sendSecurityAlert).toHaveBeenCalledOnce();
    expect(sendSecurityAlert.mock.calls[0]?.[1]).toContain('device you have not used before');
  });

  it('does not fail a valid login when the hash upgrade cannot be written', async () => {
    const hasher = new PasswordHasher(new FakeConfig() as never);
    const { hash } = await import('@node-rs/argon2');
    const weak = await hash(PASSWORD, { memoryCost: 8_192, timeCost: 1, parallelism: 1 });

    const service = new AuthenticationService(
      {
        findOne: () => Promise.resolve({ userId: USER_ID, passwordHash: weak }),
        update: () => Promise.reject(new Error('read-only replica')),
      } as never,
      { findByEmail: () => Promise.resolve(row()), emailOf: () => EMAIL } as never,
      hasher,
      {
        open: () =>
          Promise.resolve({
            sessionId: SESSION_ID,
            refreshToken: 'r',
            refreshTokenExpiresAt: new Date(),
            newDevice: false,
          }),
      } as never,
      { build: () => Promise.resolve({ user: {}, tokens: {} }) } as never,
      new FakeConfig() as never,
      { sendSecurityAlert: () => Promise.resolve() } as never,
      { challengeFor: () => Promise.resolve(null) } as never,
      { record: () => Promise.resolve() } as never,
    );

    // The old hash still verifies; the next sign-in tries the upgrade again.
    await expect(service.login(EMAIL, PASSWORD, context())).resolves.toBeDefined();
  });
});

/*
 * ---------------------------------------------------------------------------
 * AuthController
 * ---------------------------------------------------------------------------
 */

describe('AuthController', () => {
  const build = (overrides: Record<string, unknown> = {}) => {
    const fingerprint = new RequestFingerprint(keys);
    const services = {
      registration: {
        register: vi.fn((_input: unknown, _context: RequestContext) =>
          Promise.resolve({ user: {}, tokens: {} }),
        ),
      },
      authentication: {
        login: vi.fn(() => Promise.resolve({ user: {}, tokens: {} })),
        refresh: vi.fn(() => Promise.resolve({ user: {}, tokens: {} })),
        logout: vi.fn(() => Promise.resolve(1)),
      },
      verification: {
        verify: vi.fn(() => Promise.resolve(row())),
        resend: vi.fn((_email: string, _ip: string | undefined) => Promise.resolve()),
        confirmSignedOut: vi.fn((_email: string, _code: string) => Promise.resolve()),
      },
      passwords: {
        requestReset: vi.fn((_email: string, _ipHash: string | null) => Promise.resolve()),
        reset: vi.fn(() => Promise.resolve(3)),
      },
      // P12: `AUTH-6`'s restore and recovery routes live on this controller
      // because both are reached without a session.
      deletion: {
        restore: vi.fn(() => Promise.resolve({ userId: USER_ID })),
      },
      requests: {
        recordRecoveryRequest: vi.fn(() => Promise.resolve({ id: REQUEST_ID })),
      },
      notifications: {
        sendRecoveryAcknowledgement: vi.fn((_email: string, _reference: string) =>
          Promise.resolve(),
        ),
      },
      emailChange: {
        confirm: vi.fn(async () => ({
          email: 'new@example.test',
          changedAt: '2026-09-11T10:00:00.000Z',
          sessionsRevoked: 3,
        })),
      },
      ...overrides,
    };

    const controller = new AuthController(
      services.registration as never,
      services.authentication as never,
      services.verification as never,
      services.passwords as never,
      new UserStore({} as never, cipher, blindIndex),
      fingerprint,
      services.deletion as never,
      services.emailChange as never,
      services.requests as never,
      services.notifications as never,
    );
    return { controller, services };
  };

  it('registers, passing the body’s device and country into the context', async () => {
    const { controller, services } = build();
    await controller.register(httpRequest, {
      email: EMAIL,
      password: PASSWORD,
      country: 'CA',
      device: { platform: 'ios', deviceId: 'install-9' },
    } as never);

    const passed = services.registration.register.mock.calls[0]?.[1];
    expect(passed).toMatchObject({ platform: 'ios', deviceId: 'install-9', country: 'CA' });
  });

  it('verifies an address and answers with the account, not with a session', async () => {
    // A verification link that signed you in would be a magic-link login, which
    // a forwarded email would hand to its reader.
    const { controller } = build();
    const response = await controller.verifyEmail({ token: 't'.repeat(43) } as never);

    expect(response.id).toBe(USER_ID);
    expect(response).not.toHaveProperty('tokens');
    expect(response).not.toHaveProperty('accessToken');
  });

  it('answers 202 with the same body whether or not the address exists', async () => {
    const { controller, services } = build();
    const resend = await controller.resendVerification(httpRequest, { email: EMAIL } as never);
    const forgot = await controller.forgotPassword(httpRequest, { email: EMAIL } as never);

    expect(resend).toEqual({ accepted: true });
    expect(forgot).toEqual({ accepted: true });
    // The code's own service hashes the origin; the reset is handed the hash.
    expect(services.verification.resend).toHaveBeenCalledWith(EMAIL, httpRequest.ip);
    expect(services.passwords.requestReset.mock.calls[0]?.[1]).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('confirms an address with a code, signed out, without opening a session', async () => {
    const { controller, services } = build();
    expect(await controller.verifyEmailCode({ email: EMAIL, code: '123456' })).toEqual({
      accepted: true,
    });
    expect(services.verification.confirmSignedOut).toHaveBeenCalledWith(EMAIL, '123456');
  });

  it('reports how many sessions a reset and a logout ended', async () => {
    const { controller } = build();
    expect(await controller.resetPassword({ token: 't', password: PASSWORD } as never)).toEqual({
      revoked: 3,
    });
    expect(await controller.logout(httpRequest, { refreshToken: 'r' } as never)).toEqual({
      revoked: 1,
    });
  });

  it('maps every domain failure to its documented status', async () => {
    const cases: [Error, new (...args: never[]) => Error][] = [
      [new RegistrationClosedError('country'), ForbiddenException],
      [new EmailAlreadyRegisteredError(), ConflictException],
      [new InvalidCredentialsError(), UnauthorizedException],
      [new AccountNotUsableError('status', 'suspended'), ForbiddenException],
    ];

    for (const [thrown, expected] of cases) {
      const { controller } = build({
        registration: { register: () => Promise.reject(thrown) },
        authentication: { login: () => Promise.reject(thrown) },
      });
      await expect(
        controller.register(httpRequest, { email: EMAIL, password: PASSWORD } as never),
      ).rejects.toBeInstanceOf(expected);
    }
  });

  it('answers 410 for a spent verification link and a spent reset link', async () => {
    const { controller } = build({
      verification: { verify: () => Promise.reject(new SingleUseTokenRejectedError('consumed')) },
      passwords: { reset: () => Promise.reject(new SingleUseTokenRejectedError('expired')) },
    });

    await expect(controller.verifyEmail({ token: 't' } as never)).rejects.toBeInstanceOf(
      GoneException,
    );
    await expect(
      controller.resetPassword({ token: 't', password: PASSWORD } as never),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('answers 400 when the new password does not satisfy the policy', async () => {
    const { PasswordPolicyError } =
      await import('../../../src/modules/identity/crypto/password-hasher.js');
    const { controller } = build({
      passwords: { reset: () => Promise.reject(new PasswordPolicyError(12)) },
    });
    await expect(
      controller.resetPassword({ token: 't', password: 'short' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('answers 401 for every refresh failure, reuse included', async () => {
    const { controller } = build({
      authentication: { refresh: () => Promise.reject(new RefreshRejectedError('reused', true)) },
    });
    await expect(
      controller.refresh(httpRequest, { refreshToken: 'r' } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lets an error it does not own become a 500', async () => {
    const failure = new Error('the database is on fire');
    const { controller } = build({ authentication: { login: () => Promise.reject(failure) } });
    await expect(
      controller.login(httpRequest, { email: EMAIL, password: PASSWORD } as never),
    ).rejects.toBe(failure);
  });
});

/*
 * ---------------------------------------------------------------------------
 * SessionsController
 * ---------------------------------------------------------------------------
 */

describe('SessionsController', () => {
  const sessionRow = (id: string) => ({
    session: {
      id,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: new Date('2026-10-07T12:00:00.000Z'),
    },
    device: {
      id: DEVICE_ID,
      platform: 'web',
      userAgent: 'Mozilla/5.0',
      firstSeenAt: now,
      lastSeenAt: now,
    },
  });

  it('flags the caller’s own session and serialises the device', async () => {
    const controller = new SessionsController({
      listActive: () => Promise.resolve([sessionRow(SESSION_ID), sessionRow(OTHER_SESSION)]),
    } as never);

    const { sessions } = await controller.list(principal);
    expect(sessions.map((entry) => [entry.id, entry.current])).toEqual([
      [SESSION_ID, true],
      [OTHER_SESSION, false],
    ]);
    expect(sessions[0]?.device).toEqual({
      id: DEVICE_ID,
      platform: 'web',
      userAgent: 'Mozilla/5.0',
      firstSeenAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
    });
  });

  it('serialises a session with no device as null rather than an empty object', async () => {
    const controller = new SessionsController({
      listActive: () => Promise.resolve([{ ...sessionRow(SESSION_ID), device: null }]),
    } as never);
    expect((await controller.list(principal)).sessions[0]?.device).toBeNull();
  });

  it('scopes a single revocation to the caller’s own id', async () => {
    const revokeOne = vi.fn((_userId: string, _sessionId: string, _reason: string) =>
      Promise.resolve(1),
    );
    const controller = new SessionsController({ revokeOne } as never);

    expect(await controller.revokeOne(principal, { id: OTHER_SESSION })).toEqual({ revoked: 1 });
    expect(revokeOne).toHaveBeenCalledWith(USER_ID, OTHER_SESSION, 'revoked_by_user');
  });

  it('revokes everything, with no exception for the current session', async () => {
    // A user asking to be signed out everywhere means everywhere — this is the
    // button someone presses when they think another party is in their account,
    // and that party may be this session.
    const revokeAll = vi.fn((_userId: string, _reason: string) => Promise.resolve(4));
    const controller = new SessionsController({ revokeAll } as never);

    expect(await controller.revokeAll(principal)).toEqual({ revoked: 4 });
    expect(revokeAll).toHaveBeenCalledWith(USER_ID, 'revoke_all');
    expect(revokeAll.mock.calls[0]).toHaveLength(2);
  });
});
