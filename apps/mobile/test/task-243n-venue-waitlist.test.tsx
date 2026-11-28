/**
 * TASK-243n (`RST-6`): the phone's lane waitlist section.
 *
 * - every refusal the API can give has the web's sentence, word for word;
 * - a full slot offers Join; a waiting event shows its place and Leave;
 * - an offer shows Claim and Let them go, and Claim sends the claim;
 * - a refusal is worded by its reason;
 * - nothing renders when the event cannot wait and never did.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  VENUE_WAITLIST_CLAIM_REFUSALS,
  VENUE_WAITLIST_JOIN_REFUSALS,
  type VenueWaitlistEntry,
  type VenueWaitlistView,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import {
  VENUE_WAITLIST_REFUSAL_TEXT,
  VenueWaitlistSection,
} from '@/components/events/VenueWaitlistSection';
import { ApiError } from '@/lib/api/client';

const mockEvents = {
  venueWaitlist: jest.fn(),
  changeVenueWaitlist: jest.fn(),
};
jest.mock('@/lib/api/events', () => ({
  venueWaitlist: (...args: unknown[]) => mockEvents.venueWaitlist(...args),
  changeVenueWaitlist: (...args: unknown[]) => mockEvents.changeVenueWaitlist(...args),
}));
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const entry = (overrides: Partial<VenueWaitlistEntry>): VenueWaitlistEntry => ({
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000401',
  status: 'waiting',
  joinedAt: '2030-06-06T10:00:00.000Z',
  slotStart: '2030-06-07T19:00:00.000Z',
  slotEnd: '2030-06-07T21:00:00.000Z',
  unitsRequested: 1,
  position: 2,
  offerExpiresAt: null,
  ...overrides,
});
const view = (overrides: Partial<VenueWaitlistView>): VenueWaitlistView => ({
  entry: null,
  joinable: false,
  refusal: null,
  claimMinutes: 15,
  ...overrides,
});

async function draw() {
  await render(
    <ThemeProvider>
      <VenueWaitlistSection eventId={EVENT} locked={false} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  for (const mock of Object.values(mockEvents)) mock.mockReset();
});

describe('the words', () => {
  it('words every refusal exactly as the web does', () => {
    const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
      events: { venueWaitlist: { refusal: Record<string, string> } };
    };
    for (const reason of [...VENUE_WAITLIST_JOIN_REFUSALS, ...VENUE_WAITLIST_CLAIM_REFUSALS]) {
      expect(VENUE_WAITLIST_REFUSAL_TEXT[reason]).toBe(web.events.venueWaitlist.refusal[reason]);
    }
  });
});

describe('the section', () => {
  it('offers Join for a full slot and sends it', async () => {
    mockEvents.venueWaitlist.mockResolvedValue(view({ joinable: true }));
    mockEvents.changeVenueWaitlist.mockResolvedValue(view({ entry: entry({ position: 1 }) }));
    await draw();
    await fireEvent.press(await screen.findByTestId('venue-waitlist-join'));
    expect(mockEvents.changeVenueWaitlist).toHaveBeenCalledWith(EVENT, 'join');
    expect((await screen.findByTestId('venue-waitlist-waiting')).props.children).toMatch(
      /number 1 in line/,
    );
  });

  it('shows an offer with Claim and Let them go, and Claim sends the claim', async () => {
    mockEvents.venueWaitlist.mockResolvedValue(
      view({
        entry: entry({
          status: 'offered',
          position: null,
          offerExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        }),
      }),
    );
    mockEvents.changeVenueWaitlist.mockResolvedValue(
      view({ entry: entry({ status: 'claimed', position: null }) }),
    );
    await draw();
    expect(await screen.findByTestId('venue-waitlist-offered')).toBeTruthy();
    expect(screen.getByText('Let them go')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('venue-waitlist-claim'));
    expect(mockEvents.changeVenueWaitlist).toHaveBeenCalledWith(EVENT, 'claim');
    expect(await screen.findByTestId('venue-waitlist-claimed')).toBeTruthy();
  });

  it('words a refusal by its reason', async () => {
    mockEvents.venueWaitlist.mockResolvedValue(view({ joinable: true }));
    mockEvents.changeVenueWaitlist.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'The waitlist refused: available.',
        fieldErrors: [],
        details: { reason: 'available' },
      } as never),
    );
    await draw();
    await fireEvent.press(await screen.findByTestId('venue-waitlist-join'));
    expect((await screen.findByTestId('venue-waitlist-failure')).props.children).toBe(
      VENUE_WAITLIST_REFUSAL_TEXT.available,
    );
  });

  it('renders nothing when the event cannot wait and never did', async () => {
    mockEvents.venueWaitlist.mockResolvedValue(view({ refusal: 'not_waitable' }));
    await draw();
    await waitFor(() => expect(mockEvents.venueWaitlist).toHaveBeenCalledWith(EVENT));
    expect(screen.queryByTestId('venue-waitlist-section')).toBeNull();
  });
});
