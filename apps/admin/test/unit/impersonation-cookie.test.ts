/**
 * The impersonation marker `jga_imp` (`AUTH-7`; TASK-199b).
 *
 * While it is set, `POST /api/auth/refresh` answers 409, so its lifecycle is
 * the guarantee: set with the refresh cookie's flags and path when an
 * impersonation is adopted, and removed at that path when the operator's
 * session is written back (end impersonation) and when the session is cleared
 * (sign-out through `POST /api/auth/logout`). A delete at the wrong path is a
 * no-op, which would leave the console unable to refresh after it ends.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Flags = Record<string, unknown>;

const jar = vi.hoisted(() => ({
  set: [] as { name: string; value: string; flags: Flags }[],
  deleted: [] as unknown[],
  present: new Set<string>(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.present.has(name) ? { name, value: '1' } : undefined),
    has: (name: string) => jar.present.has(name),
    set: (name: string, value: string, flags: Flags) => {
      jar.set.push({ name, value, flags });
    },
    delete: (entry: unknown) => {
      jar.deleted.push(entry);
    },
  }),
}));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ NEXT_PUBLIC_SITE_URL: 'https://admin.jeiger.com' }),
}));

const { adoptImpersonation, clearSession, isImpersonating, writeSession } =
  await import('@/lib/server/session');

const IN_TEN_MINUTES = new Date(Date.now() + 10 * 60_000).toISOString();

const MARKER_AT_ITS_PATH = { name: 'jga_imp', path: '/api/auth' };

describe('the jga_imp impersonation marker', () => {
  beforeEach(() => {
    jar.set = [];
    jar.deleted = [];
    jar.present = new Set();
  });

  it('is set on adopting an impersonation: HttpOnly, Secure, Lax, Path=/api/auth', async () => {
    await adoptImpersonation({
      accessToken: 'subject-access',
      accessTokenExpiresAt: IN_TEN_MINUTES,
    });

    const marker = jar.set.find((cookie) => cookie.name === 'jga_imp');
    expect(marker?.value).toBe('1');
    expect(marker?.flags).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/auth',
    });
    expect(marker?.flags['maxAge']).toBeGreaterThan(0);
  });

  it('is removed at its path when the operator session is written back', async () => {
    await writeSession({
      user: {
        id: '0b0c4d1e-7f2a-4c3b-9d8e-1f2a3b4c5d6e',
        email: null,
        phone: null,
        displayName: 'Console Operator',
        userType: 'consumer',
        status: 'active',
        emailVerified: true,
        phoneVerified: false,
        country: null,
        createdAt: '2026-10-01T00:00:00.000Z',
      },
      tokens: {
        tokenType: 'Bearer',
        accessToken: 'operator-access',
        accessTokenExpiresAt: IN_TEN_MINUTES,
        refreshToken: 'operator-refresh',
        refreshTokenExpiresAt: IN_TEN_MINUTES,
        sessionId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
      },
    });

    expect(jar.deleted).toContainEqual(MARKER_AT_ITS_PATH);
  });

  it('is removed at its path when the session is cleared, as sign-out does', async () => {
    await clearSession();
    expect(jar.deleted).toContainEqual(MARKER_AT_ITS_PATH);
  });

  it('is what isImpersonating reads', async () => {
    expect(await isImpersonating()).toBe(false);
    jar.present.add('jga_imp');
    expect(await isImpersonating()).toBe(true);
  });
});
