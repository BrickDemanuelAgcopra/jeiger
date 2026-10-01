/**
 * An event's registration form, answered on the phone (`RSVP-1`, `NET-1`;
 * P100j · TASK-100j; ADR-139).
 *
 * The rules are the contracts' and property-tested there; this proves the
 * screen asks them: only `visibleFieldIds` are drawn (a condition met, the
 * region's restricted questions left out), Going sends `registrationAnswersOf`
 * — never an answer to a question a condition hid again — a refusal naming a
 * question is shown beside it, and a waitlist claim carries the same answers.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import { FormFieldSchema, type ErrorEnvelope, type FormField } from '@jeiger/contracts';

const mockEvents = {
  event: jest.fn(),
  costShare: jest.fn(),
  rsvpSettings: jest.fn(),
  myRsvp: jest.fn(),
  setRsvp: jest.fn(),
};
jest.mock('@/lib/api/events', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/events')>('@/lib/api/events');
  return {
    ...actual,
    event: (...a: unknown[]) => mockEvents.event(...a),
    costShare: (...a: unknown[]) => mockEvents.costShare(...a),
    rsvpSettings: (...a: unknown[]) => mockEvents.rsvpSettings(...a),
    myRsvp: (...a: unknown[]) => mockEvents.myRsvp(...a),
    setRsvp: (...a: unknown[]) => mockEvents.setRsvp(...a),
  };
});

const mockQueue = { myWaitlistEntry: jest.fn() };
jest.mock('@/lib/api/attendance', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/attendance')>('@/lib/api/attendance');
  return {
    ...actual,
    myWaitlistEntry: (...a: unknown[]) => mockQueue.myWaitlistEntry(...a),
    ticketTiers: jest.fn().mockResolvedValue(null),
  };
});
jest.mock('@/lib/api/invitations', () => ({ myInvitation: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/api/share-date', () => ({ dateShare: jest.fn().mockResolvedValue(null) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  usePathname: () => '/events/e-1',
  useLocalSearchParams: () => ({ eventId: 'e-1' }),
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
import EventScreen from '../app/events/[eventId]/index';

const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

const PUBLIC_EVENT = {
  id: 'e-1',
  type: 'standard',
  status: 'published',
  groupId: null,
  organizerUserId: 'organizer-1',
  title: 'Supper club',
  description: null,
  startsAt: '2026-10-25T18:00:00.000Z',
  durationMin: 120,
  timezone: 'Europe/London',
  format: 'in_person',
  isPaid: false,
  venueBusinessId: null,
  locationId: null,
  address: null,
  directions: null,
  categoryId: null,
  coverMediaId: null,
  currency: 'GBP',
  createdFromProductId: null,
  themeProductIds: [],
  topicIds: [],
  hosts: [],
  publishedAt: '2026-09-24T10:00:00.000Z',
  cancelledAt: null,
  cancelReason: null,
  online: null,
  seriesId: null,
  occurrenceStartsAt: null,
  createdAt: '2026-09-24T10:00:00.000Z',
  updatedAt: '2026-09-24T10:00:00.000Z',
};

const field = (raw: Record<string, unknown>): FormField =>
  FormFieldSchema.parse({ label: `Question ${String(raw['id'])}`, ...raw });

const QUESTIONS = [
  field({ id: 'bring', type: 'yes_no', label: 'Bringing food?' }),
  field({
    id: 'dish',
    type: 'text',
    label: 'What dish?',
    showWhen: { fieldId: 'bring', equals: 'yes' },
  }),
  field({ id: 'faith', type: 'text', label: 'Religion', sensitive: 'religion' }),
  field({ id: 'terms', type: 'consent', label: 'I accept the code of conduct', required: true }),
];

const settings = (restricted: string[] = [], waitlistEnabled = false) => ({
  eventId: 'e-1',
  capacity: 50,
  opensAt: '2026-09-24T10:00:00.000Z',
  closesAt: '2026-10-25T17:00:00.000Z',
  maxGuests: 0,
  questions: QUESTIONS,
  restrictedQuestionIds: restricted,
  headcount: 3,
  placesLeft: 47,
  waitlistEnabled,
  waitlistCount: 1,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.event.mockResolvedValue(PUBLIC_EVENT);
  mockEvents.costShare.mockResolvedValue(null);
  mockEvents.rsvpSettings.mockResolvedValue(settings());
  mockEvents.myRsvp.mockResolvedValue(null);
  mockEvents.setRsvp.mockResolvedValue(undefined);
  mockQueue.myWaitlistEntry.mockResolvedValue(null);
});

async function open(): Promise<void> {
  await render(wrap(<EventScreen />));
  await waitFor(() => expect(screen.getByTestId('registration-questions')).toBeTruthy());
}

describe('answering the registration form', () => {
  it('asks a conditional question once its condition is met, and sends only what is asked', async () => {
    await open();
    expect(screen.queryByTestId('answer-dish')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Yes'));
    await waitFor(() => expect(screen.getByTestId('answer-dish')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('answer-dish'), 'Soup');
    await fireEvent.press(screen.getByTestId('answer-terms'));
    // Changing the answer back hides the dish again; what was typed is not sent.
    await fireEvent.press(screen.getByLabelText('No'));
    await waitFor(() => expect(screen.queryByTestId('answer-dish')).toBeNull());

    await fireEvent.press(screen.getByTestId('rsvp-going'));
    await waitFor(() => expect(mockEvents.setRsvp).toHaveBeenCalled());
    expect(mockEvents.setRsvp).toHaveBeenCalledWith('e-1', 'going', 0, [
      { questionId: 'bring', value: 'no' },
      { questionId: 'terms', value: true },
    ]);
  });

  it('leaves out a question this person’s region does not let the event ask', async () => {
    mockEvents.rsvpSettings.mockResolvedValue(settings(['faith']));
    await open();
    expect(screen.queryByTestId('answer-faith')).toBeNull();
    expect(screen.getByTestId('answer-terms')).toBeTruthy();
  });

  it('starts from the answers already given', async () => {
    mockEvents.myRsvp.mockResolvedValue({
      id: 'r-1',
      eventId: 'e-1',
      status: 'going',
      guests: 0,
      answers: [
        { questionId: 'bring', value: 'yes' },
        { questionId: 'dish', value: 'Stew' },
      ],
      respondedAt: '2026-09-30T10:00:00.000Z',
    });
    await open();
    await waitFor(() => expect(screen.getByTestId('answer-dish')).toBeTruthy());
    expect(screen.getByTestId('answer-dish').props.value).toBe('Stew');
  });

  it('shows a refusal beside the question it names, and clears it once answered', async () => {
    mockEvents.setRsvp.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Please agree to continue.',
        fieldErrors: [],
        details: { reason: 'answer_required', questionId: 'terms' },
      } as ErrorEnvelope),
    );
    await open();
    await fireEvent.press(screen.getByTestId('rsvp-going'));
    await waitFor(() => expect(screen.getByTestId('answer-terms-error')).toBeTruthy());
    expect(screen.getByTestId('answer-terms-error')).toHaveTextContent(
      'Please answer this question.',
    );
    await fireEvent.press(screen.getByTestId('answer-terms'));
    expect(screen.queryByTestId('answer-terms-error')).toBeNull();
  });

  it('sends nothing with “Can’t go”', async () => {
    mockEvents.myRsvp.mockResolvedValue({
      id: 'r-1',
      eventId: 'e-1',
      status: 'going',
      guests: 0,
      answers: [{ questionId: 'terms', value: true }],
      respondedAt: '2026-09-30T10:00:00.000Z',
    });
    await open();
    await fireEvent.press(screen.getByTestId('rsvp-not-going'));
    await waitFor(() => expect(mockEvents.setRsvp).toHaveBeenCalledWith('e-1', 'not_going', 0, []));
  });

  it('carries the same answers on a waitlist claim', async () => {
    mockEvents.rsvpSettings.mockResolvedValue(settings([], true));
    mockQueue.myWaitlistEntry.mockResolvedValue({
      id: 'w-1',
      eventId: 'e-1',
      status: 'offered',
      guests: 1,
      position: 1,
      joinedAt: '2026-09-30T09:00:00.000Z',
      offeredAt: new Date(Date.now() - 60_000).toISOString(),
      claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      resolvedAt: null,
    });
    await open();
    await fireEvent.press(screen.getByTestId('answer-terms'));
    await waitFor(() => expect(screen.getByTestId('waitlist-claim')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('waitlist-claim'));
    await waitFor(() =>
      expect(mockEvents.setRsvp).toHaveBeenCalledWith('e-1', 'going', 1, [
        { questionId: 'terms', value: true },
      ]),
    );
  });
});
