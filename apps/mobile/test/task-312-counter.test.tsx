/**
 * TASK-312 · `BIZ-14`, `HOME-5`, `REV-1`: redeeming a gift and answering a
 * review on the phone.
 *
 * That a typed or scanned code is redeemed once and every refusal says why;
 * that a reply goes only to the audience chosen; and that the review reads
 * parse what the API really sends. Only the transport is mocked.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  BusinessGift,
  ErrorEnvelope,
  MyBusiness,
  Review,
  VoucherAtCounter,
} from '@jeiger/contracts';

interface Asked {
  readonly path: string;
  readonly method?: string;
  readonly body?: unknown;
}
const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    // Parsed as the real client does, so a drifted shape fails here.
    api: async (request: Asked, schema: { parse: (value: unknown) => unknown }) =>
      schema.parse(await mockApi(request)),
  };
});
const mockBusinesses = jest.fn();
jest.mock('@/lib/api/business-desk', () => ({ myBusinesses: () => mockBusinesses() }));
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: async () => ({ mobile_business: true }) }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

let mockGranted = true;
const mockCamera: { scan?: (result: { data: string }) => void } = {};
jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    useCameraPermissions: () => [{ granted: false }, async () => ({ granted: mockGranted })],
    CameraView: (props: { testID?: string; onBarcodeScanned?: (r: { data: string }) => void }) => {
      mockCamera.scan = props.onBarcodeScanned;
      return React.createElement(View, { testID: props.testID });
    },
  };
});

let mockParams: Record<string, unknown> = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { ApiError, NetworkError } from '@/lib/api/client';
import BusinessGiftsScreen from '../app/b/[businessId]/gifts';
import BusinessReviewsScreen from '../app/b/[businessId]/reviews';
import ReceivedGiftScreen from '../app/gifts/received/[giftId]';

const ID = (n: number): string => `31200000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHOP = ID(1);
const GIFT = ID(2);
const REVIEW = ID(3);
const CODE = 'K7Q2-9MZX-4TRB';
const CANONICAL = 'K7Q29MZX4TRB';
const AT = '2026-12-01T00:00:00.000Z';

function gift(overrides: Partial<BusinessGift> = {}): BusinessGift {
  return {
    id: GIFT,
    productId: ID(10),
    productName: 'Maxi dress',
    variantLabel: 'Navy / M',
    businessId: SHOP,
    businessName: 'Harbour Shop',
    currency: 'USD',
    status: 'redeemed',
    expiresAt: null,
    redeemedAt: AT,
    createdAt: AT,
    price: 5_000,
    commission: 500,
    payout: 4_500,
    payoutStatus: 'paid',
    ...overrides,
  };
}

function review(overrides: Partial<Review> = {}): Review {
  return {
    id: REVIEW,
    entityType: 'business',
    entityId: SHOP,
    userId: ID(11),
    rating: 2,
    text: 'Cold coffee.',
    mediaIds: [],
    status: 'published',
    recommended: true,
    helpfulCount: 0,
    votedHelpful: false,
    feedback: [],
    replies: [],
    createdAt: AT,
    updatedAt: AT,
    editedAt: null,
    ...overrides,
  };
}

const reply = {
  id: ID(20),
  reviewId: REVIEW,
  authorId: ID(12),
  visibility: 'private' as const,
  body: 'Sorry about that.',
  createdAt: AT,
  editedAt: null,
};

function refusal(status: number, details: Record<string, unknown>, message: string): ApiError {
  return new ApiError(status, {
    code: 'conflict',
    message,
    fieldErrors: [],
    details,
  } as unknown as ErrorEnvelope);
}

const writes = (): Asked[] =>
  mockApi.mock.calls.map(([asked]) => asked as Asked).filter((asked) => asked.method === 'POST');

/** Reads answer from here; a write answers `onWrite`. */
let gifts: BusinessGift[];
let listed: Review[];
let total: number;
let onWrite: () => unknown;

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGranted = true;
  mockParams = { businessId: SHOP };
  gifts = [gift({ status: 'active', redeemedAt: null, payoutStatus: 'none' })];
  listed = [review()];
  total = 1;
  onWrite = () => gift();
  mockBusinesses.mockResolvedValue([
    {
      id: SHOP,
      name: 'Harbour Shop',
      venueCapable: false,
      permissions: ['permission.gift.redeem', 'permission.business.edit'],
    } as unknown as MyBusiness,
  ]);
  mockApi.mockImplementation(async ({ path, method }: Asked) => {
    if (method === 'POST') return onWrite();
    if (path.includes('/summary')) {
      return { aggregate: { rating: 4.3, reviewCount: total, displayed: true }, feedback: [] };
    }
    if (path.startsWith('/reviews/')) return { items: listed, total };
    return { items: gifts, total: gifts.length };
  });
});

