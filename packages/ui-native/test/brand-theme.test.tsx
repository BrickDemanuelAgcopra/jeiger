import { jeigerTokens, oklchToHex } from '@jeiger/config';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ThemeProvider, useTheme } from '../src/ThemeProvider';
import { brandTheme, makeTheme } from '../src/theme';
import { THEMES } from './helpers';

/**
 * A white-label brand's colours on the phone (TASK-107h): the web's
 * `--jeiger-*` cascade, restated — a palette step moves every semantic colour
 * that references it, a semantic name moves only itself, and anything that is
 * not a token and a `#rrggbb` is ignored.
 */

/** The semantic tokens whose dark value is exactly `var(--color-<step>)`. */
function referencing(step: string): string[] {
  return Object.entries(jeigerTokens.semantic.dark)
    .filter(([, value]) => value.trim() === `var(--color-${step})`)
    .map(([token]) => token.replaceAll(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()));
}

describe('brandTheme', () => {
  for (const name of THEMES) {
    it(`a semantic name replaces that colour alone (${name})`, () => {
      const base = makeTheme(name);
      const painted = brandTheme(base, { brand: '#0b6e4f', 'brand-foreground': '#FFFFFF' });
      expect(painted.colors.brand).toBe('#0B6E4F');
      expect(painted.colors.brandForeground).toBe('#FFFFFF');
      for (const [key, value] of Object.entries(base.colors)) {
        if (key === 'brand' || key === 'brandForeground') continue;
        expect([key, painted.colors[key as keyof typeof painted.colors]]).toEqual([key, value]);
      }
      expect(painted.name).toBe(name);
      expect(painted.type).toBe(base.type);
      expect(painted.shadows).toBe(base.shadows);
    });
  }

  it('a palette step moves the ramp entry and every colour that references it', () => {
    const base = makeTheme('dark');
    const followers = referencing('ember-500');
    expect(followers.length).toBeGreaterThan(0);
    const painted = brandTheme(base, { 'ember-500': '#123456' });
    expect(painted.palette.ember500).toBe('#123456');
    for (const token of followers) {
      expect([token, painted.colors[token as keyof typeof painted.colors]]).toEqual([
        token,
        '#123456',
      ]);
    }
    // Something that does not reference it stays.
    expect(painted.colors.canvas).toBe(base.colors.canvas);
    expect(base.palette.ember500).toBe(oklchToHex(jeigerTokens.palette['ember-500']));
  });

  it('a semantic name wins over the palette step it would follow', () => {
    const painted = brandTheme(makeTheme('dark'), { 'ember-500': '#123456', brand: '#abcdef' });
    expect(painted.colors.brand).toBe('#ABCDEF');
  });

  it.each([
    [{}],
    [{ unknown: '#123456' }],
    [{ brand: 'red' }],
    [{ brand: '#fff' }],
    [{ brand: '#123456; x' }],
    [{ brand: 7 as unknown as string }],
  ])('returns the core theme itself for %j', (colors) => {
    const base = makeTheme('light');
    expect(brandTheme(base, colors)).toBe(base);
  });

  it('never changes the shared core themes', () => {
    const before = { ...makeTheme('dark').colors };
    brandTheme(makeTheme('dark'), { brand: '#000000', 'ember-500': '#000000' });
    expect(makeTheme('dark').colors).toEqual(before);
  });
});

function Probe() {
  const theme = useTheme();
  return <Text testID="probe">{theme.colors.brand}</Text>;
}

describe('ThemeProvider brandColors', () => {
  it('paints the brand over the resolved scheme', async () => {
    await render(
      <ThemeProvider initial="light" brandColors={{ brand: '#0b6e4f' }}>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent('#0B6E4F');
  });

  it('is the core look without one', async () => {
    await render(
      <ThemeProvider initial="light">
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent(makeTheme('light').colors.brand);
  });
});
