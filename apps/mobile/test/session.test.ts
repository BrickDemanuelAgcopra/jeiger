/**
 * The session: the keychain, the single-flight refresh, and the retry rule.
 *
 * These are the three places where a mistake is invisible until it is a support
 * ticket, and none of them can be seen on a device:
 *
 * 1. **Three concurrent 401s must produce one refresh.** If they produce three,
 *    two present a refresh token the first already rotated — and `identity`
 *    treats a token presented twice as theft and revokes the whole family. The
 *    user is signed out *by their own app opening*, once, on a slow network,
 *    and it never reproduces.
 * 2. **A refused refresh signs out; a network failure does not.** Clearing the
 *    session because somebody walked into a lift is the same bug seen from the
 *    other side.
 * 3. **Both tokens are written together.** Writing only the access token leaves
 *    the spent refresh token on disk, and the *next* refresh is the theft
 *    detection firing.
 */

/*
 * The keychain, as an in-memory map.
 *
 * A mock rather than the real module because `expo-secure-store` has no
 * JavaScript implementation off-device — and because the assertions here are
 * about *what was written*, which a real keychain would hide.
 */
// `mock`-prefixed, because Jest hoists `jest.mock` above every other statement
// and refuses a factory that closes over anything else — the prefix is its
// documented opt-out for a variable the factory is known to initialise lazily.
const mockStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
  isAvailableAsync: jest.fn(async () => true),
}));

import * as SecureStore from 'expo-secure-store';

import { loadSession, saveSession } from '@/lib/session/secure-store';
import {
  accessToken,
  adoptSession,
  expiresSoon,
  forgetSession,
  hydrateSession,
  refreshSession,
  resetSessionStoreForTests,
  sessionState,
} from '@/lib/session/session-store';

/** A token pair, with an expiry the caller chooses. */
function tokens(accessExpiresInMs: number) {
  return {
    tokenType: 'Bearer' as const,
    accessToken: 'access-1',
    accessTokenExpiresAt: new Date(Date.now() + accessExpiresInMs).toISOString(),
    refreshToken: 'refresh-1',
    refreshTokenExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    sessionId: '3f25a1c0-0000-4000-8000-000000000001',
  };
}

/**
 * An `AuthenticatedUser`, complete.
 *
 * Every field, because `AuthSessionResponseSchema` is `.strict()` and the
 * client *parses* the refresh response — so a fixture missing `phone` fails
 * validation, which `performRefresh` cannot tell from a 401 and answers by
 * signing out. A fixture that is almost right is the one that makes this whole
 * suite look like the refresh is broken.
 */
const user = {
  id: '3f25a1c0-0000-4000-8000-0000000000aa',
  email: 'ada@example.org',
  phone: null,
  displayName: 'Ada',
  userType: 'consumer' as const,
  status: 'active' as const,
  emailVerified: true,
  phoneVerified: false,
  country: null,
  createdAt: new Date().toISOString(),
};

beforeEach(() => {
  mockStore.clear();
  resetSessionStoreForTests();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the keychain', () => {
  it('stores both tokens or neither', async () => {
    await saveSession({ accessToken: 'a', refreshToken: 'r' });
    expect(await loadSession()).toEqual({ accessToken: 'a', refreshToken: 'r' });

    // An access token with no refresh token is a session that dies silently in
    // fifteen minutes, so it is treated as no session at all.
    mockStore.delete('jeiger.v1.refresh_token');
    expect(await loadSession()).toBeNull();
  });

  it('writes the keys under a versioned namespace', async () => {
    await saveSession({ accessToken: 'a', refreshToken: 'r' });
    // The `v1` is what makes a format change safe: bumping it strands the old
    // entries rather than forcing every install to migrate a value it cannot
    // read.
    expect([...mockStore.keys()].every((key) => key.startsWith('jeiger.v1.'))).toBe(true);
  });

  it('resolves to no session when the keychain throws', async () => {
    const getItem = SecureStore.getItemAsync as unknown as jest.Mock;
    getItem.mockRejectedValueOnce(new Error('device is locked'));

    // A locked device, a reset keychain and an entry from a previous signing
    // identity all mean the same thing to this app.
    expect(await loadSession()).toBeNull();
  });
});