describe('the gift counter', () => {
  it('redeems a typed code once, says what to hand over, and clears it', async () => {
    await draw(<BusinessGiftsScreen />);
    const field = await screen.findByTestId('gift-code-input');
    await fireEvent.changeText(field, 'k7q2 9mzx 4trb');
    gifts = [gift()];
    await fireEvent.press(screen.getByTestId('gift-redeem'));

    expect(await screen.findByTestId('gift-redeemed')).toHaveTextContent(
      /Redeemed: Maxi dress · Navy \/ M\. .*45\.00/u,
    );
    expect(writes()).toEqual([
      { method: 'POST', path: `/businesses/${SHOP}/gifts/redeem`, body: { code: CANONICAL } },
    ]);
    expect(screen.getByTestId('gift-code-input').props['value']).toBe('');
    expect(await screen.findByText(/Paid out/u)).toBeTruthy();
  });

  it('fills the field from one scan, ignores other codes, and waits for a press', async () => {
    await draw(<BusinessGiftsScreen />);
    await fireEvent.press(await screen.findByTestId('gift-scan'));
    await screen.findByTestId('gift-scan-camera');
    await act(async () => mockCamera.scan?.({ data: 'https://example.com/menu' }));
    expect(screen.getByTestId('gift-scan-camera')).toBeTruthy();

    const { scan } = mockCamera;
    await act(async () => {
      scan?.({ data: CODE });
      scan?.({ data: 'AAAA-AAAA-AAAA' });
    });
    expect(screen.queryByTestId('gift-scan-camera')).toBeNull();
    expect(screen.getByTestId('gift-code-input').props['value']).toBe(CODE);
    expect(writes()).toEqual([]);

    await fireEvent.press(screen.getByTestId('gift-redeem'));
    await waitFor(() => expect(writes()).toHaveLength(1));
  });

  it('says so when the camera is refused, and sends nothing that is not a code', async () => {
    mockGranted = false;
    await draw(<BusinessGiftsScreen />);
    await fireEvent.press(await screen.findByTestId('gift-scan'));
    expect(await screen.findByTestId('gift-scan-refused')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('gift-code-input'), 'K7Q2');
    await fireEvent.press(screen.getByTestId('gift-redeem'));
    expect(await screen.findByText(/12 letters and numbers/u)).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['already_redeemed', 409, /already been redeemed/u],
    ['expired', 410, /has expired/u],
    ['on_hold', 409, /on hold.*Don’t hand anything over/u],
    ['not_found', 404, /isn’t for a gift at this business/u],
  ])('says why a code is refused: %s', async (reason, status, said) => {
    onWrite = () => {
      throw refusal(status, { reason }, 'API wording');
    };
    await draw(<BusinessGiftsScreen />);
    await fireEvent.changeText(await screen.findByTestId('gift-code-input'), CODE);
    await fireEvent.press(screen.getByTestId('gift-redeem'));
    expect(await screen.findByTestId('gift-problem')).toHaveTextContent(said);
    expect(screen.queryByTestId('gift-redeemed')).toBeNull();
  });

  it('does not call a lost answer a failure, and reads the list again', async () => {
    onWrite = () => {
      throw new NetworkError('offline');
    };
    await draw(<BusinessGiftsScreen />);
    await fireEvent.changeText(await screen.findByTestId('gift-code-input'), CODE);
    const before = mockApi.mock.calls.length;
    await fireEvent.press(screen.getByTestId('gift-redeem'));
    expect(await screen.findByTestId('gift-problem')).toHaveTextContent(/may already be redeemed/u);
    expect(mockApi.mock.calls.length).toBe(before + 2);
  });
});

