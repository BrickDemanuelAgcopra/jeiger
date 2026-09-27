/**
 * Plans, the wallet, support and organizer verification on the phone — the
 * screens (TASK-094i · `PLAN-1`, `PAY-1`, `PAY-2`, `VER-2`).
 *
 * What the phone decides, and nothing the API or the store decides: that a
 * plan card shows the **store's** price and never the API's card price; that a
 * card offers a purchase only when the store sells the plan and nothing is
 * live, and otherwise names where the live plan is managed; that a failed read
 * of the viewer's own subscriptions offers nothing; that `?plan=` marks one
 * card and `?promptId=` adds one sentence; that the wallet says "none" rather
 * than a zero, lists the lots in the API's order, groups the store's packs and
 * re-reads after a purchase settles; that support draws the form only when its
 * flag is on, always draws the list, and keeps the words through a refusal;
 * that organizer verification draws the form only when nothing is pending,
 * uploads each document as private `verification` media and re-sends the
 * uploaded ids after a refusal; and that a plan or quota denial links plans.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  BillingSubscription,
  OrganizerVerification,
  PublicPlan,
  SupportRequest,
  WalletView,
} from '@jeiger/contracts';

const mockPlans = { consumerPlans: jest.fn() };
jest.mock('@/lib/api/plans', () => ({
  consumerPlans: (...a: unknown[]) => mockPlans.consumerPlans(...a),
}));
const mockStore = { mySubscriptions: jest.fn() };
jest.mock('@/lib/api/store', () => ({
  mySubscriptions: (...a: unknown[]) => mockStore.mySubscriptions(...a),
}));
const mockWallet = { wallet: jest.fn() };
jest.mock('@/lib/api/dating', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/dating')>('@/lib/api/dating');
  return { ...actual, wallet: (...a: unknown[]) => mockWallet.wallet(...a) };
});
const mockSupport = { mySupportRequests: jest.fn(), fileSupportRequest: jest.fn() };
jest.mock('@/lib/api/support', () => ({
  mySupportRequests: (...a: unknown[]) => mockSupport.mySupportRequests(...a),
  fileSupportRequest: (...a: unknown[]) => mockSupport.fileSupportRequest(...a),
}));
const mockFlags = { myFlagsOf: jest.fn() };
jest.mock('@/lib/api/flags', () => ({
  myFlagsOf: (...a: unknown[]) => mockFlags.myFlagsOf(...a),
}));
const mockVerification = {
  myOrganizerVerifications: jest.fn(),
  submitOrganizerVerification: jest.fn(),
};
jest.mock('@/lib/api/verification', () => ({
  myOrganizerVerifications: (...a: unknown[]) => mockVerification.myOrganizerVerifications(...a),
  submitOrganizerVerification: (...a: unknown[]) =>
    mockVerification.submitOrganizerVerification(...a),
}));
const mockMedia = { uploadMedia: jest.fn() };
jest.mock('@/lib/api/media', () => ({
  uploadMedia: (...a: unknown[]) => mockMedia.uploadMedia(...a),
}));
jest.mock('@/lib/session/me', () => ({ myUserId: async () => mockMe.id }));
const mockMe = { id: '9a949494-0000-4000-8000-00000000abcd' };
const mockSession = { status: 'signed-in' as 'signed-in' | 'signed-out' };
jest.mock('@/lib/session/use-session', () => ({ useSession: () => mockSession }));

const mockStoreSession = {
  state: {
    session: undefined as unknown,
    busy: null as string | null,
    notice: null as string | null,
    buy: jest.fn(async (_productId: string) => undefined),
  },
  settled: undefined as undefined | (() => void),
};
jest.mock('@/lib/billing/use-store-session', () => ({
  useStoreSession: (onSettled?: () => void) => {
    mockStoreSession.settled = onSettled;
    return mockStoreSession.state;
  },
}));

let mockPictures = 0;
jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    CameraView: React.forwardRef(function CameraView(_props: unknown, ref: React.Ref<unknown>) {
      React.useImperativeHandle(ref, () => ({
        takePictureAsync: async () => ({ uri: `file:///doc-${++mockPictures}.jpg` }),
      }));
      return null;
    }),
    useCameraPermissions: () => [{ granted: true }, jest.fn()],
  };
});

const mockRouter = { push: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
  Redirect: () => null,
  useLocalSearchParams: () => mockParams,
  usePathname: () => '/',
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { ApiError } from '@/lib/api/client';
import { UpgradeNotice } from '@/components/dating/parts';
import { SUPPORT_COPY, WALLET_COPY } from '@/lib/settings-copy';
import PlansScreen from '../app/plans';
import SupportScreen from '../app/settings/support';
import OrganizerVerificationScreen from '../app/settings/verification/organizer';
import WalletScreen from '../app/settings/wallet';

const ID = (n: number): string => `9a949494-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FREE = ID(1);
const PLUS = ID(2);
const FOREVER = ID(3);
const WEB_ONLY = ID(4);

function plan(id: string, overrides: Partial<PublicPlan> = {}): PublicPlan {
  return {
    id,
    slug: `plan-${id.slice(-2)}`,
    audience: 'consumer',
    name: `Plan ${id.slice(-1)}`,
    description: null,
    // The web's card price: the phone must never draw it.
    price: { amount: 1234, currency: 'GBP' },
    interval: 'monthly',
    trialDays: 0,
    introOffer: null,
    upgradePath: null,
    isDefault: false,
    quantityRule: null,
    firstTimeFree: false,
    ...overrides,
  } as PublicPlan;
}

const PLANS: PublicPlan[] = [
  plan(FREE, { name: 'Free', isDefault: true, price: null }),
  plan(PLUS, { name: 'Plus', description: 'More likes.' }),
  plan(FOREVER, { name: 'Forever', interval: 'lifetime' }),
  plan(WEB_ONLY, { name: 'Webby' }),
];

function subscription(overrides: Partial<BillingSubscription> = {}): BillingSubscription {
  return {
    id: ID(90),
    userId: mockMe.id,
    planId: PLUS,
    status: 'active',
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    trialEndsAt: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    cancelReason: null,
    cancelComment: null,
    cancelledAt: null,
    snoozedUntil: null,
    couponId: null,
    dunningAttempt: 0,
    nextRetryAt: null,
    currency: 'GBP',
    store: 'google',
    storeProductId: 'jeiger.plus.m',
    autoRenew: true,
    perpetual: false,
    ...overrides,
  } as BillingSubscription;
}

function storeSession() {
  return {
    store: 'google' as const,
    plans: [
      {
        planId: PLUS,
        name: 'Plus',
        interval: 'monthly' as const,
        productId: 'jeiger.plus.m',
        displayPrice: '£9.99',
      },
      {
        planId: FOREVER,
        name: 'Forever',
        interval: 'lifetime' as const,
        productId: 'jeiger.forever',
        displayPrice: '£99.99',
      },
    ],
    packs: [
      {
        sku: 'notes-20',
        kind: 'note' as const,
        quantity: 20,
        productId: 'jeiger.notes.20',
        displayPrice: '£6.99',
      },
      {
        sku: 'notes-5',
        kind: 'note' as const,
        quantity: 5,
        productId: 'jeiger.notes.5',
        displayPrice: '£1.99',
      },
    ],
    manage: jest.fn(async () => undefined),
    restore: jest.fn(),
    subscribe: jest.fn(),
    buy: jest.fn(),
    close: jest.fn(),
  };
}

function wrap(node: React.ReactElement) {
  return render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockSession.status = 'signed-in';
  mockStoreSession.state = {
    session: storeSession(),
    busy: null,
    notice: null,
    buy: jest.fn(async (_productId: string) => undefined),
  };
  mockPlans.consumerPlans.mockResolvedValue(PLANS);
  mockStore.mySubscriptions.mockResolvedValue([]);
});

describe('the plan screen', () => {
  it('shows the store’s price, never the API’s, and buys what the store sells', async () => {
    await wrap(<PlansScreen />);
    expect(await screen.findByTestId(`plan-${PLUS}`)).toBeTruthy();
    expect(screen.getByTestId(`plan-price-${PLUS}`)).toHaveTextContent('£9.99 a month');
    expect(screen.queryByText(/12\.34/u)).toBeNull();
    // Nothing live: the free tier is yours.
    expect(screen.getByTestId(`plan-control-${FREE}`)).toHaveTextContent('Your plan.');

    await fireEvent.press(screen.getByTestId(`plan-buy-${PLUS}`));
    expect(mockStoreSession.state.buy).toHaveBeenCalledWith('jeiger.plus.m');
    await fireEvent.press(screen.getByTestId(`plan-buy-${FOREVER}`));
    expect(mockStoreSession.state.buy).toHaveBeenLastCalledWith('jeiger.forever');
    expect(screen.getByLabelText('Buy Forever for £99.99')).toBeTruthy();

    // A plan the store does not sell says so, and offers nothing.
    expect(screen.getByTestId(`plan-control-${WEB_ONLY}`)).toHaveTextContent(
      'Not on sale in the app.',
    );
    expect(screen.queryByTestId(`plan-buy-${WEB_ONLY}`)).toBeNull();
  });

  it('with a store subscription live, offers no purchase and sends the person to the store', async () => {
    mockStore.mySubscriptions.mockResolvedValue([subscription()]);
    await wrap(<PlansScreen />);
    expect(await screen.findByTestId(`subscription-${ID(90)}`)).toHaveTextContent(/Plus — active/u);
    expect(screen.getByTestId(`plan-control-${PLUS}`)).toHaveTextContent('Your plan.');
    for (const id of [FOREVER, WEB_ONLY]) expect(screen.queryByTestId(`plan-buy-${id}`)).toBeNull();
    expect(screen.getByTestId(`plan-control-${FREE}`)).toHaveTextContent(/Included/u);

    await fireEvent.press(screen.getByTestId(`plan-manage-${FOREVER}`));
    const session = mockStoreSession.state.session as ReturnType<typeof storeSession>;
    expect(session.manage).toHaveBeenCalledWith('jeiger.plus.m');
  });

  it('with a card subscription live, says it is changed on the website', async () => {
    mockStore.mySubscriptions.mockResolvedValue([
      subscription({ store: 'web', storeProductId: null, planId: WEB_ONLY }),
    ]);
    await wrap(<PlansScreen />);
    expect(await screen.findByTestId(`plan-control-${PLUS}`)).toHaveTextContent(/JEIGER website/u);
    expect(screen.queryByTestId(`plan-buy-${PLUS}`)).toBeNull();
  });

  it('offers nothing when the viewer’s own plan could not be read', async () => {
    mockStore.mySubscriptions.mockRejectedValue(new Error('down'));
    await wrap(<PlansScreen />);
    expect(await screen.findByText(/could not be read/u)).toBeTruthy();
    expect(screen.queryByTestId('plans-list')).toBeNull();
  });

  it('marks the suggested plan and adds the ad-free sentence for a prompt', async () => {
    mockParams['plan'] = PLUS;
    mockParams['promptId'] = 'ZyXwVuTsRqPoNmLkJiHgFe';
    await wrap(<PlansScreen />);
    expect(await screen.findByTestId('plan-suggested')).toBeTruthy();
    expect(screen.getByTestId('plans-ad-note')).toBeTruthy();
    expect(screen.queryByText('ZyXwVuTsRqPoNmLkJiHgFe')).toBeNull();
  });

  it('asks a visitor to sign in and comes back to the same plan', async () => {
    mockSession.status = 'signed-out';
    // A store session belongs to an account: signed out there is none.
    mockStoreSession.state = { ...mockStoreSession.state, session: null };
    await wrap(<PlansScreen />);
    await fireEvent.press(await screen.findByTestId(`plan-sign-in-${PLUS}`));
    expect(mockRouter.push).toHaveBeenCalledWith(
      `/(auth)/login?next=${encodeURIComponent(`/plans?plan=${PLUS}`)}`,
    );
    expect(mockStore.mySubscriptions).not.toHaveBeenCalled();
    expect(screen.getByTestId(`plan-control-${FREE}`)).toHaveTextContent('Free for everyone.');
  });

  it('re-reads after a purchase settles rather than patching', async () => {
    await wrap(<PlansScreen />);
    await screen.findByTestId(`plan-${PLUS}`);
    const before = mockStore.mySubscriptions.mock.calls.length;
    await act(async () => mockStoreSession.settled?.());
    await waitFor(() => expect(mockStore.mySubscriptions.mock.calls.length).toBe(before + 1));
  });
});

function walletView(overrides: Partial<WalletView> = {}): WalletView {
  return {
    kinds: [
      {
        kind: 'superswipe',
        available: 0,
        allowance: { granted: false, unlimited: false, limit: null, resetsAt: null },
        lots: [],
      },
      {
        kind: 'note',
        available: 7,
        allowance: { granted: true, unlimited: false, limit: 2, resetsAt: null },
        lots: [
          {
            id: ID(20),
            source: 'grant',
            quantity: 2,
            remaining: 2,
            expiresAt: '2026-10-05T00:00:00.000Z',
            createdAt: '2026-09-28T00:00:00.000Z',
          },
          {
            id: ID(21),
            source: 'purchase',
            quantity: 5,
            remaining: 5,
            expiresAt: null,
            createdAt: '2026-09-20T00:00:00.000Z',
          },
        ],
      },
      {
        kind: 'spotlight',
        available: 0,
        allowance: { granted: true, unlimited: true, limit: null, resetsAt: null },
        lots: [],
      },
    ],
    ledger: [
      {
        id: 'l1',
        kind: 'note',
        reason: 'purchase',
        delta: 5,
        balanceAfter: 7,
        reference: null,
        createdAt: '2026-09-20T00:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('the wallet', () => {
  it('says none rather than zero, lists lots in the API’s order, and the history', async () => {
    mockWallet.wallet.mockResolvedValue(walletView());
    await wrap(<WalletScreen />);
    expect(await screen.findByTestId('wallet-kind-superswipe')).toHaveTextContent(
      /Your plan includes none each week\./u,
    );
    expect(screen.getByTestId('wallet-available-spotlight')).toHaveTextContent('Unlimited');
    expect(screen.getByTestId('wallet-available-note')).toHaveTextContent('7 to use');
    const lots = screen.getAllByTestId('wallet-lot').map((node) => node.props.children as string);
    expect(lots[0]).toMatch(/^2 from your plan, expire/u);
    expect(lots[1]).toBe('5 bought, never expire');
    expect(screen.getByTestId('wallet-ledger')).toHaveTextContent(
      /Bought Notes · \+5 · balance 7/u,
    );
  });

  it('lists the store’s packs smallest first and re-reads the wallet when one settles', async () => {
    mockWallet.wallet.mockResolvedValue(walletView());
    await wrap(<WalletScreen />);
    const group = await screen.findByTestId('wallet-packs-note');
    expect(group).toBeTruthy();
    const labels = screen
      .getAllByRole('button')
      .map((node) => node.props.accessibilityLabel as string | undefined)
      .filter((label): label is string => label?.startsWith('Buy ') ?? false);
    expect(labels).toEqual(['Buy 5 Notes for £1.99', 'Buy 20 Notes for £6.99']);

    await fireEvent.press(screen.getByTestId('wallet-buy-notes-5'));
    expect(mockStoreSession.state.buy).toHaveBeenCalledWith('jeiger.notes.5');
    const before = mockWallet.wallet.mock.calls.length;
    await act(async () => mockStoreSession.settled?.());
    await waitFor(() => expect(mockWallet.wallet.mock.calls.length).toBe(before + 1));
  });

  it('says the wallet cannot be shown, and that the store is unavailable, without hiding the rest', async () => {
    mockWallet.wallet.mockResolvedValue(null);
    mockStoreSession.state = { ...mockStoreSession.state, session: null };
    await wrap(<WalletScreen />);
    expect(await screen.findByTestId('wallet-unreadable')).toHaveTextContent(
      WALLET_COPY.unreadable,
    );
    expect(screen.getByTestId('wallet-store-unavailable')).toBeTruthy();
  });
});

function supportRequest(overrides: Partial<SupportRequest> = {}): SupportRequest {
  return {
    id: ID(30),
    subject: 'Cannot log in',
    body: 'The code never arrives.',
    tier: 'priority',
    status: 'in_progress',
    dueAt: null,
    createdAt: '2026-09-27T10:00:00.000Z',
    updatedAt: '2026-09-27T10:00:00.000Z',
    closedAt: null,
    ...overrides,
  };
}

describe('help and support', () => {
  it('draws the list but no form while the switch is off', async () => {
    mockFlags.myFlagsOf.mockResolvedValue({ support_requests: false });
    mockSupport.mySupportRequests.mockResolvedValue([supportRequest()]);
    await wrap(<SupportScreen />);
    expect(await screen.findByTestId('support-closed')).toHaveTextContent(SUPPORT_COPY.closed);
    expect(screen.queryByTestId('support-form')).toBeNull();
    expect(screen.getByTestId(`support-request-${ID(30)}`)).toHaveTextContent(
      /Cannot log in.*Being looked at.*Priority/u,
    );
    expect(mockFlags.myFlagsOf).toHaveBeenCalledWith(['support_requests']);
  });

  it('says when the list could not be read rather than that nothing was asked', async () => {
    mockFlags.myFlagsOf.mockResolvedValue({ support_requests: true });
    mockSupport.mySupportRequests.mockRejectedValue(new Error('down'));
    await wrap(<SupportScreen />);
    expect(await screen.findByTestId('support-unreadable')).toBeTruthy();
    expect(screen.queryByTestId('support-none')).toBeNull();
  });

  it('checks the words first, files, clears and re-reads', async () => {
    mockFlags.myFlagsOf.mockResolvedValue({ support_requests: true });
    mockSupport.mySupportRequests.mockResolvedValue([]);
    mockSupport.fileSupportRequest.mockResolvedValue(supportRequest());
    await wrap(<SupportScreen />);
    await fireEvent.changeText(await screen.findByTestId('support-subject'), 'Hi');
    await fireEvent.press(screen.getByTestId('support-submit'));
    expect(mockSupport.fileSupportRequest).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('support-subject'), 'Cannot log in');
    await fireEvent.changeText(screen.getByTestId('support-body'), 'The code never arrives.');
    await fireEvent.press(screen.getByTestId('support-submit'));
    expect(mockSupport.fileSupportRequest).toHaveBeenCalledWith({
      subject: 'Cannot log in',
      body: 'The code never arrives.',
    });
    expect(await screen.findByTestId('support-filed')).toBeTruthy();
    expect(mockSupport.mySupportRequests).toHaveBeenCalledTimes(2);
  });

  it('names a refusal by its reason and keeps what was written', async () => {
    mockFlags.myFlagsOf.mockResolvedValue({ support_requests: true });
    mockSupport.mySupportRequests.mockResolvedValue([]);
    mockSupport.fileSupportRequest.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'Too many open.',
        fieldErrors: [],
        details: { reason: 'too_many_open' },
      } as never),
    );
    await wrap(<SupportScreen />);
    await fireEvent.changeText(await screen.findByTestId('support-subject'), 'Cannot log in');
    await fireEvent.changeText(screen.getByTestId('support-body'), 'The code never arrives.');
    await fireEvent.press(screen.getByTestId('support-submit'));
    expect(await screen.findByTestId('support-problem')).toHaveTextContent(
      SUPPORT_COPY.refusedTooMany,
    );
    expect(screen.getByTestId('support-subject').props.value).toBe('Cannot log in');
  });
});

function organizerRow(overrides: Partial<OrganizerVerification> = {}): OrganizerVerification {
  return {
    id: ID(40),
    subjectType: 'user',
    subjectId: mockMe.id,
    kind: 'organizer',
    status: 'pending',
    documentMediaIds: [ID(41)],
    reference: null,
    note: null,
    decidedAt: null,
    expiresAt: null,
    createdAt: '2026-09-27T10:00:00.000Z',
    ...overrides,
  };
}

/** One more picture through the organizer screen's camera, until `count` are listed. */
async function photograph(count: number): Promise<void> {
  await fireEvent.press(screen.getByTestId('organizer-open-camera'));
  await fireEvent.press(await screen.findByTestId('organizer-capture'));
  await waitFor(() => expect(screen.getAllByTestId('organizer-document')).toHaveLength(count));
}

