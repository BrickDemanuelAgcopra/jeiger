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
import { render, screen } from '@testing-library/react-native';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { ThemeProvider, makeTheme } from '@jeiger/ui-native';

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

  it('floats the bar on a glass background and keeps every tab testID', () => {
    expect(source).toContain("position: 'absolute'");
    // The navigator pins `start: 0, end: 0`, which outranks `left`/`right` (seen on the device).
    expect(source).toContain('start: bar.side');
    expect(source).toContain('end: bar.side');
    expect(source).toContain('tabBarBackground: TabBarGlass');
    expect(source).toContain('floatingTabBar(theme, insets.bottom)');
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
