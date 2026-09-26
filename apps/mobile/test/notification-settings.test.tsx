/**
 * The phone's notification settings word marketing as the consent it is
 * (P90e · TASK-090e; PRD §12 q742), with `@/lib/api/social` mocked at the module
 * the screen imports.
 *
 * - The marketing family draws one consent switch and no SMS switch.
 * - The six other families draw no "offers" switch, because their
 *   `marketingOptIn` decides nothing — and a channel write sends the stored
 *   value back unchanged rather than resetting it.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  NOTIFICATION_CATEGORIES,
  isOptInCategory,
  notificationFamilyChannels,
  type NotificationPreference,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const mockSocial = {
  notificationPreferences: jest.fn(),
  setNotificationPreference: jest.fn(),
};
jest.mock('@/lib/api/social', () => ({
  notificationPreferences: (...a: unknown[]) => mockSocial.notificationPreferences(...a),
  setNotificationPreference: (...a: unknown[]) => mockSocial.setNotificationPreference(...a),
}));
// `Screen` reads the insets; there is no provider in a test, and zero is the honest answer.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import NotificationSettingsScreen from '../app/settings/notifications';

/** Stored consent `true` on the non-marketing families, so a reset would show. */
const PREFERENCES: readonly NotificationPreference[] = NOTIFICATION_CATEGORIES.map((category) => ({
  category,
  email: true,
  sms: true,
  push: true,
  inbox: true,
  marketingOptIn: category !== 'marketing',
}));

async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <NotificationSettingsScreen />
    </ThemeProvider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId('preference-grid')).toBeTruthy();
  });
}

beforeEach(() => {
  mockSocial.notificationPreferences.mockReset().mockResolvedValue(PREFERENCES);
  mockSocial.setNotificationPreference.mockReset().mockResolvedValue(PREFERENCES);
});

describe('the marketing family', () => {
  it('is one consent switch, off as stored, with no SMS under it', async () => {
    await draw();
    expect(screen.getByTestId('pref-marketing-consent')).toBeTruthy();
    expect(screen.getByText('Send me news and offers from JEIGER')).toBeTruthy();
    expect(screen.queryByTestId('pref-marketing-sms')).toBeNull();
  });

  it('turning it on writes the consent and nothing else', async () => {
    await draw();
    await fireEvent(screen.getByTestId('pref-marketing-consent'), 'onChange', true);
    await waitFor(() => {
      expect(mockSocial.setNotificationPreference).toHaveBeenCalledWith({
        category: 'marketing',
        email: true,
        sms: true,
        push: true,
        inbox: true,
        marketingOptIn: true,
      });
    });
  });
});

describe.each(NOTIFICATION_CATEGORIES.filter((category) => !isOptInCategory(category)))(
  '%s',
  (category) => {
    it('draws no consent switch, and exactly its catalogued channels', async () => {
      await draw();
      expect(screen.queryByTestId(`pref-${category}-consent`)).toBeNull();
      expect(screen.queryByTestId(`pref-${category}-marketing`)).toBeNull();
      for (const channel of ['email', 'sms', 'push', 'inbox'] as const) {
        const drawn = screen.queryByTestId(`pref-${category}-${channel}`) !== null;
        expect([channel, drawn]).toEqual([
          channel,
          notificationFamilyChannels(category).includes(channel),
        ]);
      }
    });
  },
);

it('a channel write keeps the stored consent of a family that does not read it', async () => {
  await draw();
  await fireEvent(screen.getByTestId('pref-events-email'), 'onChange', false);
  await waitFor(() => {
    expect(mockSocial.setNotificationPreference).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'events', email: false, marketingOptIn: true }),
    );
  });
});
