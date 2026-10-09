/**
 * Affiliate links on the phone (TASK-106s · `MON-4`; ADR-164 §3, PRD §12 q1139).
 *
 * The OS delivers a universal link, which no e2e here can make it do, so the
 * parts a device would prove are held here:
 *
 * - **The parse.** The shared `https://jeiger.com/a/<code>` (and `jeiger://a/…`)
 *   becomes `/a/<code>`, and `app/a/[code].tsx` is the file that path opens.
 * - **The click carries no `Authorization` header**, a code that cannot be one
 *   is never sent, and the API's ends become `unavailable` or `failed`.
 * - **The kept ids**: in the secure store, in contracts' format, several, each
 *   until its window closes — and a click kept while a claim is in flight is
 *   not erased by the claim writing back its remainder.
 * - **The claim**: at every `adoptSession` (sign-in, registration, MFA, phone,
 *   refresh) and at once when signed in; answered ids dropped, unanswered kept.
 * - **The screen**: follows once, replaces itself with the target, says one
 *   sentence when it cannot, and tries a failed link again.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { affiliateLinkPath, parseKeptAffiliateClicks } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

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

const mockRouter = { replace: jest.fn() };
let mockParams: { code?: string } = {};
jest.mock('expo-router', () => ({
  router: { replace: (...args: unknown[]) => mockRouter.replace(...args) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { AFFILIATE_LINK_COPY } from '@/lib/affiliate-copy';
import {
  affiliateClicksSettled,
  claimKeptClicks,
  followAffiliateLink,
} from '@/lib/affiliate-clicks';
import { APP_SCHEME, pathFromDeepLink } from '@/lib/deep-links';
import { adoptSession, resetSessionStoreForTests } from '@/lib/session/session-store';
import AffiliateLinkScreen from '../app/a/[code]';

const SITE = 'https://jeiger.test';
const KEY = 'jeiger.v1.affiliate_clicks';
const DAY = 86_400_000;
const CODE = 'ABCDEFGHJK';
const ID = (n: number): string => `0b6c0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRODUCT = '0b6c0000-0000-4000-8000-0000000000aa';
const VENUE = '0b6c0000-0000-4000-8000-0000000000bb';

const fetchMock = jest.fn();
const signedOut = async (): Promise<string | null> => null;

function answer(status: number, body: unknown = null): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function click(n: number, targetKind: 'product' | 'venue' = 'product', days = 30) {
  return {
    clickId: ID(n),
    targetKind,
    targetId: targetKind === 'product' ? PRODUCT : VENUE,
    expiresAt: new Date(Date.now() + days * DAY).toISOString(),
  };
}

/** The call at `index`: its path, method, body and headers. */
function call(index: number) {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  const headers = Object.fromEntries(
    Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  return {
    path: new URL(url).pathname,
    method: init.method,
    body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
    headers,
  };
}

/** An answer the test releases when it chooses. */
function deferred(): { promise: Promise<Response>; resolve: (value: Response) => void } {
  const held: { settle?: (value: Response) => void } = {};
  const promise = new Promise<Response>((settle) => {
    held.settle = settle;
  });
  return { promise, resolve: (value) => held.settle?.(value) };
}

const keptIds = (): string[] =>
  parseKeptAffiliateClicks(mockStore.get(KEY), Date.now()).map((kept) => kept.clickId);

function keep(...ns: number[]): void {
  const seconds = Math.floor((Date.now() + 30 * DAY) / 1_000);
  mockStore.set(KEY, ns.map((n) => `${ID(n)}.${seconds}`).join(','));
}

beforeEach(async () => {
  await affiliateClicksSettled();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  mockStore.clear();
  mockRouter.replace.mockReset();
  mockParams = {};
  resetSessionStoreForTests();
});

describe('the universal link', () => {
  it('opens /a/<code> from both surfaces of the shared address, and not from another origin', () => {
    const path = affiliateLinkPath(CODE);
    expect(pathFromDeepLink(`${SITE}${path}`, SITE)).toBe(path);
    expect(pathFromDeepLink(`${APP_SCHEME}:/${path}`, SITE)).toBe(path);
    expect(pathFromDeepLink(`https://evil.example${path}`, SITE)).toBeNull();
  });

  it('has a screen at the path the contract builds', () => {
    // Expo Router maps the path to the file, and its typed routes are not
    // checked in CI (q687): a moved file would open "not found" for every link.
    const [, prefix] = /^\/([^/]+)\//u.exec(affiliateLinkPath(CODE)) ?? [];
    expect(existsSync(join(__dirname, '..', 'app', String(prefix), '[code].tsx'))).toBe(true);
  });

  it('is claimed in the iOS association the web serves', () => {
    const source = readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'web',
        'src',
        'app',
        '.well-known',
        'apple-app-site-association',
        'route.ts',
      ),
      'utf8',
    );
    expect(source).toContain("'/a/*',");
  });

  it('speaks the web’s words, word for word', () => {
    const en = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'web', 'messages', 'en.json'), 'utf8'),
    ) as { affiliateLink: typeof AFFILIATE_LINK_COPY };
    expect(AFFILIATE_LINK_COPY).toEqual(en.affiliateLink);
  });
});