describe('the recipient’s side', () => {
  it('draws the code to scan as well as to read', async () => {
    mockParams = { giftId: GIFT };
    mockApi.mockImplementation(async ({ method }: Asked) => {
      if (method === 'POST') return { giftId: GIFT, code: CODE, expiresAt: AT };
      const {
        commission: _c,
        payout: _p,
        payoutStatus: _s,
        ...common
      } = gift({
        status: 'active',
        redeemedAt: null,
      });
      return { ...common, fromWishlist: false, senderName: 'Alex' };
    });
    await draw(<ReceivedGiftScreen />);
    await fireEvent.press(await screen.findByTestId('gift-show-code'));
    expect(await screen.findByTestId('gift-code-qr')).toBeTruthy();
    expect(screen.getByTestId('gift-code')).toHaveTextContent(CODE);
  });
});

describe('the reviews', () => {
  it('draws the average, and a review with the replies the API sends', async () => {
    listed = [review({ replies: [reply] })];
    await draw(<BusinessReviewsScreen />);
    expect(await screen.findByTestId('reviews-summary')).toHaveTextContent(
      '4.3 average · 1 review',
    );
    expect(screen.getByText('Cold coffee.')).toBeTruthy();
    expect(screen.getByText('Private reply')).toBeTruthy();
    expect(screen.getByText('Sorry about that.')).toBeTruthy();
  });

  it('sends a reply only once an audience is chosen', async () => {
    onWrite = () => reply;
    await draw(<BusinessReviewsScreen />);
    await fireEvent.press(await screen.findByTestId(`review-${REVIEW}-reply`));
    await fireEvent.changeText(screen.getByTestId(`review-${REVIEW}-body`), ' Sorry about that. ');
    await fireEvent.press(screen.getByTestId(`review-${REVIEW}-send`));
    expect(await screen.findByText('Choose who will see your reply.')).toBeTruthy();
    expect(writes()).toEqual([]);

    await fireEvent.press(screen.getByLabelText('Privately'));
    listed = [review({ replies: [reply] })];
    await fireEvent.press(screen.getByTestId(`review-${REVIEW}-send`));
    expect(await screen.findByTestId(`review-${REVIEW}-done`)).toBeTruthy();
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: `/reviews/${REVIEW}/replies`,
        body: { visibility: 'private', body: 'Sorry about that.' },
      },
    ]);
    expect(await screen.findByTestId(`reply-${reply.id}`)).toBeTruthy();
  });

  it('keeps the words when an audience is switched off, and says so', async () => {
    onWrite = () => {
      throw refusal(403, {}, 'Public replies are switched off here.');
    };
    await draw(<BusinessReviewsScreen />);
    await fireEvent.press(await screen.findByTestId(`review-${REVIEW}-reply`));
    await fireEvent.changeText(screen.getByTestId(`review-${REVIEW}-body`), 'Thanks');
    await fireEvent.press(screen.getByLabelText('Publicly'));
    await fireEvent.press(screen.getByTestId(`review-${REVIEW}-send`));
    expect(await screen.findByText('Public replies are switched off here.')).toBeTruthy();
    expect(screen.getByTestId(`review-${REVIEW}-body`).props['value']).toBe('Thanks');
  });

  it('adds the next page and keeps a reply half typed', async () => {
    total = 26;
    await draw(<BusinessReviewsScreen />);
    await fireEvent.press(await screen.findByTestId(`review-${REVIEW}-reply`));
    await fireEvent.changeText(screen.getByTestId(`review-${REVIEW}-body`), 'Half');
    await fireEvent.press(screen.getByTestId('reviews-more'));
    await waitFor(() => expect(screen.queryByTestId('reviews-more')).toBeNull());
    const paths = mockApi.mock.calls.map(([asked]) => (asked as Asked).path);
    expect(paths.some((path) => path.includes('offset=25'))).toBe(true);
    expect(screen.getByTestId(`review-${REVIEW}-body`).props['value']).toBe('Half');
  });
});

