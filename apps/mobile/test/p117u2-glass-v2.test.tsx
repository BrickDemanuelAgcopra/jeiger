/**
 * TASK-117u2 · ADR-012: the glass is unmistakable, and every button is glass.
 *
 * The owner (2026-10-21): "I hardly see any difference between the before and
 * after the floating glass. I want to see the floating glass outline and also
 * in all the buttons of all pages." So the floating header draws the luminous
 * `glass-border` outline and (v3, TASK-117u3) the specular rim, lens and inner
 * light, the design system's
 * `Button` is glass, and the business page's hand-rolled solid action pills
 * are that `Button` now. Jest renders no blur; the device run shows it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react-native';
import { Button, ThemeProvider, makeTheme } from '@jeiger/ui-native';

import { ErrorState, Screen, ScreenHeader } from '@/components/Screen';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
}));

const hidden = { includeHiddenElements: true } as const;

/** Jest measures nothing: lay a glass material out by hand so its light layers draw. */
async function layOut(id: string): Promise<void> {
  await fireEvent(screen.getByTestId(`${id}-material`, hidden), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 56 } },
  });
}

function flat(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat)) as Record<string, unknown>;
  return style !== null && typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

describe('the floating header, v2', () => {
  for (const scheme of ['dark', 'light'] as const) {
    it(`draws the outline and the liquid-glass light under the ${scheme} theme`, async () => {
      const view = await render(
        <ThemeProvider initial={scheme}>
          <Screen testID="screen">
            <ScreenHeader title="Settings" />
          </Screen>
        </ThemeProvider>,
      );
      const theme = makeTheme(scheme);
      expect(screen.getByRole('header', { name: 'Settings' })).toBeTruthy();
      await layOut('screen-header');
      expect(screen.getByTestId('screen-header-rim', hidden)).toBeTruthy();
      expect(screen.getByTestId('screen-header-lens', hidden)).toBeTruthy();
      expect(screen.getByTestId('screen-header-inner', hidden)).toBeTruthy();
      expect(flat(screen.getByTestId('screen-header').props.style).borderRadius).toBe(
        theme.radius.glass,
      );
      const material = screen.getByTestId('screen-header-fill', hidden).parent;
      expect(flat(material?.props.style)).toMatchObject({
        borderColor: theme.glass.border,
        borderWidth: 1,
      });
      await view.unmount();
    });
  }
});

describe('buttons on a screen are glass', () => {
  it("draws the error state's retry as a glass button with its name and testID", async () => {
    const view = await render(
      <ThemeProvider initial="dark">
        <Screen testID="screen">
          <ErrorState message="Could not load." onRetry={() => undefined} />
        </Screen>
      </ThemeProvider>,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await layOut('retry');
    expect(screen.getByTestId('retry-rim', hidden)).toBeTruthy();
    await view.unmount();
  });

  it('stands a primary action on the ember plate', async () => {
    const view = await render(
      <ThemeProvider initial="light">
        <Screen testID="screen">
          <Button onPress={() => undefined} testID="go">
            Create an event
          </Button>
        </Screen>
      </ThemeProvider>,
    );
    const fill = screen.getByTestId('go-fill', hidden);
    expect(flat(fill.props.style).backgroundColor).toBe(makeTheme('light').glass.plates.brand);
    await view.unmount();
  });
});

describe('the business page actions', () => {
  const source = readFileSync(join(__dirname, '..', 'app', 'biz', '[slug]', 'index.tsx'), 'utf8');

  it('uses the design-system glass Button, not a hand-rolled solid pill', () => {
    const action = source.slice(source.indexOf('function Action('));
    expect(action).toContain('<Button');
    expect(action).toContain('variant="secondary"');
    expect(action).toContain('testID={testID}');
    expect(action).toContain('accessibilityLabel={label}');
    expect(source).not.toContain('<Pressable');
  });
});