describe('organizer verification', () => {
  it('draws no form while a request is pending', async () => {
    mockVerification.myOrganizerVerifications.mockResolvedValue([organizerRow()]);
    await wrap(<OrganizerVerificationScreen />);
    expect(await screen.findByTestId('organizer-standing-pending')).toBeTruthy();
    expect(screen.getByTestId('organizer-pending')).toBeTruthy();
    expect(screen.queryByTestId('organizer-form')).toBeNull();
  });

  it('shows a rejection’s note as written and offers a new request', async () => {
    mockVerification.myOrganizerVerifications.mockResolvedValue([
      organizerRow({
        status: 'rejected',
        note: 'The scan is blurred.',
        decidedAt: '2026-09-28T10:00:00.000Z',
      }),
    ]);
    await wrap(<OrganizerVerificationScreen />);
    expect(await screen.findByTestId('organizer-standing-rejected')).toBeTruthy();
    expect(screen.getAllByText('Reviewer’s note: The scan is blurred.').length).toBeGreaterThan(0);
    expect(screen.getByText('Send a new request')).toBeTruthy();
  });

  it('uploads each document as private media, submits, and re-sends the ids after a refusal', async () => {
    mockVerification.myOrganizerVerifications.mockResolvedValue([]);
    let upload = 0;
    mockMedia.uploadMedia.mockImplementation(async () => ({
      id: ID(60 + ++upload),
      status: 'ready',
    }));
    mockVerification.submitOrganizerVerification
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(organizerRow());
    await wrap(<OrganizerVerificationScreen />);

    // Nothing photographed: nothing is sent.
    await fireEvent.press(await screen.findByTestId('organizer-submit'));
    expect(screen.getByTestId('organizer-problem')).toHaveTextContent(/at least one/u);

    await photograph(1);
    await photograph(2);
    await fireEvent.changeText(screen.getByTestId('organizer-expiry'), '2027-02-31');
    await fireEvent.press(screen.getByTestId('organizer-submit'));
    expect(mockMedia.uploadMedia).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('organizer-expiry'), '2027-01-31');
    await fireEvent.changeText(screen.getByTestId('organizer-reference'), ' CH-1234 ');
    await fireEvent.press(screen.getByTestId('organizer-submit'));
    await waitFor(() =>
      expect(mockVerification.submitOrganizerVerification).toHaveBeenCalledTimes(1),
    );
    expect(mockMedia.uploadMedia).toHaveBeenCalledTimes(2);
    for (const call of mockMedia.uploadMedia.mock.calls) {
      expect(call[0]).toMatchObject({ ownerType: 'verification', ownerId: mockMe.id });
    }
    const body = {
      documentMediaIds: [ID(61), ID(62)],
      reference: 'CH-1234',
      expiresAt: '2027-01-31T23:59:59.000Z',
    };
    expect(mockVerification.submitOrganizerVerification).toHaveBeenLastCalledWith(body);
    expect(await screen.findByTestId('organizer-problem')).toBeTruthy();

    // The retry names the same uploads rather than uploading again.
    await fireEvent.press(screen.getByTestId('organizer-submit'));
    await waitFor(() =>
      expect(mockVerification.submitOrganizerVerification).toHaveBeenCalledTimes(2),
    );
    expect(mockMedia.uploadMedia).toHaveBeenCalledTimes(2);
    expect(mockVerification.submitOrganizerVerification).toHaveBeenLastCalledWith(body);
    expect(await screen.findByTestId('organizer-submitted')).toBeTruthy();
  });
});

describe('an upgrade notice', () => {
  it('links a plan or quota denial to the plan screen, and nothing else', async () => {
    await wrap(<UpgradeNotice feature="Liked You" reason="plan" />);
    await fireEvent.press(screen.getByTestId('upgrade-see-plans'));
    expect(mockRouter.push).toHaveBeenCalledWith('/plans');

    screen.unmount();
    await wrap(<UpgradeNotice feature="Liked You" reason="geo" />);
    expect(screen.queryByTestId('upgrade-see-plans')).toBeNull();
  });
});
