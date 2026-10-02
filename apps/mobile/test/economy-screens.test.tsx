/**
 * The RPS economy screens on the phone (P102c · TASK-102c · `RPS-8`).
 *
 * The API is mocked at the modules the screens import, so what is under test
 * is what each screen does with a parsed answer:
 *
 * - the shop draws `shopSections`, buys with a key that belongs to the item,
 *   shows a refusal by its reason beside the item, and says the shop is closed
 *   for `can()`'s flag step rather than drawing an empty shop;
 * - the age gate hides Buy, Gift and Equip and says why;
 * - the inventory equips into a slot and takes off with `null`, never offers
 *   to take off the default arena, and offers no slot for an emote;
 * - a gift goes to a chosen friend with a key per item and friend, and the
 *   screen says when there are no friends to choose;
 * - the coins screen draws the ledger in words and offers no pack under the gate.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { MeVirtualGoods, VirtualGood } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';

const mockGoods = {
  myVirtualGoods: jest.fn(),
  buyItem: jest.fn(),
  giftItem: jest.fn(),
  equipItem: jest.fn(),
  coinLedger: jest.fn(),
  coinStorePacks: jest.fn(),
};
jest.mock('@/lib/api/virtual-goods', () => ({
  myVirtualGoods: (...args: unknown[]) => mockGoods.myVirtualGoods(...args),
  buyItem: (...args: unknown[]) => mockGoods.buyItem(...args),
  giftItem: (...args: unknown[]) => mockGoods.giftItem(...args),
  equipItem: (...args: unknown[]) => mockGoods.equipItem(...args),
  coinLedger: (...args: unknown[]) => mockGoods.coinLedger(...args),
  coinStorePacks: (...args: unknown[]) => mockGoods.coinStorePacks(...args),
}));
const mockSocial = { friends: jest.fn() };
jest.mock('@/lib/api/social', () => ({
  friends: (...args: unknown[]) => mockSocial.friends(...args),
}));
const mockProfile = { publicProfile: jest.fn() };
jest.mock('@/lib/api/profile', () => ({
  publicProfile: (...args: unknown[]) => mockProfile.publicProfile(...args),
}));
const mockStore = { session: null as unknown, notice: null as string | null, buy: jest.fn() };
jest.mock('@/lib/billing/use-store-session', () => ({
  useStoreSession: () => ({
    session: mockStore.session,
    busy: null,
    notice: mockStore.notice,
    buy: mockStore.buy,
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
const mockParams: { value: Record<string, string> } = { value: {} };
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
  },
  useLocalSearchParams: () => mockParams.value,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import CoinsScreen from '../app/games/coins';
import GiftScreen from '../app/games/gift/[itemId]';
import InventoryScreen from '../app/games/inventory';
import ShopScreen from '../app/games/shop';

let next = 0;
function item(overrides: Partial<VirtualGood> & Pick<VirtualGood, 'sku' | 'kind'>): VirtualGood {
  next += 1;
  return {
    id: `9a111111-0000-4000-8000-${String(next).padStart(12, '0')}`,
    name: overrides.sku,
    description: '',
    rarity: 'common',
    dropRate: null,
    priceCoins: null,
    defaultOwned: false,
    active: true,
    assets: {},
    ...overrides,
  };
}

const NIGHT = item({
  sku: 'default',
  kind: 'arena_theme',
  name: 'Night arena',
  defaultOwned: true,
  assets: { floor: '#0f1117', grid: '#2a2f3d', accent: '#8b5cf6' },
});
const EMBER = item({
  sku: 'ember',
  kind: 'skin',
  name: 'Ember',
  priceCoins: 150,
  assets: { glow: '#ff6a3d' },
});
const CROWN = item({
  sku: 'crown',
  kind: 'badge',
  name: 'Crown',
  priceCoins: 900,
  assets: { glyph: '👑' },
});
const WAVE = item({
  sku: 'wave',
  kind: 'emote',
  name: 'Wave',
  defaultOwned: true,
  assets: { glyph: '👋' },
});

function view(overrides: Partial<MeVirtualGoods> = {}): MeVirtualGoods {
  return {
    eligibility: { allowed: true, reason: null },
    coins: { balance: 200 },
    catalogue: [NIGHT, WAVE, EMBER, CROWN],
    owned: [],
    equipped: { arena_theme: null, skin: null, animation: null, badge: null },
    cosmetics: {
      arenaSkin: 'default',
      skin: null,
      victoryAnimation: null,
      badge: null,
      emotes: ['wave'],
    },
    ...overrides,
  };
}

const themed = (node: React.ReactNode) =>
  render(<ThemeProvider initial="dark">{node}</ThemeProvider>);

beforeEach(() => {
  for (const fn of [...Object.values(mockGoods), mockSocial.friends, mockProfile.publicProfile]) {
    fn.mockReset();
  }
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  mockParams.value = {};
  mockStore.session = null;
  mockStore.notice = null;
});

describe('the shop', () => {
  it('draws the catalogue by kind, buys with a key that belongs to the item, and re-reads', async () => {
    mockGoods.myVirtualGoods.mockResolvedValue(view());
    mockGoods.buyItem.mockResolvedValue({});
    const rendered = await themed(<ShopScreen />);
    expect(await screen.findByText('Balance: 200 coins')).toBeOnTheScreen();
    expect(screen.getByText('Arenas')).toBeOnTheScreen();
    expect(screen.getByTestId('shop-item-default-status')).toHaveTextContent('Equipped');
    // 900 is more than 200: no Buy, a sentence instead.
    expect(screen.queryByTestId('shop-buy-crown')).toBeNull();
    expect(screen.getByText('You don’t have enough coins for this yet.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Buy Ember for 150 coins'));
    await waitFor(() => expect(mockGoods.buyItem).toHaveBeenCalledTimes(1));
    const [itemId, key] = mockGoods.buyItem.mock.calls[0] as [string, string];
    expect(itemId).toBe(EMBER.id);
    expect(key).toMatch(/^[A-Za-z0-9_.:-]{8,255}$/u);
    expect(await screen.findByTestId('shop-notice')).toHaveTextContent(/^Bought\./u);
    expect(mockGoods.myVirtualGoods).toHaveBeenCalledTimes(2);
    await rendered.unmount();
  });

  it('shows a refusal by its reason beside the item, and retries with the same key', async () => {
    mockGoods.myVirtualGoods.mockResolvedValue(view());
    const refused = new ApiError(422, {
      code: 'conflict',
      message: 'Insufficient coins.',
      fieldErrors: [],
      details: { reason: 'insufficient_coins' },
    });
    mockGoods.buyItem.mockRejectedValue(refused);
    const rendered = await themed(<ShopScreen />);
    await fireEvent.press(await screen.findByLabelText('Buy Ember for 150 coins'));
    expect(await screen.findByTestId('shop-refusal')).toHaveTextContent(
      'You don’t have enough coins.',
    );
    await fireEvent.press(screen.getByLabelText('Buy Ember for 150 coins'));
    await waitFor(() => expect(mockGoods.buyItem).toHaveBeenCalledTimes(2));
    expect(mockGoods.buyItem.mock.calls[1]?.[1]).toBe(mockGoods.buyItem.mock.calls[0]?.[1]);
    await rendered.unmount();
  });

  it('says the shop is closed for the flag step, and hides Buy and Gift under the age gate', async () => {
    mockGoods.myVirtualGoods.mockResolvedValueOnce({
      refused: true,
      status: 403,
      reason: 'flag',
      message: 'Forbidden',
    });
    const closed = await themed(<ShopScreen />);
    expect(await screen.findByTestId('economy-closed')).toHaveTextContent(
      'The shop isn’t open here yet.',
    );
    await closed.unmount();

    mockGoods.myVirtualGoods.mockResolvedValue(
      view({ eligibility: { allowed: false, reason: 'age' }, coins: { balance: 5000 } }),
    );
    const gated = await themed(<ShopScreen />);
    expect(await screen.findByTestId('economy-age')).toHaveTextContent(/adults only/u);
    expect(screen.queryByTestId('shop-buy-ember')).toBeNull();
    expect(screen.queryByTestId('shop-gift-ember')).toBeNull();
    await gated.unmount();
  });

  it('opens the gift screen for an item on sale, and says so when a gift has gone', async () => {
    mockParams.value = { done: 'gifted' };
    mockGoods.myVirtualGoods.mockResolvedValue(view());
    const rendered = await themed(<ShopScreen />);
    expect(await screen.findByTestId('shop-notice')).toHaveTextContent(/^Sent\./u);
    await fireEvent.press(screen.getByLabelText('Gift Crown to a friend'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/games/gift/[itemId]',
      params: { itemId: CROWN.id },
    });
    await rendered.unmount();
  });
});

describe('the inventory', () => {
  it('equips into the slot, takes off with null, and never takes off the default arena', async () => {
    mockGoods.myVirtualGoods.mockResolvedValue(
      view({
        owned: [EMBER.id, CROWN.id],
        equipped: { arena_theme: null, skin: null, animation: null, badge: CROWN.id },
      }),
    );
    mockGoods.equipItem.mockResolvedValue(view());
    const rendered = await themed(<InventoryScreen />);
    expect(await screen.findByTestId('inventory-item-default-status')).toHaveTextContent(
      'Equipped',
    );
    expect(screen.queryByTestId('inventory-unequip-default')).toBeNull();
    expect(screen.getByTestId('inventory-item-wave-status')).toHaveTextContent(
      'Yours to send in any match.',
    );

    await fireEvent.press(screen.getByLabelText('Equip Ember'));
    await waitFor(() => expect(mockGoods.equipItem).toHaveBeenCalledWith('skin', EMBER.id));
    await fireEvent.press(screen.getByLabelText('Take off Crown'));
    await waitFor(() => expect(mockGoods.equipItem).toHaveBeenCalledWith('badge', null));
    expect(await screen.findByTestId('inventory-notice')).toHaveTextContent(/next match/u);
    await rendered.unmount();
  });
});

describe('the gift screen', () => {
  it('sends the item to the chosen friend, keyed by item and friend, and lands on the shop', async () => {
    mockParams.value = { itemId: CROWN.id };
    mockGoods.myVirtualGoods.mockResolvedValue(view({ coins: { balance: 1000 } }));
    mockSocial.friends.mockResolvedValue({
      items: [{ userId: 'ada' }, { userId: 'ben' }],
      total: 2,
    });
    mockProfile.publicProfile.mockImplementation(async (id: string) =>
      id === 'ada' ? { displayName: 'Ada' } : null,
    );
    mockGoods.giftItem.mockResolvedValue({});
    const rendered = await themed(<GiftScreen />);
    expect(await screen.findByText('Ada')).toBeOnTheScreen();
    // A friend with no readable name is still choosable, and named neutrally.
    await fireEvent.press(screen.getByTestId('gift-recipient-ben'));
    expect(screen.getByText('A friend')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Send Crown for 900 coins'));
    await waitFor(() => expect(mockGoods.giftItem).toHaveBeenCalledTimes(1));
    expect(mockGoods.giftItem.mock.calls[0]?.slice(0, 2)).toEqual([CROWN.id, 'ben']);
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/games/shop',
      params: { done: 'gifted' },
    });
    await rendered.unmount();
  });

  it('answers one sentence for an ineligible friend, and says when there is nobody to choose', async () => {
    mockParams.value = { itemId: CROWN.id };
    mockGoods.myVirtualGoods.mockResolvedValue(view({ coins: { balance: 1000 } }));
    mockSocial.friends.mockResolvedValueOnce({ items: [{ userId: 'ada' }], total: 1 });
    mockProfile.publicProfile.mockResolvedValue({ displayName: 'Ada' });
    mockGoods.giftItem.mockRejectedValue(
      new ApiError(422, {
        code: 'conflict',
        message: 'They are 17.',
        fieldErrors: [],
        details: { reason: 'recipient_ineligible' },
      }),
    );
    const first = await themed(<GiftScreen />);
    await fireEvent.press(await screen.findByTestId('gift-send'));
    expect(await screen.findByTestId('gift-refusal')).toHaveTextContent(
      'This friend can’t receive this gift. Nothing was spent.',
    );
    expect(screen.queryByText('They are 17.')).toBeNull();
    await first.unmount();

    mockSocial.friends.mockRejectedValueOnce(new Error('403'));
    const off = await themed(<GiftScreen />);
    expect(await screen.findByTestId('gift-friends-off')).toBeOnTheScreen();
    await off.unmount();
  });
});

describe('the coins screen', () => {
  it('draws the ledger in words, newest first, and pages with the API’s cursor', async () => {
    mockGoods.myVirtualGoods.mockResolvedValue(view());
    mockGoods.coinLedger
      .mockResolvedValueOnce({
        balance: 200,
        rows: [
          {
            id: '3',
            reason: 'spend',
            delta: -150,
            balanceAfter: 200,
            reference: null,
            createdAt: '2026-10-02T10:00:00.000Z',
          },
          {
            id: '2',
            reason: 'purchase',
            delta: 350,
            balanceAfter: 350,
            reference: null,
            createdAt: '2026-10-01T10:00:00.000Z',
          },
        ],
        next: '2',
      })
      .mockResolvedValueOnce({
        balance: 200,
        rows: [
          {
            id: '1',
            reason: 'earn',
            delta: 0 + 5,
            balanceAfter: 0 + 5,
            reference: null,
            createdAt: '2026-09-30T10:00:00.000Z',
          },
        ],
        next: null,
      });
    const rendered = await themed(<CoinsScreen />);
    expect(await screen.findByText('Spent in the shop')).toBeOnTheScreen();
    expect(screen.getByText('-150')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('coins-older'));
    expect(await screen.findByText('Earned in a match')).toBeOnTheScreen();
    expect(mockGoods.coinLedger).toHaveBeenLastCalledWith('2');
    expect(screen.queryByTestId('coins-older')).toBeNull();
    await rendered.unmount();
  });

  it('offers no pack to somebody the age gate refuses, and says where there is no store', async () => {
    mockGoods.coinLedger.mockResolvedValue({ balance: 0, rows: [], next: null });
    mockGoods.myVirtualGoods.mockResolvedValueOnce(
      view({ eligibility: { allowed: false, reason: 'age_unknown' } }),
    );
    const gated = await themed(<CoinsScreen />);
    expect(await screen.findByTestId('economy-age')).toHaveTextContent(/date of birth/u);
    expect(screen.queryByText('Get coins')).toBeNull();
    await gated.unmount();

    mockGoods.myVirtualGoods.mockResolvedValue(view());
    const noStore = await themed(<CoinsScreen />);
    expect(await screen.findByTestId('coins-store-unavailable')).toBeOnTheScreen();
    expect(mockGoods.coinStorePacks).not.toHaveBeenCalled();
    await noStore.unmount();
  });

  it('lists the store’s coin packs at the store’s price and buys through the session', async () => {
    mockGoods.coinLedger.mockResolvedValue({ balance: 0, rows: [], next: null });
    mockGoods.myVirtualGoods.mockResolvedValue(view());
    const coinPacks = jest.fn(async () => [
      { pack: 'coins_500', coins: 500, productId: 'jeiger.coins.500', displayPrice: '£4.99' },
    ]);
    mockStore.session = { store: 'google', coinPacks };
    mockGoods.coinStorePacks.mockResolvedValue({
      store: 'google',
      items: [{ pack: 'coins_500', coins: 500, productId: 'jeiger.coins.500' }],
    });
    const rendered = await themed(<CoinsScreen />);
    await fireEvent.press(await screen.findByLabelText('Buy 500 coins for £4.99'));
    expect(mockGoods.coinStorePacks).toHaveBeenCalledWith('google');
    expect(mockStore.buy).toHaveBeenCalledWith('jeiger.coins.500');
    await rendered.unmount();
  });
});
