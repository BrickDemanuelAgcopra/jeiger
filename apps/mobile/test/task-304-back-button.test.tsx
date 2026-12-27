/** TASK-304 · every pushed screen has a way back, and a tab has none. */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { ThemeProvider } from '@jeiger/ui-native';

const mockRouter = { canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  router: {
    canGoBack: () => mockRouter.canGoBack(),
    back: () => mockRouter.back(),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
  },
}));
const mockSession = { status: 'signed-in' };
jest.mock('@/lib/session/use-session', () => ({ useSession: () => mockSession }));

const { BackButton } =
  jest.requireActual<typeof import('@/components/BackButton')>('@/components/BackButton');

const draw = (inTabs = false) =>
  render(
    <ThemeProvider>
      <BottomTabBarHeightContext.Provider value={inTabs ? 64 : undefined}>
        <BackButton />
      </BottomTabBarHeightContext.Provider>
    </ThemeProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.status = 'signed-in';
  mockRouter.canGoBack.mockReturnValue(true);
});

describe('BackButton', () => {
  it('goes back one screen', async () => {
    await draw();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('goes Home from a screen a link opened, where there is no history', async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await draw();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });

  it('is not drawn on a tab', async () => {
    await draw(true);
    expect(screen.queryByTestId('screen-back')).toBeNull();
  });

  it('is not drawn on the first sign-in screen, which has nowhere to go back to', async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    mockSession.status = 'signed-out';
    await draw();
    expect(screen.queryByTestId('screen-back')).toBeNull();
  });

  it('is always drawn over a public page’s photograph, even on a link, signed out', async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    mockSession.status = 'signed-out';
    await render(
      <ThemeProvider>
        <BackButton floating />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('screen-back')).toBeOnTheScreen();
  });
});
