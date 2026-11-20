/**
 * TASK-117u · ADR-012: the app's chrome floats as glass.
 *
 * Jest renders no layout and no blur, so this holds the **bargain** between
 * the floating tab bar and the screens under it — the bar's footprint and the
 * room a tab screen leaves for it come from one helper — plus the header's
 * accessible name, and the wiring a device run then shows.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { ThemeProvider, makeTheme } from '@jeiger/ui-native';

import { FloatingTabBar, type FloatingTabBarProps } from '@/components/FloatingTabBar';
import { Screen, ScreenHeader } from '@/components/Screen';
import { floatingTabBar } from '@/lib/chrome';

const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
}));

function flat(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat)) as Record<string, unknown>;
  return style !== null && typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

describe('floatingTabBar', () => {
  it('lifts the bar off the home indicator and clears it with one gap to spare', () => {
    const theme = makeTheme('dark');
    const bar = floatingTabBar(theme, INSETS.bottom);
    expect(bar.bottom).toBe(INSETS.bottom + theme.space[2]);
    expect(bar.clearance).toBe(bar.height + bar.bottom + theme.space[2]);
    // A row of 44pt targets fits inside it.
    expect(bar.height).toBeGreaterThanOrEqual(theme.control.hitTarget);
  });
});

describe('Screen', () => {
  it('leaves the floating bar its clearance inside a tab scene', async () => {
    const view = await render(
      <ThemeProvider initial="dark">
        <BottomTabBarHeightContext.Provider value={64}>
          <Screen testID="tab-screen">
            <Text>Feed</Text>
          </Screen>
        </BottomTabBarHeightContext.Provider>
      </ThemeProvider>,
    );
    const style = flat(screen.getByTestId('tab-screen').props.style);
    expect(style.paddingBottom).toBe(floatingTabBar(makeTheme('dark'), INSETS.bottom).clearance);
    expect(style.paddingTop).toBe(INSETS.top);
    await view.unmount();
  });

  it('puts the clearance inside the scrolling content, so the list passes under the glass', async () => {
    const view = await render(
      <ThemeProvider initial="light">
        <BottomTabBarHeightContext.Provider value={64}>
          <Screen scroll testID="tab-scroll">
            <Text>Feed</Text>
          </Screen>
        </BottomTabBarHeightContext.Provider>
      </ThemeProvider>,
    );
    const content = flat(screen.getByTestId('tab-scroll').props.contentContainerStyle);
    expect(content.paddingBottom).toBe(floatingTabBar(makeTheme('light'), INSETS.bottom).clearance);
    await view.unmount();
  });

  it('keeps its old insets outside the tabs', async () => {
    const view = await render(
      <ThemeProvider initial="dark">
        <Screen insetBottom testID="stack-screen">
          <Text>Event</Text>
        </Screen>
      </ThemeProvider>,
    );
    expect(flat(screen.getByTestId('stack-screen').props.style).paddingBottom).toBe(INSETS.bottom);
    await view.unmount();
  });
});

describe('ScreenHeader', () => {
  for (const scheme of ['dark', 'light'] as const) {
    it(`is a named header on floating glass under the ${scheme} theme`, async () => {
      const view = await render(
        <ThemeProvider initial={scheme}>
          <Screen testID="screen">
            <ScreenHeader title="Settings" subtitle="Your account" />
          </Screen>
        </ThemeProvider>,
      );
      expect(screen.getByRole('header', { name: 'Settings' })).toBeTruthy();
      expect(screen.getByText('Your account')).toBeTruthy();
      await view.unmount();
    });
  }
});

describe('the tab layout', () => {
  const source = readFileSync(join(__dirname, '..', 'app', '(tabs)', '_layout.tsx'), 'utf8');

  it('draws JEIGER’s floating bar and keeps every tab testID (TASK-231)', () => {
    expect(source).toContain('tabBar={renderTabBar}');
    expect(source).toContain('<FloatingTabBar {...props} />');
    for (const id of [
      'tab-home',
      'tab-search',
      'tab-notifications',
      'tab-messages',
      'tab-profile',
    ]) {
      expect(source).toContain(`tabBarButtonTestID: '${id}'`);
    }
  });
});

describe('FloatingTabBar (TASK-231)', () => {
  const routes = [
    { key: 'home-1', name: 'index', title: 'Home', id: 'tab-home' },
    { key: 'msg-1', name: 'messages', title: 'Messages', id: 'tab-messages', badge: 3 },
    { key: 'you-1', name: 'profile', title: 'You', id: 'tab-profile' },
  ];

  function props(index: number) {
    const navigate = jest.fn();
    const emit = jest.fn(() => ({ defaultPrevented: false }));
    const descriptors = Object.fromEntries(
      routes.map((route) => [
        route.key,
        {
          options: {
            title: route.title,
            tabBarButtonTestID: route.id,
            ...(route.badge === undefined ? {} : { tabBarBadge: route.badge }),
            tabBarIcon: () => <Text>icon</Text>,
          },
        },
      ]),
    );
    return {
      navigate,
      emit,
      value: {
        state: {
          index,
          routes: routes.map(({ key, name }) => ({ key, name, params: undefined })),
        },
        descriptors,
        navigation: { navigate, emit },
        insets: INSETS,
      } as unknown as FloatingTabBarProps,
    };
  }

  it('names the current tab on its pill, the others by label only, and floats above the inset', async () => {
    const { value } = props(0);
    const view = await render(
      <ThemeProvider initial="dark">
        <FloatingTabBar {...value} />
      </ThemeProvider>,
    );
    const home = screen.getByTestId('tab-home');
    expect(home.props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByText('Home')).toBeTruthy();
    // Not current: drawn as an icon, still named for a screen reader.
    expect(screen.queryByText('You')).toBeNull();
    expect(screen.getByTestId('tab-profile').props.accessibilityLabel).toBe('You');
    // The badge is drawn and said.
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByTestId('tab-messages').props.accessibilityLabel).toBe('Messages, 3 unread');
    // getByRole skips a container View that is not itself `accessible`.
    const tabBar = screen.getByTestId('floating-tab-bar');
    expect(tabBar.props.accessibilityRole).toBe('tablist');
    const bar = flat(tabBar.props.style);
    const geometry = floatingTabBar(makeTheme('dark'), INSETS.bottom);
    expect(bar.position).toBe('absolute');
    expect(bar.bottom).toBe(geometry.bottom);
    expect(bar.left).toBe(geometry.side);
    await view.unmount();
  });

  it('navigates on a press of another tab, and not on the current one', async () => {
    const { value, navigate, emit } = props(0);
    const view = await render(
      <ThemeProvider initial="dark">
        <FloatingTabBar {...value} />
      </ThemeProvider>,
    );
    await fireEvent.press(screen.getByTestId('tab-profile'));
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tabPress', target: 'you-1' }),
    );
    expect(navigate).toHaveBeenCalledWith('profile', undefined);
    navigate.mockClear();
    await fireEvent.press(screen.getByTestId('tab-home'));
    expect(navigate).not.toHaveBeenCalled();
    await view.unmount();
  });
});
