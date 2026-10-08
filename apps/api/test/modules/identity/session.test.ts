/* oxlint-disable no-await-in-loop -- the status sweep walks three account
   states one at a time so a failure names which one. */
/**
 * The revocation cache and the identity port.
 *
 * `SessionService` itself is exercised against a real PostgreSQL in
 * `test/integration/identity.integration.test.ts`, because everything that
 * matters about it — a conditional `UPDATE … WHERE used_at IS NULL` deciding a
 * race, a transaction rolling back — is a property of the database rather than
 * of the TypeScript. What is unit-tested here is the part that has a decision
 * in it and no database: the Redis marker's fail-open behaviour, and the order
 * `IdentityService.authenticate` does its three checks in.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  RevocationCache,
  revocationKey,
} from '../../../src/modules/identity/session/revocation-cache.js';
import {
  AuthenticationFailedError,
  IdentityService,
} from '../../../src/modules/identity/identity.service.js';
import { REVOCATION_PREFIX } from '../../../src/modules/identity/identity.constants.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import type { AccessTokenClaims } from '../../../src/modules/identity/tokens/access-token.service.js';

const SESSION = '99999999-2222-4333-8444-555555555555';
const USER = '11111111-2222-4333-8444-555555555555';

/** The three methods `RevocationCache` uses, backed by a Map. */
class Cache {
  readonly store = new Map<string, string>();
  failing = false;
  calls: string[] = [];

  async get(key: string): Promise<string | null> {
    this.calls.push(`get ${key}`);
    if (this.failing) throw new Error('redis is down');
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, _token: 'EX', seconds: number): Promise<'OK'> {
    this.calls.push(`set ${key} ${String(seconds)}`);
    if (this.failing) throw new Error('redis is down');
    this.store.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.calls.push(`del ${key}`);
    if (this.failing) throw new Error('redis is down');
    return this.store.delete(key) ? 1 : 0;
  }
}

const cacheFor = (): { cache: Cache; revocations: RevocationCache } => {
  const cache = new Cache();
  return { cache, revocations: new RevocationCache(cache) };
};

describe('RevocationCache', () => {
  it('keys the marker under a versioned prefix', () => {
    expect(revocationKey(SESSION)).toBe(`${REVOCATION_PREFIX}:${SESSION}`);
    expect(REVOCATION_PREFIX).toMatch(/:v\d+$/u);
  });

  it('marks a session revoked and reports it', async () => {
    const { revocations } = cacheFor();
    expect(await revocations.isRevoked(SESSION)).toBe(false);
    await revocations.revoke(SESSION, 900);
    expect(await revocations.isRevoked(SESSION)).toBe(true);
  });

  it('sets a TTL, so the entry disappears once no token can name the session', async () => {
    const { cache, revocations } = cacheFor();
    await revocations.revoke(SESSION, 900);
    expect(cache.calls).toContain(`set ${revocationKey(SESSION)} 900`);
  });

  it('never writes a zero or negative TTL, which Redis rejects', async () => {
    const { cache, revocations } = cacheFor();
    await revocations.revoke(SESSION, 0);
    expect(cache.calls).toContain(`set ${revocationKey(SESSION)} 1`);
  });

  it('fails open when Redis is unreachable', async () => {
    // The considered trade: failing closed turns a Redis blip into a total
    // authentication outage, while failing open costs at most one access-token
    // lifetime of continued access for a session revoked during the outage —
    // and refresh, which is a PostgreSQL read, is already dead.
    const { cache, revocations } = cacheFor();
    await revocations.revoke(SESSION, 900);
    cache.failing = true;
    expect(await revocations.isRevoked(SESSION)).toBe(false);
  });

  it('does not throw when the marker cannot be written', async () => {
    // The session row in PostgreSQL is already revoked; failing here would turn
    // a cache outage into "you cannot log out".
    const { cache, revocations } = cacheFor();
    cache.failing = true;
    await expect(revocations.revoke(SESSION, 900)).resolves.toBeUndefined();
    await expect(revocations.clear(SESSION)).resolves.toBeUndefined();
  });

  it('clears a marker when a session is opened', async () => {
    const { cache, revocations } = cacheFor();
    await revocations.revoke(SESSION, 900);
    await revocations.clear(SESSION);
    expect(cache.store.size).toBe(0);
  });
});