describe('followAffiliateLink', () => {
  it('never asks about a code that cannot be one', async () => {
    for (const code of [undefined, '', 'short', 'ABCDEFGHJI', `${CODE}X`, '../admin']) {
      // oxlint-disable-next-line no-await-in-loop -- one answer per code, in order.
      await expect(followAffiliateLink(code, signedOut)).resolves.toEqual({ kind: 'unavailable' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('records the click with no Authorization header, keeps its id and lands on the product', async () => {
    fetchMock.mockResolvedValueOnce(answer(201, click(1)));

    await expect(followAffiliateLink('abcde-fghjk', signedOut)).resolves.toEqual({
      kind: 'ok',
      path: `/products/${PRODUCT}`,
    });

    const sent = call(0);
    expect(sent).toMatchObject({
      path: '/api/v1/affiliate-clicks',
      method: 'POST',
      body: { code: CODE, surface: 'phone' },
    });
    expect(Object.keys(sent.headers)).not.toContain('authorization');
    expect(keptIds()).toEqual([ID(1)]);
    // The window the API fixed, to the second.
    const [kept] = parseKeptAffiliateClicks(mockStore.get(KEY), Date.now());
    expect(Math.abs((kept?.expiresAt ?? 0) - (Date.now() + 30 * DAY))).toBeLessThan(2_000);
  });

  it('lands a venue link on /businesses/:id and keeps the clicks already held, newest last', async () => {
    keep(1, 2);
    fetchMock.mockResolvedValueOnce(answer(201, click(3, 'venue')));
    await expect(followAffiliateLink(CODE, signedOut)).resolves.toEqual({
      kind: 'ok',
      path: `/businesses/${VENUE}`,
    });
    expect(keptIds()).toEqual([ID(1), ID(2), ID(3)]);
  });

  it('claims at once when signed in, and keeps nothing it has claimed', async () => {
    fetchMock.mockResolvedValueOnce(answer(201, click(1))).mockResolvedValueOnce(answer(204));

    await followAffiliateLink(CODE, async () => 'access-token');
    await affiliateClicksSettled();

    expect(Object.keys(call(0).headers)).not.toContain('authorization');
    expect(call(1)).toMatchObject({
      path: `/api/v1/affiliate-clicks/${ID(1)}/claim`,
      method: 'POST',
      body: {},
    });
    expect(call(1).headers['authorization']).toBe('Bearer access-token');
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('says unavailable for every link the API will not follow, and keeps nothing', async () => {
    for (const status of [404, 403]) {
      fetchMock.mockResolvedValueOnce(
        answer(status, { code: 'not_found', message: 'no', details: { reason: 'unknown_code' } }),
      );
      // oxlint-disable-next-line no-await-in-loop -- each call takes the next planted answer.
      await expect(followAffiliateLink(CODE, signedOut)).resolves.toEqual({ kind: 'unavailable' });
    }
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('says failed when the API could not be asked or answered nonsense', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer(503, { code: 'unavailable', message: 'down' }))
      .mockResolvedValueOnce(answer(429, { code: 'rate_limited', message: 'slow' }))
      .mockResolvedValueOnce(answer(201, { clickId: 'nope' }));
    for (let n = 0; n < 4; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each call takes the next planted answer.
      await expect(followAffiliateLink(CODE, signedOut)).resolves.toEqual({ kind: 'failed' });
    }
    expect(mockStore.has(KEY)).toBe(false);
  });
});

describe('claiming at sign-in', () => {
  const session = (accessToken: string) => ({
    user: {
      id: ID(99),
      email: 'a@jeiger.test',
      displayName: 'A',
      roles: [],
    } as unknown as Parameters<typeof adoptSession>[0]['user'],
    tokens: {
      tokenType: 'Bearer' as const,
      accessToken,
      refreshToken: 'refresh',
      accessTokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + DAY).toISOString(),
      sessionId: 'session',
    },
  });

  it('claims every kept click with the new token when a session is adopted, then forgets them', async () => {
    keep(1, 2);
    fetchMock.mockResolvedValue(answer(204));

    await adoptSession(session('fresh-token'));
    await affiliateClicksSettled();

    const claimed = fetchMock.mock.calls.map((_, index) => call(index));
    expect(claimed.map((sent) => sent.path).toSorted()).toEqual([
      `/api/v1/affiliate-clicks/${ID(1)}/claim`,
      `/api/v1/affiliate-clicks/${ID(2)}/claim`,
    ]);
    expect(claimed.every((sent) => sent.headers['authorization'] === 'Bearer fresh-token')).toBe(
      true,
    );
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('keeps only a click the API could not be asked about', async () => {
    keep(1, 2, 3, 4);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes(ID(1))) return answer(204);
      if (url.includes(ID(2))) return answer(410, { code: 'gone', message: 'closed' });
      if (url.includes(ID(3))) return answer(502, { code: 'bad_gateway', message: 'down' });
      throw new TypeError('Network request failed');
    });

    await claimKeptClicks('token');
    expect(keptIds()).toEqual([ID(3), ID(4)]);
  });

  it('asks nothing when nothing is kept, and clears an unreadable or closed entry', async () => {
    await claimKeptClicks('token');
    expect(fetchMock).not.toHaveBeenCalled();

    mockStore.set(KEY, `garbage,${ID(1)}.1`);
    await claimKeptClicks('token');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('never waits on a claim: a sign-in finishes while the API is still answering', async () => {
    keep(1);
    const claim = deferred();
    fetchMock.mockImplementationOnce(() => claim.promise);

    await expect(adoptSession(session('t'))).resolves.toBeUndefined();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(keptIds()).toEqual([ID(1)]);

    claim.resolve(answer(204));
    await affiliateClicksSettled();
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('does not erase a click kept while a claim is in flight', async () => {
    keep(1);
    const claim = deferred();
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/claim') ? claim.promise : answer(201, click(2)),
    );

    const claiming = claimKeptClicks('token');
    const following = followAffiliateLink(CODE, signedOut);
    // Let the follow's request go out while the claim still waits.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    claim.resolve(answer(204));
    await claiming;
    await following;

    expect(keptIds()).toEqual([ID(2)]);
  });
});

describe('app/a/[code]', () => {
  async function open(code: string): Promise<void> {
    mockParams = { code };
    await render(
      <ThemeProvider>
        <AffiliateLinkScreen />
      </ThemeProvider>,
    );
  }

  it('follows once and replaces itself with the target', async () => {
    fetchMock.mockResolvedValueOnce(answer(201, click(1)));
    await open(CODE);
    expect(screen.getByTestId('affiliate-link-following')).toBeTruthy();

    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(`/products/${PRODUCT}`));
    await act(async () => {
      await affiliateClicksSettled();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(keptIds()).toEqual([ID(1)]);
  });

  it('says one sentence for a link that cannot be followed, with no retry', async () => {
    await open('nonsense');
    expect(await screen.findByTestId('affiliate-link-unavailable')).toHaveTextContent(
      AFFILIATE_LINK_COPY.ends.unavailable,
    );
    expect(screen.getByText(AFFILIATE_LINK_COPY.heading)).toBeTruthy();
    expect(screen.queryByTestId('affiliate-link-retry')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('affiliate-link-browse'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/search');
  });

  it('tries a failed link again', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(503, { code: 'unavailable', message: 'down' }))
      .mockResolvedValueOnce(answer(201, click(1, 'venue')));
    await open(CODE);
    expect(await screen.findByTestId('affiliate-link-failed')).toHaveTextContent(
      AFFILIATE_LINK_COPY.ends.failed,
    );

    await fireEvent.press(screen.getByTestId('affiliate-link-retry'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(`/businesses/${VENUE}`));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
