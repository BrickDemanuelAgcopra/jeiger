/**
 * `BiometricLock` — the lock the settings switch turns on is enforced
 * (TASK-109a2, MASVS-AUTH-2, `AUTH-4`).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AppState, Text, type AppStateStatus } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

import { BiometricLock, UNLOCK_REASON } from '@/components/BiometricLock';

const mockEnabled = jest.fn<Promise<boolean>, []>();
const mockAuthenticate = jest.fn<Promise<boolean>, [string]>();

jest.mock('@/lib/biometrics', () => ({
  isBiometricLockEnabled: () => mockEnabled(),
  authenticate: (reason: string) => mockAuthenticate(reason),
}));

/** A starting value for a resolver the test replaces. */
const ignore = (): void => undefined;

let appStateListener: ((state: AppStateStatus) => void) | undefined;

beforeEach(() => {
  mockEnabled.mockReset();
  mockAuthenticate.mockReset();
  appStateListener = undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function mount(): Promise<Awaited<ReturnType<typeof render>>> {
  return render(
    <ThemeProvider>
      <BiometricLock>
        <Text>Inbox</Text>
      </BiometricLock>
    </ThemeProvider>,
  );
}

describe('BiometricLock', () => {
  it('stays out of the way when the lock is off, and never prompts', async () => {
    mockEnabled.mockResolvedValue(false);
    const view = await mount();

    await waitFor(() => expect(screen.queryByTestId('biometric-lock')).toBeNull());
    expect(screen.getByText('Inbox')).toBeTruthy();
    expect(mockAuthenticate).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('covers the app on a cold start until the prompt passes', async () => {
    mockEnabled.mockResolvedValue(true);
    let pass: (value: boolean) => void = ignore;
    mockAuthenticate.mockReturnValue(new Promise((resolve) => (pass = resolve)));

    const view = await mount();
    await waitFor(() => expect(mockAuthenticate).toHaveBeenCalledWith(UNLOCK_REASON));
    expect(screen.getByTestId('biometric-lock')).toBeTruthy();

    pass(true);
    await waitFor(() => expect(screen.queryByTestId('biometric-lock')).toBeNull());
    await view.unmount();
  });

  it('keeps the cover after a failed prompt, with Unlock to try again', async () => {
    mockEnabled.mockResolvedValue(true);
    mockAuthenticate.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const view = await mount();
    await waitFor(() => expect(screen.getByTestId('biometric-unlock')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('biometric-unlock'));
    await waitFor(() => expect(screen.queryByTestId('biometric-lock')).toBeNull());
    expect(mockAuthenticate).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('covers again in the background and asks again on return', async () => {
    mockEnabled.mockResolvedValue(true);
    mockAuthenticate.mockResolvedValue(true);

    const view = await mount();
    await waitFor(() => expect(screen.queryByTestId('biometric-lock')).toBeNull());

    appStateListener?.('background');
    await waitFor(() => expect(screen.getByTestId('biometric-lock')).toBeTruthy());

    appStateListener?.('active');
    await waitFor(() => expect(screen.queryByTestId('biometric-lock')).toBeNull());
    expect(mockAuthenticate).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});

describe('the root layout', () => {
  it('puts every screen behind the lock (it was a switch nothing read)', () => {
    const layout = readFileSync(join(__dirname, '..', 'app', '_layout.tsx'), 'utf8');
    const open = layout.indexOf('<BiometricLock>');
    const close = layout.indexOf('</BiometricLock>');
    const stack = layout.indexOf('<Stack');
    expect(open).toBeGreaterThan(-1);
    expect(stack).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(stack);
  });
});
