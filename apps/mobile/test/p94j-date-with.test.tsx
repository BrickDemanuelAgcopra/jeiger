/**
 * PRD §12 q450 on the phone — `app/events/date-with.tsx`, the product card's
 * "Who is the date with?". It offers the viewer's active matches and opens the
 * draft with the product and the chosen match; *Someone else*, or no match to
 * offer, opens it with the product only, as the card always did.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

import DateWithScreen from '../app/events/date-with';

const PRODUCT = '94a94a94-0000-4000-8000-0000000000aa';
const MATCH = '94a94a94-0000-4000-8000-0000000000bb';

const mockRouter = { replace: jest.fn() };
const mockFeed = { dateInvitees: jest.fn(), createEventDraft: jest.fn() };

jest.mock('expo-router', () => ({
  router: { replace: (...a: unknown[]) => mockRouter.replace(...a) },
  useLocalSearchParams: () => ({ productId: PRODUCT }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/lib/api/feed', () => ({
  dateInvitees: (...a: unknown[]) => mockFeed.dateInvitees(...a),
  createEventDraft: (...a: unknown[]) => mockFeed.createEventDraft(...a),
}));

beforeEach(() => {
  mockRouter.replace.mockReset();
  mockFeed.dateInvitees.mockReset();
  mockFeed.createEventDraft.mockReset();
  mockFeed.createEventDraft.mockResolvedValue({ id: 'draft-1' });
});

async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <DateWithScreen />
    </ThemeProvider>,
  );
}

describe('date-with (q450)', () => {
  it('opens the draft with the product and the chosen match', async () => {
    mockFeed.dateInvitees.mockResolvedValue([{ matchId: MATCH, name: 'Ada' }]);
    await draw();
    await fireEvent.press(await screen.findByText('With Ada'));
    await waitFor(() =>
      expect(mockFeed.createEventDraft).toHaveBeenCalledWith({
        fromProductId: PRODUCT,
        type: 'date',
        matchId: MATCH,
      }),
    );
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/events/new',
      params: { draftId: 'draft-1' },
    });
  });

  it('opens it with the product only for Someone else', async () => {
    mockFeed.dateInvitees.mockResolvedValue([{ matchId: MATCH, name: null }]);
    await draw();
    expect(await screen.findByText('With your match')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('date-with-someone-else'));
    await waitFor(() =>
      expect(mockFeed.createEventDraft).toHaveBeenCalledWith({
        fromProductId: PRODUCT,
        type: 'date',
      }),
    );
  });

  it('asks nothing when there is no match to offer', async () => {
    mockFeed.dateInvitees.mockResolvedValue([]);
    await draw();
    await waitFor(() =>
      expect(mockFeed.createEventDraft).toHaveBeenCalledWith({
        fromProductId: PRODUCT,
        type: 'date',
      }),
    );
    expect(screen.queryByTestId('date-with-someone-else')).toBeNull();
  });
});
