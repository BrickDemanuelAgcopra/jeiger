/**
 * PRD §12 q459 — the phone's response console words a participant's status and
 * a round's status as the web does, from the contracts' labels, rather than
 * printing the enum ("CounterProposed"). `apps/web/test/unit/status-labels.test.ts`
 * holds the web's catalogue to the same labels.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { EventResponsesView } from '@jeiger/contracts';

import ResponsesScreen from '../app/events/[eventId]/responses';

const EVENT_ID = '94a94a94-0000-4000-8000-000000000001';
const mockParams = { eventId: EVENT_ID };
const mockResponses = { eventResponses: jest.fn() };

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  Link: ({ children }: { children: React.ReactNode }) => children,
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
jest.mock('@/lib/api/invitations', () => ({
  eventResponses: (...a: unknown[]) => mockResponses.eventResponses(...a),
  decideProposal: jest.fn(),
  resendInvitation: jest.fn(),
}));

const soon = new Date(Date.now() + 86_400_000).toISOString();

const VIEW: EventResponsesView = {
  eventId: EVENT_ID,
  eventType: 'meetup',
  state: 'PartiallyAccepted',
  scheme: 'EQUAL',
  inviteExpiresAt: soon,
  maxRounds: 3,
  counts: { Invited: 0, Accepted: 1, Rejected: 0, CounterProposed: 1 },
  participants: [
    {
      participantId: '94a94a94-0000-4000-8000-000000000011',
      name: 'Ada',
      status: 'CounterProposed',
      sharePct: 50,
      respondedAt: new Date().toISOString(),
      linkOpen: false,
      roundsUsed: 1,
      pendingRoundId: '94a94a94-0000-4000-8000-000000000021',
      rounds: [
        {
          id: '94a94a94-0000-4000-8000-000000000021',
          roundNo: 1,
          status: 'pending',
          proposedPct: 30,
          proposedStartsAt: null,
          proposedVenue: null,
          createdAt: new Date().toISOString(),
          expiresAt: soon,
          decidedAt: null,
        },
      ],
    },
    {
      participantId: '94a94a94-0000-4000-8000-000000000012',
      name: 'Grace',
      status: 'Accepted',
      sharePct: 50,
      respondedAt: new Date().toISOString(),
      linkOpen: false,
      roundsUsed: 0,
      pendingRoundId: null,
      rounds: [],
    },
  ],
};

describe('response console status words (q459)', () => {
  it('draws Counter-proposed and a round as "waiting", never the enum', async () => {
    mockResponses.eventResponses.mockResolvedValue(VIEW);
    await render(
      <ThemeProvider>
        <ResponsesScreen />
      </ThemeProvider>,
    );

    expect(await screen.findByText('Counter-proposed')).toBeTruthy();
    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(screen.getByText('Round 1 · waiting')).toBeTruthy();
    expect(screen.queryByText('CounterProposed')).toBeNull();
    expect(screen.queryByText('Round 1 · pending')).toBeNull();
  });
});

/*
 * PRD §12 q453 — a `mode` refusal naming a missing photo verification opens
 * verification; a plain one keeps "Go to settings".
 */
describe('Date Mode refusal that needs a verification (q453)', () => {
  it('draws the verification notice and opens VERIFICATION_DEEP_LINK', async () => {
    const { RefusedSection } = jest.requireActual<typeof import('@/components/dating/parts')>(
      '@/components/dating/parts',
    );
    const { VERIFICATION_DEEP_LINK } =
      jest.requireActual<typeof import('@jeiger/contracts')>('@jeiger/contracts');
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>('expo-router');
    await render(
      <ThemeProvider>
        <RefusedSection
          refused={{
            refused: true,
            status: 403,
            reason: 'mode',
            message: 'Verify your photo to use dating here.',
            requires: 'photo_verification',
          }}
          feature="the deck"
        />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('dating-needs-verification')).toBeTruthy();
    expect(screen.queryByTestId('dating-mode-off')).toBeNull();
    await fireEvent.press(screen.getByTestId('dating-verify-photo'));
    expect(router.push).toHaveBeenCalledWith(VERIFICATION_DEEP_LINK);
  });

  it('keeps Go to settings for a plain mode refusal', async () => {
    const { RefusedSection } = jest.requireActual<typeof import('@/components/dating/parts')>(
      '@/components/dating/parts',
    );
    await render(
      <ThemeProvider>
        <RefusedSection
          refused={{ refused: true, status: 403, reason: 'mode', message: 'x' }}
          feature="the deck"
        />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('dating-mode-off')).toBeTruthy();
    expect(screen.queryByTestId('dating-needs-verification')).toBeNull();
  });
});
