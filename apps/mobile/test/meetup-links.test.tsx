/**
 * TASK-174 on the phone (`EVT-13`, `NOT-3`; PRD §12 q1282):
 *
 * - the share QR panel draws the event's **public** link as a QR, shares that
 *   link, and opens the web's PNG and SVG in the browser;
 * - a Meetup invitation link that Android hands the app goes straight back
 *   to the browser, unchanged, and the screen gives way to the event; a
 *   token of the wrong shape is not passed on;
 * - `/events/:id/rsvp` is a link the deep-link parser accepts, and an
 *   `/events/:id` link still opens the event.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Share } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';

const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...a: unknown[]) => mockBrowser(...a),
}));

const mockReplace = jest.fn();
let mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  router: { replace: (...a: unknown[]) => mockReplace(...a), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { EventShareQrPanel, eventShareUrl } from '@/components/events/EventShareQrPanel';
import { pathFromDeepLink } from '@/lib/deep-links';
import { siteBaseUrl } from '@/lib/env';
import MeetupInvitationLinkScreen from '../app/events/[eventId]/rsvp';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const TOKEN = 'A'.repeat(21) + '_-' + 'b'.repeat(20);

beforeEach(() => {
  mockBrowser.mockReset().mockResolvedValue({ type: 'dismiss' });
  mockReplace.mockReset();
  mockParams = {};
});

describe('the share QR panel', () => {
  it('draws the public link, shares it, and opens the PNG and SVG in the browser', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    const view = await render(
      <ThemeProvider>
        <EventShareQrPanel eventId={EVENT} />
      </ThemeProvider>,
    );
    expect(screen.getByLabelText('QR code of this event’s link')).toBeTruthy();
    const url = `${siteBaseUrl()}/events/${EVENT}`;
    expect(eventShareUrl(EVENT)).toBe(url);
    await act(async () => {
      fireEvent.press(screen.getByTestId('event-share-link'));
    });
    expect(share).toHaveBeenCalledWith({ message: url, url });
    await act(async () => {
      fireEvent.press(screen.getByTestId('event-share-qr-png'));
      fireEvent.press(screen.getByTestId('event-share-qr-svg'));
    });
    expect(mockBrowser.mock.calls.map(([target]) => target)).toEqual([
      `${siteBaseUrl()}/api/events/${EVENT}/qr.png`,
      `${siteBaseUrl()}/api/events/${EVENT}/qr.svg`,
    ]);
    await view.unmount();
    share.mockRestore();
  });
});

describe('an invitation link on Android', () => {
  it('goes back to the browser unchanged, then shows the event', async () => {
    mockParams = { eventId: EVENT, t: TOKEN };
    const view = await render(
      <ThemeProvider>
        <MeetupInvitationLinkScreen />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(mockBrowser).toHaveBeenCalledWith(`${siteBaseUrl()}/events/${EVENT}/rsvp?t=${TOKEN}`);
    expect(mockReplace).toHaveBeenCalledWith(`/events/${EVENT}`);
    await view.unmount();
  });

  it('passes on no token of the wrong shape, and leaves an id that is not one', async () => {
    mockParams = { eventId: EVENT, t: '<script>' };
    let view = await render(
      <ThemeProvider>
        <MeetupInvitationLinkScreen />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(mockBrowser).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith(`/events/${EVENT}`);
    await view.unmount();

    mockReplace.mockReset();
    mockParams = { eventId: 'nope', t: TOKEN };
    view = await render(
      <ThemeProvider>
        <MeetupInvitationLinkScreen />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(mockBrowser).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/');
    await view.unmount();
  });

  it('is a link the app accepts, as is the event itself', () => {
    expect(pathFromDeepLink(`${siteBaseUrl()}/events/${EVENT}/rsvp?t=${TOKEN}`)).toBe(
      `/events/${EVENT}/rsvp?t=${TOKEN}`,
    );
    expect(pathFromDeepLink(`${siteBaseUrl()}/events/${EVENT}`)).toBe(`/events/${EVENT}`);
  });
});