/* TASK-338 · `PAY-4`: a voucher is checked, then redeemed in parts, on the same screen. */
describe('the voucher counter', () => {
  function atCounter(redeemableMinor = 5000): VoucherAtCounter {
    return {
      voucherId: ID(30),
      kind: 'deal',
      title: 'Dinner for two',
      finePrint: 'One per table.',
      currency: 'USD',
      status: 'active',
      promoEndsAt: null,
      balance: {
        paidLeftMinor: Math.min(redeemableMinor, 3000),
        promoLeftMinor: Math.max(redeemableMinor - 3000, 0),
        redeemableMinor,
        promoExpired: false,
      },
    };
  }

  /** The voucher routes answer from here; everything else as the file's own setup. */
  function answerVouchers(redeem: () => unknown): void {
    mockApi.mockImplementation(async ({ path, method }: Asked) => {
      if (method !== 'POST') return { items: gifts, total: gifts.length };
      if (path.endsWith('/vouchers/check')) return atCounter();
      if (path.endsWith('/vouchers/redeem')) return redeem();
      return onWrite();
    });
  }

  async function checked(): Promise<void> {
    await draw(<BusinessGiftsScreen />);
    await fireEvent.changeText(await screen.findByTestId('voucher-code-input'), 'k7q2 9mzx 4trb');
    await fireEvent.press(screen.getByTestId('voucher-check'));
    await screen.findByTestId('voucher-balance');
  }

  it('checks a code without redeeming, then redeems the amount typed', async () => {
    answerVouchers(() => ({
      redemptionId: ID(31),
      amountMinor: 2050,
      fromPaidMinor: 2050,
      fromPromoMinor: 0,
      payoutMinor: 1800,
      paidOut: true,
      voucher: atCounter(2950),
    }));
    await checked();
    expect(screen.getByTestId('voucher-left')).toHaveTextContent(/50\.00 left: .*30\.00 paid/u);
    expect(writes()).toEqual([
      { method: 'POST', path: `/businesses/${SHOP}/vouchers/check`, body: { code: CANONICAL } },
    ]);

    await fireEvent.changeText(screen.getByTestId('voucher-amount-input'), '20.50');
    await fireEvent.press(screen.getByTestId('voucher-redeem'));
    expect(await screen.findByTestId('voucher-redeemed')).toHaveTextContent(
      /Redeemed .*20\.50\. .*18\.00 is on its way to you\./u,
    );
    expect(writes()[1]).toEqual({
      method: 'POST',
      path: `/businesses/${SHOP}/vouchers/redeem`,
      body: { code: CANONICAL, amountMinor: 2050 },
    });
    // What the redemption left, and an empty box for the next part.
    expect(screen.getByTestId('voucher-left')).toHaveTextContent(/29\.50 left/u);
    expect(screen.getByTestId('voucher-amount-input').props['value']).toBe('');
  });

  it('sends nothing for an amount that is not one, or is more than is left', async () => {
    answerVouchers(() => {
      throw new Error('never asked');
    });
    await checked();
    await fireEvent.changeText(screen.getByTestId('voucher-amount-input'), '12.345');
    await fireEvent.press(screen.getByTestId('voucher-redeem'));
    expect(await screen.findByText(/an amount above zero/u)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('voucher-amount-input'), '50.01');
    await fireEvent.press(screen.getByTestId('voucher-redeem'));
    expect(await screen.findByText(/Only .*50\.00 is left/u)).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });

  it('drops the balance when the answer is lost, so the code is checked again', async () => {
    answerVouchers(() => {
      throw new NetworkError('offline');
    });
    await checked();
    await fireEvent.changeText(screen.getByTestId('voucher-amount-input'), '10');
    await fireEvent.press(screen.getByTestId('voucher-redeem'));
    expect(await screen.findByTestId('voucher-problem')).toHaveTextContent(
      /may already be redeemed/u,
    );
    expect(screen.queryByTestId('voucher-balance')).toBeNull();
    expect(screen.queryByTestId('voucher-redeemed')).toBeNull();
  });

  it('says why a code is refused, and sends nothing that is not a code', async () => {
    mockApi.mockImplementation(async ({ method }: Asked) => {
      if (method === 'POST') throw refusal(404, { reason: 'not_found' }, 'API wording');
      return { items: gifts, total: gifts.length };
    });
    await draw(<BusinessGiftsScreen />);
    await fireEvent.changeText(await screen.findByTestId('voucher-code-input'), 'K7Q2');
    await fireEvent.press(screen.getByTestId('voucher-check'));
    expect(await screen.findByText(/A voucher code is 12 letters and numbers/u)).toBeTruthy();
    expect(writes()).toEqual([]);

    await fireEvent.changeText(screen.getByTestId('voucher-code-input'), CODE);
    await fireEvent.press(screen.getByTestId('voucher-check'));
    expect(await screen.findByTestId('voucher-problem')).toHaveTextContent(
      /isn’t for a voucher of this business/u,
    );
    expect(screen.queryByTestId('voucher-balance')).toBeNull();
  });
});