describe('hydration', () => {
  it('treats a restored access token as expired, so the first call refreshes', async () => {
    await saveSession({ accessToken: 'a', refreshToken: 'r' });

    const state = await hydrateSession();
    expect(state.status).toBe('signed-in');
    // The expiry was not persisted — a third entry that can disagree with the
    // token beside it — so it comes back as the epoch.
    expect(expiresSoon(state.tokens?.accessTokenExpiresAt ?? '')).toBe(true);
  });

  it('reports signed out when the keychain is empty', async () => {
    expect((await hydrateSession()).status).toBe('signed-out');
  });
});

describe('expiresSoon', () => {
  it('is true inside the skew window, and for an unparseable instant', () => {
    expect(expiresSoon(new Date(Date.now() + 30_000).toISOString())).toBe(true);
    expect(expiresSoon(new Date(Date.now() + 600_000).toISOString())).toBe(false);
    // Guessing "still valid" would send a dead token.
    expect(expiresSoon('not a date')).toBe(true);
  });
});

describe('the refresh', () => {
  /** A `fetch` that counts calls and answers with a fresh session. */
  function stubFetch(status = 200) {
    const calls: string[] = [];

    const fetchMock = jest.fn(async (url: unknown) => {
      calls.push(String(url));
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () =>
          status === 200
            ? JSON.stringify({ user, tokens: { ...tokens(900_000), accessToken: 'access-2' } })
            : JSON.stringify({ code: 'unauthenticated', message: 'gone', fieldErrors: [] }),
      };
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return { calls };
  }

  it('is single-flight: three concurrent callers produce one exchange', async () => {
    await adoptSession({ user, tokens: tokens(-1_000) });
    const { calls } = stubFetch();

    const [a, b, c] = await Promise.all([refreshSession(), refreshSession(), refreshSession()]);

    // The rule that matters. Three exchanges would present a rotated refresh
    // token twice and revoke the family.
    expect(calls).toHaveLength(1);
    expect(a?.accessToken).toBe('access-2');
    expect(b?.accessToken).toBe('access-2');
    expect(c?.accessToken).toBe('access-2');
  });

  it('writes both tokens, not only the access token', async () => {
    await adoptSession({ user, tokens: tokens(-1_000) });
    stubFetch();

    await refreshSession();

    // A spent refresh token left on disk is the theft detection firing on the
    // *next* refresh.
    expect(mockStore.get('jeiger.v1.access_token')).toBe('access-2');
    expect(mockStore.get('jeiger.v1.refresh_token')).toBe('refresh-1');
  });

  it('signs out when the server refuses', async () => {
    await adoptSession({ user, tokens: tokens(-1_000) });
    stubFetch(401);

    expect(await refreshSession()).toBeNull();
    expect(sessionState().status).toBe('signed-out');
    expect(mockStore.size).toBe(0);
  });

  it('keeps the session when the network fails', async () => {
    await adoptSession({ user, tokens: tokens(-1_000) });
    globalThis.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;

    expect(await refreshSession()).toBeNull();
    // Walking into a lift must not sign anybody out.
    expect(sessionState().status).toBe('signed-in');
  });

  it('does not refresh a token that is still good', async () => {
    await adoptSession({ user, tokens: tokens(900_000) });
    const { calls } = stubFetch();

    expect(await accessToken()).toBe('access-1');
    expect(calls).toHaveLength(0);
  });

  it('refreshes proactively inside the skew window', async () => {
    await adoptSession({ user, tokens: tokens(10_000) });
    const { calls } = stubFetch();

    expect(await accessToken()).toBe('access-2');
    expect(calls).toHaveLength(1);
  });
});

describe('signing out', () => {
  it('clears the keychain and publishes signed out', async () => {
    await adoptSession({ user, tokens: tokens(900_000) });
    expect(mockStore.size).toBe(2);

    await forgetSession();

    expect(mockStore.size).toBe(0);
    expect(sessionState()).toMatchObject({ status: 'signed-out', user: null, tokens: null });
  });
});