describe('IdentityService.authenticate', () => {
  const claims: AccessTokenClaims = {
    userId: USER,
    sessionId: SESSION,
    userType: 'consumer',
    emailVerified: true,
    tokenId: 'jti',
    impersonatedBy: null,
    expiresAt: new Date(Date.now() + 900_000),
  };

  const activeUser = {
    id: USER,
    userType: 'consumer',
    status: 'active',
    emailVerifiedAt: new Date(),
  } as User;

  const build = (options: {
    verify?: () => Promise<AccessTokenClaims>;
    revoked?: boolean;
    user?: User | null;
    /** P13: what `RbacService.rolesOf` answers, or a rejection. */
    roles?: () => Promise<readonly string[]>;
  }) => {
    const verify = vi.fn(options.verify ?? (() => Promise.resolve(claims)));
    const isRevoked = vi.fn(() => Promise.resolve(options.revoked ?? false));
    // `'user' in options` rather than `??`: an explicit `null` means "the
    // account is gone", which `?? activeUser` would silently turn back into a
    // live account.
    const findById = vi.fn(() => Promise.resolve('user' in options ? options.user : activeUser));

    const rolesOf = vi.fn(options.roles ?? (() => Promise.resolve([] as readonly string[])));

    const service = new IdentityService(
      { verify } as never,
      { isRevoked } as never,
      { findById } as never,
      { rolesOf } as never,
    );
    return { service, verify, isRevoked, findById, rolesOf };
  };

  it('returns a principal shaped for every reader written before P10', async () => {
    const { service } = build({});
    const principal = await service.authenticate('token');

    // `AdminGuard` reads roles, `buildFlagContext` reads id and userType,
    // `current-user.ts` reads id, and P11's `profile` module reads
    // `phoneVerified` — which is why it is on the principal rather than behind a
    // second query into `users`.
    expect(principal).toEqual({
      id: USER,
      userType: 'consumer',
      status: 'active',
      emailVerified: true,
      phoneVerified: true,
      sessionId: SESSION,
      roles: [],
      impersonatedBy: null,
    });
  });

  it('carries the roles the RBAC engine answers with (P13)', async () => {
    const { service, rolesOf } = build({
      roles: () => Promise.resolve(['trust_safety'] as readonly string[]),
    });
    expect((await service.authenticate('token')).roles).toEqual(['trust_safety']);
    expect(rolesOf).toHaveBeenCalledWith(USER);
  });

  it('fails closed to no roles when the role store cannot be reached', async () => {
    // The asymmetry with `RevocationCache`, which fails *open*: an unreachable
    // revocation marker that refused every request would turn a Redis blip into
    // an outage, whereas an unreachable role store that granted roles would hand
    // out administrative power during exactly that incident.
    const { service } = build({ roles: () => Promise.reject(new Error('redis is down')) });
    expect((await service.authenticate('token')).roles).toEqual([]);
  });

  it('carries the account’s home brand off the row it already read (TASK-107b)', async () => {
    const brand = 'acacacac-0000-4000-8000-000000000001';
    const { service, findById } = build({ user: { ...activeUser, homeBrandId: brand } as User });
    expect((await service.authenticate('token')).homeBrandId).toBe(brand);
    expect(findById).toHaveBeenCalledTimes(1);
    const core = build({ user: { ...activeUser, homeBrandId: null } as User });
    expect((await core.service.authenticate('token')).homeBrandId).toBeNull();
  });

  it('carries the impersonating operator straight off the token', async () => {
    const { service } = build({
      verify: () => Promise.resolve({ ...claims, impersonatedBy: 'operator-1' }),
    });
    expect((await service.authenticate('token')).impersonatedBy).toBe('operator-1');
  });

  it('checks the signature before spending a Redis round trip or a query', async () => {
    const { service, isRevoked, findById } = build({
      verify: () => Promise.reject(new Error('bad signature')),
    });

    await expect(service.authenticate('token')).rejects.toThrow(AuthenticationFailedError);
    expect(isRevoked).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
  });

  it('refuses a revoked session without reading the account', async () => {
    const { service, findById } = build({ revoked: true });
    await expect(service.authenticate('token')).rejects.toMatchObject({
      failure: 'session_revoked',
    });
    expect(findById).not.toHaveBeenCalled();
  });

  it('refuses an account that no longer exists', async () => {
    const { service } = build({ user: null });
    await expect(service.authenticate('token')).rejects.toMatchObject({
      failure: 'account_unknown',
    });
  });

  it('refuses a suspended, banned or deleted account on the very next request', async () => {
    // The reason the token carries an id rather than a copy of the account's
    // state: an enforcement action takes effect now, not at the token's expiry.
    for (const status of ['suspended', 'banned', 'deleted'] as const) {
      const { service } = build({ user: { ...activeUser, status } as User });
      await expect(service.authenticate('token')).rejects.toMatchObject({
        failure: 'account_not_active',
      });
    }
  });

  it('reports the account state from the row, not from the token', async () => {
    // A token minted before verification must not keep claiming `ver: true`
    // after the address is verified, nor the reverse.
    const { service } = build({ user: { ...activeUser, emailVerifiedAt: null } as User });
    expect((await service.authenticate('token')).emailVerified).toBe(false);
  });
});
