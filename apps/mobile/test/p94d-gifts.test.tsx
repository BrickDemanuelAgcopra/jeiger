/**
 * Gifts on the phone, TASK-094d (`HOME-5`, `COL-2`, `PAY-3`).
 *
 * What the phone decides: which wishlist rows offer "Gift this" and which
 * checkout they open (the web's card step, q474/q688), the two lists, a cancel
 * that is confirmed before it refunds, and that every path the seeded gift
 * copy links to has a screen here.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  GIFT_STATUSES,
  RECEIVED_GIFTS_PATH,
  SENT_GIFTS_PATH,
  SentGiftListSchema,
  receivedGiftPath,
  type Collection,
  type CollectionItem,
  type SentGift,
} from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

const mockProduct = jest.fn();
jest.mock('@/lib/api/discovery', () => ({ product: (...a: unknown[]) => mockProduct(...a) }));

const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...a: unknown[]) => mockBrowser(...a),
}));

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    router: { push: jest.fn() },
    Link: ({ children }: { children: React.ReactNode }) => children,
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => effect(), [effect]);
    },
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { CollectionItems } from '@/components/collections/CollectionItems';
import { pathFromDeepLink } from '@/lib/deep-links';
import { cancelGift, giftCheckoutUrl, sentGifts } from '@/lib/api/gifts';
import { sharedCollection, sharedCollectionItems } from '@/lib/api/content';
import { GIFT_STATUS_LABEL } from '@/lib/gift-copy';
import SentGiftsScreen from '../app/gifts/sent';

const ID = (n: number): string => `9a111111-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST = ID(1);

function item(n: number, entityType: CollectionItem['entityType']): CollectionItem {
  return {
    id: ID(100 + n),
    collectionId: LIST,
    entityType,
    entityId: ID(200 + n),
    note: null,
    position: n,
    addedBy: ID(9),
    createdAt: '2026-09-01T00:00:00.000Z',
  } as CollectionItem;
}

function sent(overrides: Partial<SentGift> = {}): SentGift {
  return {
    id: ID(300),
    productId: ID(201),
    productName: 'Candle',
    businessId: ID(400),
    businessName: 'Wick & Co',
    currency: 'GBP',
    status: 'active',
    expiresAt: null,
    redeemedAt: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    price: 2_500,
    giftFee: 150,
    total: 2_650,
    recipientKind: 'wishlist',
    recipientLabel: 'Alex',
    cancellable: true,
    ...overrides,
  };
}

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  mockApi.mockReset();
  mockProduct.mockReset();
  mockBrowser.mockReset().mockResolvedValue({ type: 'dismiss' });
});

describe('the API layer', () => {
  it('reads sent gifts parsed with the wire schema, and cancels with a POST', async () => {
    mockApi.mockResolvedValueOnce({ items: [] });
    await sentGifts();
    expect(mockApi).toHaveBeenCalledWith({ path: '/me/gifts/sent' }, SentGiftListSchema);

    mockApi.mockResolvedValueOnce({ id: ID(300), status: 'refunded' });
    await expect(cancelGift(ID(300))).resolves.toBe('refunded');
    expect(mockApi.mock.calls[1]?.[0]).toEqual({
      method: 'POST',
      path: `/me/gifts/${ID(300)}/cancel`,
    });
  });

  it('opens the web checkout addressed to the wishlist row', () => {
    const url = new URL(giftCheckoutUrl(ID(201), { collectionId: LIST, itemId: ID(101) }));
    expect(url.pathname).toBe('/gifts/new');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      productId: ID(201),
      collectionId: LIST,
      itemId: ID(101),
    });
  });

  it('reads a share link by its slug, encoded', async () => {
    mockApi.mockResolvedValueOnce({});
    await sharedCollection('a/b');
    expect(mockApi.mock.calls[0]?.[0]).toEqual({ path: '/collections/shared/a%2Fb' });
  });

  it('reads a shared list’s items by its slug, never by its id', async () => {
    // An unlisted list is not readable by id: `/collections/:id/items` refused
    // everybody the link was sent to (the device run that found it, P94d).
    mockApi.mockResolvedValueOnce({ items: [] });
    await sharedCollectionItems('a/b');
    expect(mockApi.mock.calls[0]?.[0]).toEqual({ path: '/collections/shared/a%2Fb/items' });
  });
});

describe('the paths the gift copy and a share link use', () => {
  it('each lands on a screen file', () => {
    const app = join(__dirname, '..', 'app');
    // The seeded copy's two links (`gift-copy.ts` builds them from these constants).
    expect(pathFromDeepLink(`jeiger:/${SENT_GIFTS_PATH}`)).toBe('/gifts/sent');
    expect(existsSync(join(app, 'gifts', 'sent.tsx'))).toBe(true);
    expect(pathFromDeepLink(`jeiger:/${receivedGiftPath(ID(1))}`)).toBe(receivedGiftPath(ID(1)));
    expect(existsSync(join(app, 'gifts', 'received', '[giftId].tsx'))).toBe(true);
    expect(existsSync(join(app, 'gifts', 'received', 'index.tsx'))).toBe(true);
    expect(RECEIVED_GIFTS_PATH).toBe('/gifts/received');
    // A friend's share link, as the universal link hands it over.
    expect(pathFromDeepLink('https://jeiger.app/c/abcdEFGH1234', 'https://jeiger.app')).toBe(
      '/c/abcdEFGH1234',
    );
    expect(existsSync(join(app, 'c', '[shareSlug].tsx'))).toBe(true);
  });

  it('names every status in words, never as an enum', () => {
    for (const status of GIFT_STATUSES) {
      expect(GIFT_STATUS_LABEL[status]).toMatch(/^[A-Z][a-z]/u);
      expect(GIFT_STATUS_LABEL[status]).not.toBe(status);
    }
  });
});

describe('CollectionItems', () => {
  const rows = [item(1, 'product'), item(2, 'business'), item(3, 'product')];

  it('offers "Gift this" on a named product of somebody else’s Wishlist, opening the web checkout', async () => {
    mockProduct.mockImplementation((id: string) =>
      id === ID(201) ? Promise.resolve({ name: 'Candle' }) : Promise.reject(new Error('gone')),
    );
    const list: Pick<Collection, 'id' | 'kind' | 'relation'> = {
      id: LIST,
      kind: 'wishlist',
      relation: 'viewer',
    };
    await draw(<CollectionItems list={list} items={rows} gift="allow" />);

    await screen.findByText('Candle');
    // The unresolvable product is named as gone and offered nothing; the place is never giftable.
    expect(screen.getByText('No longer available')).toBeTruthy();
    expect(screen.queryByTestId(`wishlist-gift-${ID(103)}`)).toBeNull();
    expect(screen.queryByTestId(`wishlist-gift-${ID(102)}`)).toBeNull();

    await fireEvent.press(screen.getByLabelText('Gift Candle'));
    const url = new URL(String(mockBrowser.mock.calls[0]?.[0]));
    expect(url.searchParams.get('productId')).toBe(ID(201));
    expect(url.searchParams.get('collectionId')).toBe(LIST);
    expect(url.searchParams.get('itemId')).toBe(ID(101));
  });

  it('offers nothing on your own Wishlist, or where gift.send hides it', async () => {
    mockProduct.mockResolvedValue({ name: 'Candle' });
    await draw(
      <CollectionItems
        list={{ id: LIST, kind: 'wishlist', relation: 'owner' }}
        items={rows}
        gift="allow"
      />,
    );
    await waitFor(() => expect(screen.getAllByText('Candle')).toHaveLength(2));
    expect(screen.queryByText('Gift this')).toBeNull();

    await draw(
      <CollectionItems
        list={{ id: LIST, kind: 'wishlist', relation: 'viewer' }}
        items={rows}
        gift="hide"
      />,
    );
    await waitFor(() => expect(screen.getAllByText('Candle')).toHaveLength(2));
    expect(screen.queryByText('Gift this')).toBeNull();
  });
});

describe('the sent list', () => {
  it('confirms before it refunds, then re-reads the list', async () => {
    mockApi
      .mockResolvedValueOnce({ items: [sent(), sent({ id: ID(301), cancellable: false })] })
      .mockResolvedValueOnce({ id: ID(300), status: 'refunded' })
      .mockResolvedValueOnce({ items: [sent({ status: 'refunded', cancellable: false })] });
    await draw(<SentGiftsScreen />);

    await screen.findByTestId(`sent-gift-${ID(300)}`);
    expect(screen.getAllByText('Wick & Co · to Alex · £26.50')).toHaveLength(2);
    // Only the cancellable one offers it, and pressing it asks first.
    expect(screen.queryByTestId(`cancel-gift-${ID(301)}`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`cancel-gift-${ID(300)}`));
    expect(mockApi).toHaveBeenCalledTimes(1);

    await act(async () => {
      await fireEvent.press(screen.getByTestId(`confirm-cancel-gift-${ID(300)}`));
    });
    expect(mockApi.mock.calls[1]?.[0]).toEqual({
      method: 'POST',
      path: `/me/gifts/${ID(300)}/cancel`,
    });
    await screen.findByTestId('sent-gifts-notice');
    await waitFor(() =>
      expect(screen.getByTestId(`sent-gift-status-${ID(300)}`)).toHaveTextContent('Refunded'),
    );
  });

  it('keeps the gift, and says why, when the API refuses', async () => {
    mockApi.mockResolvedValueOnce({ items: [sent()] }).mockRejectedValueOnce(
      Object.assign(new Error('This gift can no longer be cancelled.'), {
        status: 409,
      }),
    );
    await draw(<SentGiftsScreen />);
    await fireEvent.press(await screen.findByTestId(`cancel-gift-${ID(300)}`));
    await act(async () => {
      await fireEvent.press(screen.getByTestId(`confirm-cancel-gift-${ID(300)}`));
    });
    expect(screen.queryByTestId('sent-gifts-notice')).toBeNull();
    expect(screen.getByTestId(`confirm-cancel-gift-${ID(300)}`)).toBeTruthy();
  });
});
