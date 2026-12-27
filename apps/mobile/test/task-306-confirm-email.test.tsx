/**
 * TASK-306 · typing the emailed code on the phone: the last digit sends it, a
 * right one goes to the profile, a wrong one says so and empties the box, and
 * an address already confirmed elsewhere is not asked for.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

const mockIdentity = {
  emailVerification: jest.fn(),
  confirmEmail: jest.fn(),
  resendEmailCode: jest.fn(),
};
jest.mock('@/lib/api/identity', () => ({
  emailVerification: (...a: unknown[]) => mockIdentity.emailVerification(...a),
  confirmEmail: (...a: unknown[]) => mockIdentity.confirmEmail(...a),
  resendEmailCode: (...a: unknown[]) => mockIdentity.resendEmailCode(...a),
}));
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a), back: jest.fn() },
  usePathname: () => '/settings/email',
  useLocalSearchParams: () => ({ first: '1' }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import ConfirmEmailScreen from '../app/settings/email';

const STATUS = {
  email: 'ana@example.com',
  verified: false,
  codeLength: 6,
  resendCooldownSeconds: 60,
};
const open = async (status: Record<string, unknown> = STATUS): Promise<void> => {
  mockIdentity.emailVerification.mockResolvedValue(status);
  await render(
    <ThemeProvider>
      <ConfirmEmailScreen />
    </ThemeProvider>,
  );
};

beforeEach(() => jest.clearAllMocks());

it('sends itself on the last digit and goes to the profile', async () => {
  mockIdentity.confirmEmail.mockResolvedValue({ ...STATUS, verified: true });
  await open();
  const box = await screen.findByTestId('confirm-email-code');
  await fireEvent.changeText(box, '12345');
  expect(mockIdentity.confirmEmail).not.toHaveBeenCalled();
  await fireEvent.changeText(box, '123 456');
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(tabs)/profile'));
  expect(mockIdentity.confirmEmail).toHaveBeenCalledTimes(1);
  expect(mockIdentity.confirmEmail).toHaveBeenCalledWith('123456');
});

it('keeps somebody with a wrong code here, with an empty box', async () => {
  mockIdentity.confirmEmail.mockRejectedValue(new Error('no'));
  await open();
  await fireEvent.changeText(await screen.findByTestId('confirm-email-code'), '000000');
  expect(await screen.findByText(/Something went wrong/u)).toBeTruthy();
  expect(screen.getByTestId('confirm-email-code').props['value']).toBe('');
  expect(mockReplace).not.toHaveBeenCalled();
});

it('asks for nothing once the address is confirmed', async () => {
  await open({ ...STATUS, verified: true });
  expect(await screen.findByText('Your email is confirmed.')).toBeTruthy();
  expect(screen.queryByTestId('confirm-email-code')).toBeNull();
  await fireEvent.press(screen.getByTestId('confirm-email-later'));
  expect(mockReplace).toHaveBeenCalledWith('/(tabs)');
});
