/**
 * TASK-103c on the phone (`RSVP-5`): the dues card, the fundraising card, and
 * _My dues_ / _My donations_.
 *
 * What is proved here, because a device run cannot show most of it:
 *
 * - **The card is the web's (q656).** Join, Pay and Donate each open the web
 *   page that takes the card — the group page, `/events/:id/donate` — and no
 *   payment route is ever called from the phone.
 * - **What takes no card is native**: stopping dues, resuming dues set to stop
 *   (with an `Idempotency-Key`, a new one per decision), pledging the typed
 *   amount in the campaign's own decimals, and withdrawing a pledge.
 * - **The figures are the read's**: the price with its fee, the totals bar's
 *   value (full past the goal), an anonymous donor with no name, and a donor
 *   whose name was not found never called "Anonymous".
 * - The two lists name their group or event from its own read.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { DonorList, FundraisingView, GroupDuesView, MemberDues } from '@jeiger/contracts';

const mockGiving = {
  groupDues: jest.fn(),
  cancelDues: jest.fn(),
  resumeDues: jest.fn(),
  myDues: jest.fn(),
  fundraisingView: jest.fn(),
  fundraisingDonors: jest.fn(),
  pledge: jest.fn(),
  withdrawPledge: jest.fn(),
  myDonations: jest.fn(),
};
jest.mock('@/lib/api/giving', () => ({
  groupDues: (...a: unknown[]) => mockGiving.groupDues(...a),
  cancelDues: (...a: unknown[]) => mockGiving.cancelDues(...a),
  resumeDues: (...a: unknown[]) => mockGiving.resumeDues(...a),
  myDues: (...a: unknown[]) => mockGiving.myDues(...a),
  fundraisingView: (...a: unknown[]) => mockGiving.fundraisingView(...a),
  fundraisingDonors: (...a: unknown[]) => mockGiving.fundraisingDonors(...a),
  pledge: (...a: unknown[]) => mockGiving.pledge(...a),
  withdrawPledge: (...a: unknown[]) => mockGiving.withdrawPledge(...a),
  myDonations: (...a: unknown[]) => mockGiving.myDonations(...a),
}));

const mockGroup = jest.fn();
jest.mock('@/lib/api/groups', () => ({ group: (...a: unknown[]) => mockGroup(...a) }));
const mockEvent = jest.fn();
jest.mock('@/lib/api/events', () => ({ event: (...a: unknown[]) => mockEvent(...a) }));

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { Linking } from 'react-native';

import { DuesCard } from '@/components/giving/DuesCard';
import { FundraisingCard } from '@/components/giving/FundraisingCard';
import MyDonationsScreen from '../app/donations';
import MyDuesScreen from '../app/dues';

const GROUP = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ID = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const AT = '2026-01-15T10:00:00.000Z';
const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

const mine = (overrides: Partial<MemberDues> = {}): MemberDues => ({
  id: ID,
  groupId: GROUP,
  status: 'active',
  interval: 'month',
  currency: 'USD',
  feeExempt: false,
  currentPeriodStart: AT,
  currentPeriodEnd: '2026-02-15T10:00:00.000Z',
  trialEndsAt: null,
  nextChargeAt: '2026-02-15T10:00:00.000Z',
  cancelAtPeriodEnd: false,
  openCharge: null,
  createdAt: AT,
  ...overrides,
});

const plan: NonNullable<GroupDuesView['plan']> = {
  groupId: GROUP,
  status: 'active',
  amountMinor: 1_000,
  currency: 'USD',
  interval: 'month',
  trialDays: 0,
  updatedAt: AT,
};

const duesView = (overrides: Partial<GroupDuesView> = {}): GroupDuesView => ({
  plan,
  mine: null,
  trialAvailable: false,
  price: { currency: 'USD', amountMinor: 1_000, feeMinor: 40, totalMinor: 1_040, feeExempt: false },
  ...overrides,
});

let openURL: jest.SpyInstance;
beforeEach(() => {
  for (const mock of Object.values(mockGiving)) mock.mockReset();
  mockGroup.mockReset();
  mockEvent.mockReset();
  mockRouter.push.mockReset();
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});
afterEach(() => {
  openURL.mockRestore();
});

describe('the dues card', () => {
  it('shows the price with its fee, and sends Join to the web group page', async () => {
    mockGiving.groupDues.mockResolvedValue(duesView());
    const view = await render(wrap(<DuesCard groupId={GROUP} slug="hikers" />));
    expect(await screen.findByTestId('dues-price')).toHaveTextContent('$10.00 a month');
    expect(screen.getByTestId('dues-fee')).toHaveTextContent(/\$0\.40 service fee — \$10\.40/u);
    await fireEvent.press(screen.getByTestId('dues-join'));
    expect(openURL).toHaveBeenCalledWith('https://jeiger.test/groups/hikers');
    expect(mockGiving.resumeDues).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('draws nothing where dues are refused here, or the group takes none', async () => {
    mockGiving.groupDues.mockResolvedValue({
      refused: true,
      status: 409,
      reason: 'dues_unavailable',
      message: 'Membership dues are not available.',
    });
    const view = await render(wrap(<DuesCard groupId={GROUP} slug="hikers" />));
    await waitFor(() => expect(mockGiving.groupDues).toHaveBeenCalled());
    expect(screen.queryByTestId('dues-card')).toBeNull();
    await view.unmount();
  });

  it('stops dues natively, with no card and no key', async () => {
    mockGiving.groupDues
      .mockResolvedValueOnce(duesView({ mine: mine() }))
      .mockResolvedValue(duesView({ mine: mine({ cancelAtPeriodEnd: true }) }));
    mockGiving.cancelDues.mockResolvedValue(mine({ cancelAtPeriodEnd: true }));
    const view = await render(wrap(<DuesCard groupId={GROUP} slug="hikers" />));
    await fireEvent.press(await screen.findByTestId('dues-cancel'));
    await waitFor(() => expect(mockGiving.cancelDues).toHaveBeenCalledWith(GROUP));
    expect(await screen.findByTestId('dues-resume')).toBeOnTheScreen();
    expect(screen.getByTestId('dues-mine')).toHaveTextContent(/^Your dues end on/u);
    await view.unmount();
  });

  it('resumes natively with a key per decision, and hands a bank challenge to the web', async () => {
    mockGiving.groupDues.mockResolvedValue(duesView({ mine: mine({ cancelAtPeriodEnd: true }) }));
    mockGiving.resumeDues
      .mockResolvedValueOnce({ dues: mine(), transactionId: null, clientSecret: null })
      .mockResolvedValueOnce({
        dues: mine({ status: 'pending' }),
        transactionId: ID,
        clientSecret: 'pi_secret',
      });
    const view = await render(wrap(<DuesCard groupId={GROUP} slug="hikers" />));
    await fireEvent.press(await screen.findByTestId('dues-resume'));
    await waitFor(() => expect(mockGiving.resumeDues).toHaveBeenCalledTimes(1));
    await fireEvent.press(await screen.findByTestId('dues-resume'));
    await waitFor(() => expect(mockGiving.resumeDues).toHaveBeenCalledTimes(2));
    const [first, second] = mockGiving.resumeDues.mock.calls.map((call) => call[1] as string);
    expect(first).toMatch(/^m-/u);
    // Stopping and resuming again is a new decision: never a replay of the last.
    expect(second).not.toBe(first);
    expect(await screen.findByTestId('dues-hand-off')).toBeOnTheScreen();
    await view.unmount();
  });

  it('sends Pay for an owed period to the web, at what is owed', async () => {
    mockGiving.groupDues.mockResolvedValue(
      duesView({
        mine: mine({
          status: 'past_due',
          openCharge: {
            id: ID,
            status: 'open',
            periodStart: AT,
            periodEnd: AT,
            currency: 'USD',
            amountMinor: 1_000,
            feeMinor: 40,
            totalMinor: 1_040,
            refundedMinor: 0,
            attempts: 2,
            nextRetryAt: null,
            paidAt: null,
            createdAt: AT,
          },
        }),
      }),
    );
    const view = await render(wrap(<DuesCard groupId={GROUP} slug="hikers" />));
    expect(await screen.findByTestId('dues-pay')).toHaveTextContent('Pay $10.40 in your browser');
    expect(screen.getByTestId('dues-owed')).toHaveTextContent('Owed: $10.40');
    await view.unmount();
  });
});

const campaign = (overrides: Partial<FundraisingView> = {}): FundraisingView => ({
  campaign: {
    eventId: EVENT,
    status: 'active',
    goalMinor: 100_000,
    currency: 'USD',
    deadline: '2099-01-01T00:00:00.000Z',
    closedAt: null,
    totals: {
      goalMinor: 100_000,
      raisedMinor: 140_000,
      remainingMinor: 0,
      percent: 140,
      goalReached: true,
      donorCount: 3,
      donationCount: 3,
      pledgedMinor: 0,
      pledgeCount: 0,
    },
    updatedAt: AT,
  },
  canDonate: true,
  mine: { donations: [], pledge: null },
  ...overrides,
});

const DONORS: DonorList = {
  items: [
    { displayName: 'Ada', anonymous: false, amountMinor: 5_000, currency: 'USD', at: AT },
    { displayName: null, anonymous: true, amountMinor: 9_000, currency: 'USD', at: AT },
    { displayName: null, anonymous: false, amountMinor: 1_000, currency: 'USD', at: AT },
  ],
  total: 3,
};

describe('the fundraising card', () => {
  it('fills the bar full past the goal, names donors honestly, and sends Donate to the web', async () => {
    mockGiving.fundraisingView.mockResolvedValue(campaign());
    mockGiving.fundraisingDonors.mockResolvedValue(DONORS);
    const view = await render(
      wrap(<FundraisingCard eventId={EVENT} signedIn onSignIn={jest.fn()} />),
    );
    expect(await screen.findByLabelText('Raised towards the goal')).toHaveProp(
      'accessibilityValue',
      { min: 0, max: 100, now: 100 },
    );
    expect(screen.getByText('140% · goal reached')).toBeOnTheScreen();
    const lines = screen.getAllByTestId('fundraising-donor');
    expect(lines[0]).toHaveTextContent(/^Ada/u);
    expect(lines[1]).toHaveTextContent(/^Anonymous/u);
    // A name the lookup did not find is not a donor's choice to stay anonymous.
    expect(lines[2]).toHaveTextContent(/^A supporter/u);
    await fireEvent.press(screen.getByTestId('fundraising-donate'));
    expect(openURL).toHaveBeenCalledWith(`https://jeiger.test/events/${EVENT}/donate`);
    await view.unmount();
  });

  it('pledges the typed amount in the campaign’s decimals, natively', async () => {
    mockGiving.fundraisingView.mockResolvedValue(campaign());
    mockGiving.fundraisingDonors.mockResolvedValue({ items: [], total: 0 });
    mockGiving.pledge.mockResolvedValue({});
    const view = await render(
      wrap(<FundraisingCard eventId={EVENT} signedIn onSignIn={jest.fn()} />),
    );
    await fireEvent.changeText(await screen.findByTestId('pledge-amount'), '25.50');
    await fireEvent.press(screen.getByTestId('pledge-anonymous'));
    await fireEvent.press(screen.getByTestId('pledge-submit'));
    await waitFor(() =>
      expect(mockGiving.pledge).toHaveBeenCalledWith(EVENT, {
        amountMinor: 2_550,
        anonymous: true,
      }),
    );
    await view.unmount();
  });

  it('refuses an amount it would have to guess, and sends nothing', async () => {
    mockGiving.fundraisingView.mockResolvedValue(campaign());
    mockGiving.fundraisingDonors.mockResolvedValue({ items: [], total: 0 });
    const view = await render(
      wrap(<FundraisingCard eventId={EVENT} signedIn onSignIn={jest.fn()} />),
    );
    await fireEvent.changeText(await screen.findByTestId('pledge-amount'), '1,250.00');
    await fireEvent.press(screen.getByTestId('pledge-submit'));
    expect(screen.getByText('Enter an amount, like 25 or 25.50.')).toBeOnTheScreen();
    expect(mockGiving.pledge).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('keeps or withdraws an open pledge, and lets it go even once nothing new is taken', async () => {
    const pledge = {
      id: ID,
      eventId: EVENT,
      status: 'open' as const,
      currency: 'USD',
      amountMinor: 2_500,
      anonymous: false,
      fulfilledDonationId: null,
      createdAt: AT,
    };
    mockGiving.fundraisingView.mockResolvedValue(
      campaign({ canDonate: false, mine: { donations: [], pledge } }),
    );
    mockGiving.fundraisingDonors.mockResolvedValue({ items: [], total: 0 });
    mockGiving.withdrawPledge.mockResolvedValue(undefined);
    const view = await render(
      wrap(<FundraisingCard eventId={EVENT} signedIn onSignIn={jest.fn()} />),
    );
    expect(await screen.findByTestId('fundraising-my-pledge')).toHaveTextContent(
      /You pledged \$25\.00\./u,
    );
    expect(screen.queryByTestId('fundraising-donate')).toBeNull();
    expect(screen.queryByTestId('pledge-form')).toBeNull();
    await fireEvent.press(screen.getByTestId('pledge-withdraw'));
    await waitFor(() => expect(mockGiving.withdrawPledge).toHaveBeenCalledWith(EVENT));
    await view.unmount();
  });

  it('asks a visitor to sign in instead of offering a pledge', async () => {
    mockGiving.fundraisingView.mockResolvedValue(campaign({ canDonate: false, mine: null }));
    mockGiving.fundraisingDonors.mockResolvedValue({ items: [], total: 0 });
    const onSignIn = jest.fn();
    const view = await render(
      wrap(<FundraisingCard eventId={EVENT} signedIn={false} onSignIn={onSignIn} />),
    );
    await fireEvent.press(await screen.findByTestId('fundraising-sign-in'));
    expect(onSignIn).toHaveBeenCalled();
    expect(screen.queryByTestId('pledge-form')).toBeNull();
    await view.unmount();
  });
});

describe('the two lists', () => {
  it('names each group from its own read, and opens it', async () => {
    mockGiving.myDues.mockResolvedValue([mine({ status: 'trialing', trialEndsAt: AT })]);
    mockGroup.mockResolvedValue({ id: GROUP, slug: 'hikers', name: 'Hikers' });
    const view = await render(wrap(<MyDuesScreen />));
    const row = await screen.findByTestId('my-dues-row');
    expect(row).toHaveTextContent(/Hikers/u);
    expect(row).toHaveTextContent(/free trial/u);
    expect(mockGroup).toHaveBeenCalledWith(GROUP);
    await fireEvent.press(row);
    expect(mockRouter.push).toHaveBeenCalledWith('/groups/hikers');
    await view.unmount();
  });

  it('lists a gift with what was charged, and says a vanished event is gone', async () => {
    mockGiving.myDonations.mockResolvedValue([
      {
        id: ID,
        eventId: EVENT,
        status: 'paid',
        currency: 'USD',
        amountMinor: 5_000,
        feeMinor: 200,
        totalMinor: 5_200,
        refundedMinor: 0,
        anonymous: true,
        pledgeId: null,
        paidAt: AT,
        createdAt: AT,
      },
    ]);
    mockEvent.mockResolvedValue(null);
    const view = await render(wrap(<MyDonationsScreen />));
    const row = await screen.findByTestId('my-donation-row');
    expect(row).toHaveTextContent(/An event you can no longer see/u);
    expect(row).toHaveTextContent(/\$50\.00 gift · \$52\.00 charged/u);
    expect(row).toHaveTextContent(/Given anonymously/u);
    await view.unmount();
  });
});
