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
      // The brand-toned glass plate and outline follow `brand` (TASK-117u4).
      const followers = new Set(['brand', 'brandForeground', 'glassBrand', 'glassBrandBorder']);
      for (const [key, value] of Object.entries(base.colors)) {
        if (followers.has(key)) continue;
        expect([key, painted.colors[key as keyof typeof painted.colors]]).toEqual([key, value]);
      }
      expect(painted.name).toBe(name);
      expect(painted.type).toBe(base.type);
      expect(painted.shadows).toBe(base.shadows);
    });
  }

  for (const name of THEMES) {
    it(`the glass brand plate, outline, rim, inner light and drop follow \`brand\` (${name})`, () => {
      // TASK-117u4, the web storefront's rule: the plate and its outline are
      // the brand's own colour (`jeigerTokens.brandPlates`), and the rim,
      // inner light and drop take it at the core's alphas
      // (`jeigerTokens.brandToned`) — or a brand's primary button shows ember.
      const base = makeTheme(name);
      const painted = brandTheme(base, { brand: '#0b6e4f' });
      expect(painted.colors.glassBrand).toBe('#0B6E4F');
      expect(painted.colors.glassBrandBorder).toBe('#0B6E4F');
      expect(painted.glass.plates.brand).toBe('#0B6E4F');
      expect(painted.glass.plates.brandBorder).toBe('#0B6E4F');
      expect(painted.glass.plates.brandPressed).toBe('#0B6E4F');

      const ember = new Set(
        Object.entries(jeigerTokens.palette)
          .filter(([step]) => step.startsWith('ember-'))
          .map(([, value]) => oklchToHex(value)),
      );
      // Every ember stop becomes the brand at the same opacity; the bone light stays.
      const rim = painted.glass.rims.brand.stops;
      base.glass.rims.brand.stops.forEach((stop, index) => {
        expect(rim[index]).toEqual({
          ...stop,
          color: ember.has(stop.color) ? '#0B6E4F' : stop.color,
        });
      });
      expect(rim.some((stop) => stop.color === '#0B6E4F')).toBe(true);
      expect(rim.some((stop) => stop.color !== '#0B6E4F')).toBe(true);
      base.glass.inner.brand.forEach((layer, index) => {
        expect(painted.glass.inner.brand[index]).toEqual({ ...layer, color: '#0B6E4F' });
      });
      expect(painted.glass.lift.brand).toEqual({
        ...base.glass.lift.brand,
        shadowColor: '#0B6E4F',
      });

      // The other tones are not the brand's.
      for (const tone of ['neutral', 'uv', 'danger'] as const) {
        expect(painted.glass.rims[tone]).toEqual(base.glass.rims[tone]);
        expect(painted.glass.inner[tone]).toEqual(base.glass.inner[tone]);
        expect(painted.glass.lift[tone]).toEqual(base.glass.lift[tone]);
      }
      // UV keeps the core's plate alpha, not the brand plate's.
      expect(painted.glass.plates.uv).toBe(base.glass.plates.uv);
      expect(painted.glass.plates.uvBorder).toBe(base.glass.plates.uvBorder);
      expect(painted.glass.plates.danger).toBe(base.glass.plates.danger);
    });
  }

  it("the outline takes the brand's hover colour first, and a named plate wins", () => {
    const base = makeTheme('dark');
    const hovered = brandTheme(base, { brand: '#0b6e4f', 'brand-hover': '#123456' });
    expect(hovered.glass.plates.brand).toBe('#0B6E4F');
    expect(hovered.glass.plates.brandBorder).toBe('#123456');
    const named = brandTheme(base, { brand: '#0b6e4f', 'glass-brand': '#abcdef' });
    expect(named.glass.plates.brand).toBe('#ABCDEF');
  });

  it('a brand that sets neither `brand` nor an ember step keeps the core glass exactly', () => {
    for (const name of THEMES) {
      const base = makeTheme(name);
      expect(brandTheme(base, { 'brand-foreground': '#FFFFFF' }).glass).toEqual(base.glass);
    }
  });

  it('an ember step moves the tones drawn in that step; the plates are the brand colour only', () => {
    // Dark: the rim's glint is ember-300; the plate and outline are literal
    // theme values, as `--jg-glass-brand*` are on the web.
    const base = makeTheme('dark');
    const painted = brandTheme(base, { 'ember-300': '#123456' });
    expect(painted.glass.plates.brand).toBe(base.glass.plates.brand);
    expect(painted.glass.plates.brandBorder).toBe(base.glass.plates.brandBorder);
    expect(painted.glass.rims.brand.stops.at(-1)?.color).toBe('#123456');
  });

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
