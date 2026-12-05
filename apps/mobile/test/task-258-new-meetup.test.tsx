/**
 * TASK-258 (`EVT-24`, PRD §12 q1486) on the phone — `app/events/new.tsx`. A
 * Meetup draft from a card opens Create Meetup Event's own screen: a name, a
 * start, a length and a description, and nothing is created until a start is
 * picked; a Date draft (TASK-259) adds who pays and the safety notes. With no
 * draft the title-only step stays.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

import NewEventScreen from '../app/events/new';

const mockRouter = { replace: jest.fn() };
const mockEvents = {
  createEvent: jest.fn(),
  eventDraft: jest.fn(),
  formRules: jest.fn(),
  patchEvent: jest.fn(),
  participants: jest.fn(),
  schemes: jest.fn(),
  setCostShare: jest.fn(),
};

jest.mock('expo-router', () => ({
  router: { replace: (...a: unknown[]) => mockRouter.replace(...a) },
  useLocalSearchParams: () => ({ draftId: 'draft-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/lib/api/events', () => ({
  createEvent: (...a: unknown[]) => mockEvents.createEvent(...a),
  eventDraft: (...a: unknown[]) => mockEvents.eventDraft(...a),
  formRules: (...a: unknown[]) => mockEvents.formRules(...a),
  patchEvent: (...a: unknown[]) => mockEvents.patchEvent(...a),
  participants: (...a: unknown[]) => mockEvents.participants(...a),
  schemes: (...a: unknown[]) => mockEvents.schemes(...a),
  setCostShare: (...a: unknown[]) => mockEvents.setCostShare(...a),
}));

beforeEach(() => {
  for (const mock of Object.values(mockEvents)) mock.mockReset();
  mockRouter.replace.mockReset();
  mockEvents.formRules.mockResolvedValue(null);
  mockEvents.createEvent.mockResolvedValue({ id: 'event-1' });
});

async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <NewEventScreen />
    </ThemeProvider>,
  );
}

describe('new event from a Meetup card (TASK-258)', () => {
  it("draws the Meetup's own screen and creates nothing without a start", async () => {
    mockEvents.eventDraft.mockResolvedValue({
      id: 'draft-1',
      type: 'meetup',
      venueBusinessId: null,
    });
    await draw();
    expect(await screen.findByText('Create a Meetup')).toBeTruthy();
    expect(screen.getByTestId('new-meetup-duration')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('new-event-title'), 'Coffee walk');
    await fireEvent.press(screen.getByTestId('new-event-submit'));
    expect(await screen.findByText('Pick a date and a start time.')).toBeTruthy();
    expect(mockEvents.createEvent).not.toHaveBeenCalled();
  });

  it("draws the Date's own screen with who pays (TASK-259)", async () => {
    mockEvents.eventDraft.mockResolvedValue({ id: 'draft-1', type: 'date', venueBusinessId: null });
    await draw();
    expect(await screen.findByText('Set up a date')).toBeTruthy();
    expect(screen.getByTestId('new-date-payer')).toBeTruthy();
    expect(screen.getByTestId('new-date-safety')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('new-event-title'), 'Dinner');
    await fireEvent.press(screen.getByTestId('new-event-submit'));
    expect(await screen.findByText('Pick a date and a start time.')).toBeTruthy();
    expect(mockEvents.createEvent).not.toHaveBeenCalled();
  });

  it('keeps the title-only step with no draft', async () => {
    mockEvents.eventDraft.mockResolvedValue(null);
    await draw();
    await waitFor(() => expect(mockEvents.eventDraft).toHaveBeenCalled());
    expect(screen.queryByTestId('new-meetup-duration')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('new-event-title'), 'Dinner');
    await fireEvent.press(screen.getByTestId('new-event-submit'));
    await waitFor(() => expect(mockEvents.createEvent).toHaveBeenCalled());
    expect(mockEvents.patchEvent).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith('/events/event-1/edit');
  });
});
