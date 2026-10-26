/**
 * TASK-180 (d): a card action's reply is `ProductActionResponse`, and the phone
 * parses it as one.
 *
 * `recordProductAction` parsed `POST /products/:id/actions` with
 * `ProductStatsSchema`, so every successful like, wishlist, share and visit
 * threw "The server sent something this version of the app cannot read." and
 * the screen drew that instead of its confirmation. Every screen test mocks
 * `@/lib/api/feed` whole, which is why nothing saw it; this one drives the real
 * function over a stubbed `fetch`.
 */

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
  isAvailableAsync: jest.fn(async () => true),
}));

import { describeError } from '@/lib/api/describe';
import { recordProductAction } from '@/lib/api/feed';

const PRODUCT = '0b6c0000-0000-4000-8000-0000000000aa';
const fetchMock = jest.fn();

function answer(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe('recordProductAction', () => {
  it.each(['like', 'wishlist', 'share'] as const)(
    'accepts the server’s reply to a %s',
    async (type) => {
      fetchMock.mockResolvedValueOnce(answer({ recorded: true, type }));
      await expect(recordProductAction(PRODUCT, { type })).resolves.toBeUndefined();

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(new URL(url).pathname).toMatch(new RegExp(`/products/${PRODUCT}/actions$`, 'u'));
      expect(init.method).toBe('POST');
    },
  );

  it('accepts a visit’s reply, which carries the URL to open', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({ recorded: true, type: 'visit', url: 'https://shop.example/blend' }),
    );
    await expect(recordProductAction(PRODUCT, { type: 'visit' })).resolves.toBeUndefined();
  });

  it('still refuses a reply that is not the action’s — the stats shape it used to expect', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({ productId: PRODUCT, likes: 1, wishlists: 0, lastAggregatedAt: null }),
    );
    // What the screen draws is `describeError(caught)`, so that is what is asserted.
    const caught: unknown = await recordProductAction(PRODUCT, { type: 'like' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(describeError(caught)).toBe(
      'The server sent something this version of the app cannot read.',
    );
  });
});
