import { jeigerTokens, oklchToCss, oklchToHex } from '@jeiger/config';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Text } from 'react-native';

import { Badge } from '../src/core/Badge';
import { Button, type ButtonVariant } from '../src/core/Button';
import { Icon } from '../src/core/Icon';
import { IconButton } from '../src/core/IconButton';
import { Tag } from '../src/core/Tag';
import { glassChipRecipe, glassFill, glassRecipe, type GlassAccent } from '../src/core/glassRecipe';
import { Tabs } from '../src/forms/Tabs';
import { usePressScale } from '../src/surface/GlassMaterial';
import { GlassSurface } from '../src/surface/GlassSurface';
import { GlassScene } from '../src/surface/ScreenBackdrop';
import { colors, glass, innerLight, makeTheme, type ThemeName } from '../src/theme';
import { MIN_TARGET, THEMES, effectiveTarget, flattenStyle, renderThemed } from './helpers';

/**
 * TASK-117u2: every button is glass, and the glass is unmistakable — a
 * luminous outline, a blur where the platform draws one; v3 (TASK-117u3) adds
 * the specular rim, the lens and the inner light.
 *
 * Jest renders no blur (`jest-expo` stands `ExpoBlurView` in with a view), so
 * these assert which layers a control chooses; the device run shows them.
 */

const hidden = { includeHiddenElements: true } as const;

function onPlatform(os: 'ios' | 'android'): void {
  jest.replaceProperty(Platform, 'OS', os);
}

/**
 * The light layers are sized from the material's own layout, which Jest never
 * measures — so a test lays the material out by hand before asking for them.
 */
async function layOut(id: string, width = 120, height = 40): Promise<void> {
  await fireEvent(screen.getByTestId(`${id}-material`, hidden), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width, height } },
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

/* ---------------------------------------------------------------- contrast */

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parse(color: string): Rgba {
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color);
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: Number(rgb[4] ?? 1) };
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (!hex) throw new Error(`unreadable colour ${color}`);
  const n = Number.parseInt(hex[1] as string, 16);
  // eslint-disable-next-line no-bitwise -- splitting a packed hex triplet.
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
}

/** `top` painted over an opaque `bottom`, in 8-bit sRGB as a compositor does. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, b: number) => Math.round(t * top.a + b * (1 - top.a));
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

function linear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance({ r, g, b }: Rgba): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The label's contrast on its plate, composited bottom up over each ground a
 * button can stand on: the bare canvas, and the canvas under each glow at its
 * strongest stop. The blur averages a smooth glow into itself, so it does not
 * change the figure; the lens and inner light are left out here because they are gone by mid-height,
 * where the label sits — `test/glass-contrast.test.ts` (`@jeiger/config/glass-contrast`) composites them.
 */
function worstContrast(theme: ThemeName, accent: GlassAccent): number {
  const t = makeTheme(theme);
  const recipe = glassRecipe(t, accent);
  const canvas = parse(t.colors.canvas);
  const grounds = [canvas];
  for (const glow of Object.values(t.glows)) {
    const peak = glow.stops[0];
    if (peak) grounds.push(over({ ...parse(peak.color), a: peak.opacity }, canvas));
  }
  const label = parse(recipe.foreground);
  return Math.min(
    ...[recipe.fill, recipe.unblurredFill, recipe.pressedFill].flatMap((fill) =>
      grounds.map((ground) => ratio(label, over(parse(fill), ground))),
    ),
  );
}

describe('glass tokens on the phone', () => {
  for (const theme of THEMES) {
    it(`uses the web's ${theme} glass alpha wherever the blur is drawn`, () => {
      const token = { ...jeigerTokens.semantic.dark, ...jeigerTokens.semantic[theme] };
      expect(glass[theme].fill).toBe(oklchToCss(token.glass));
      // …and keeps the declared denser fill where nothing blurs.
      expect(glass[theme].unblurredFill).toBe(colors[theme].glass);
      expect(glass[theme].border).toBe(oklchToCss(token['glass-border']));
    });

    it(`reads the ${theme} specular rims from --gradient-glass-rim*, stop for stop`, () => {
      const g = jeigerTokens.gradient[theme];
      const rims = glass[theme].rims;
      for (const [tone, key] of [
        ['neutral', 'glass-rim'],
        ['brand', 'glass-rim-brand'],
        ['uv', 'glass-rim-uv'],
        ['danger', 'glass-rim-danger'],
      ] as const) {
        const css = g[key];
        expect(css).toContain(`${rims[tone].angle}deg`);
        expect(rims[tone].stops).toHaveLength(css.split('oklch(').length - 1);
        expect(rims[tone].stops[0]?.offset).toBe(0);
        expect(rims[tone].stops.at(-1)?.offset).toBe(1);
      }
      // Warm light at the top-left, brighter than anywhere along the sides.
      const neutral = rims.neutral.stops;
      expect(neutral[0]?.opacity).toBeGreaterThan(neutral[2]?.opacity ?? 1);
      expect(glass[theme].rimWidth).toBeGreaterThanOrEqual(1);
      expect(glass[theme].rimWidth).toBeLessThanOrEqual(1.5);
    });

    it(`reads the ${theme} lens from --gradient-glass-lens, gone by half its box`, () => {
      for (const lens of [glass[theme].lens, glass[theme].lensPress]) {
        expect(lens).toMatchObject({ cx: 0.5, cy: 0, rx: 0.72, ry: 1 });
        expect(lens.stops.at(-1)).toMatchObject({ offset: 0.5, opacity: 0 });
      }
      // Pressed, the lens dims.
      expect(glass[theme].lensPress.stops[0]?.opacity).toBeLessThan(
        glass[theme].lens.stops[0]?.opacity ?? 0,
      );
    });

    it(`leaves the middle of a ${theme} control clear of inner light, where the label sits`, () => {
      for (const tone of ['neutral', 'brand', 'uv', 'danger'] as const) {
        const light = innerLight(glass[theme].inner[tone], 40, 'vertical');
        const middle = light.colors[light.locations.indexOf(0.5)] ?? '';
        expect(parse(middle).a).toBeLessThan(0.01);
        // …and lit at the top edge, just under the rim.
        expect(parse(light.colors[0]).a).toBeGreaterThan(0.05);
        const rising = light.locations.every(
          (at, index) => index === 0 || at > (light.locations[index - 1] ?? 1),
        );
        expect(rising).toBe(true);
      }
    });

    it(`casts a warm ${theme} drop under the accent plates only`, () => {
      const lift = glass[theme].lift;
      expect(lift.brand.shadowColor).toBe(oklchToHex('oklch(0.70 0.19 42)'));
      expect(lift.uv.shadowColor).toBe(oklchToHex('oklch(0.70 0.19 290)'));
      expect(lift.brand.shadowOffset.height).toBe(10);
      expect(lift.neutral).toBe(makeTheme(theme).shadows.sm);
    });

    it(`draws a ${theme} control on glass-control, a touch lighter than a panel`, () => {
      const token = { ...jeigerTokens.semantic.dark, ...jeigerTokens.semantic[theme] };
      expect(glassRecipe(makeTheme(theme), 'neutral').fill).toBe(
        oklchToCss(token['glass-control']),
      );
    });

    it(`derives the ${theme} accent plates from the glass-brand pair, not new numbers`, () => {
      const plates = glass[theme].plates;
      const alpha = (c: string) => parse(c).a;
      expect(plates.brand).toBe(colors[theme].glassBrand);
      expect(plates.brandBorder).toBe(colors[theme].glassBrandBorder);
      expect(alpha(plates.uv)).toBe(alpha(plates.brand));
      expect(plates.danger).toBe(colors[theme].glassDanger);
      expect(alpha(plates.uvBorder)).toBe(alpha(plates.brandBorder));
      expect(alpha(plates.dangerBorder)).toBe(alpha(plates.brandBorder));
    });
  }
});

/**
 * Pairs below 4.5:1, each with its reason; this list may only shrink, and an
 * entry may not get worse than its floor. It is empty since the owner's darker
 * orange (2026-10-21, ADR-012 §6, PRD §12 q1234): the light `brand` and `uv`
 * are ember-700 and uv-700, whose bone labels pass on the glass plates
 * (`docs/evidence/task-117u-glass-final/contrast.mjs`).
 */
const KNOWN_GAPS: Readonly<Record<string, number>> = {};

describe('button labels on their glass plates (WCAG 1.4.3)', () => {
  for (const theme of THEMES) {
    for (const accent of ['neutral', 'brand', 'uv', 'danger'] as const) {
      const gap = KNOWN_GAPS[`${theme}/${accent}`];
      it(`keeps the ${accent} label at ${gap ?? 4.5}:1 or more on the ${theme} plate`, () => {
        const worst = worstContrast(theme, accent);
        expect(worst).toBeGreaterThanOrEqual(gap ?? 4.5);
        // A gap that closes must leave the list.
        if (gap !== undefined) expect(worst).toBeLessThan(4.5);
      });
    }
  }
});

describe('glassFill', () => {
  const t = makeTheme('dark');
  const recipe = glassRecipe(t, 'brand');

  it('draws the plate over a blur, the unblurred plate without one, and the pressed shade', () => {
    expect(glassFill(recipe, { reduced: false, blurred: true }, false)).toBe(recipe.fill);
    expect(glassFill(recipe, { reduced: false, blurred: false }, false)).toBe(recipe.unblurredFill);
    expect(glassFill(recipe, { reduced: false, blurred: true }, true)).toBe(recipe.pressedFill);
    expect(recipe.pressedFill).not.toBe(recipe.fill);
  });

  it('falls back to the opaque pre-glass colours when transparency is reduced', () => {
    expect(glassFill(recipe, { reduced: true, blurred: false }, false)).toBe(t.colors.brand);
    expect(glassFill(recipe, { reduced: true, blurred: false }, true)).toBe(t.colors.brandPress);
  });
});

const VARIANTS: readonly ButtonVariant[] = [
  'primary',
  'uv',
  'secondary',
  'ghost',
  'outline',
  'danger',
  'glass',
];

describe('Button is glass', () => {
  for (const theme of THEMES) {
    for (const variant of VARIANTS) {
      it(`draws the ${variant} pill as glass under the ${theme} theme`, async () => {
        onPlatform('ios');
        await renderThemed(
          <Button variant={variant} onPress={() => undefined} testID="b">
            Join
          </Button>,
          { theme },
        );
        const t = makeTheme(theme);
        const accent: GlassAccent =
          variant === 'primary'
            ? 'brand'
            : variant === 'uv' || variant === 'danger'
              ? variant
              : 'neutral';
        const recipe = glassRecipe(t, accent);
        expect(screen.getByRole('button', { name: 'Join' })).toBeOnTheScreen();
        expect(screen.getByTestId('b-blur', hidden)).toBeTruthy();
        await layOut('b');
        expect(screen.getByTestId('b-rim', hidden)).toBeTruthy();
        expect(screen.getByTestId('b-lens', hidden)).toBeTruthy();
        expect(screen.getByTestId('b-inner', hidden)).toBeTruthy();
        expect(flattenStyle(screen.getByTestId('b-fill', hidden).props.style).backgroundColor).toBe(
          recipe.fill,
        );
        // The outline is on the material layer, the label in the accent's foreground.
        const material = screen.getByTestId('b-fill', hidden).parent;
        expect(flattenStyle(material?.props.style).borderColor).toBe(recipe.border);
        expect(flattenStyle(screen.getByText('Join').props.style).color).toBe(recipe.foreground);
      });
    }
  }

  it('keeps the 44pt target, the name and the disabled state', async () => {
    await renderThemed(
      <Button size="sm" variant="secondary" disabled onPress={() => undefined} testID="b">
        Later
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Later' });
    expect(effectiveTarget(screen.getByTestId('b').props)).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('carries the tint on the frame on Android outside a GlassScene, with no blur', async () => {
    onPlatform('android');
    await renderThemed(
      <Button variant="secondary" onPress={() => undefined} testID="b">
        Later
      </Button>,
    );
    expect(screen.queryByTestId('b-blur', hidden)).toBeNull();
    await layOut('b');
    expect(screen.getByTestId('b-rim', hidden)).toBeTruthy();
    expect(screen.getByTestId('b-lens', hidden)).toBeTruthy();
    expect(screen.getByTestId('b-inner', hidden)).toBeTruthy();
    expect(flattenStyle(screen.getByTestId('b').props.style).backgroundColor).toBe(
      glass.dark.unblurredFill,
    );
  });

  it('blurs the scene backdrop on Android inside a GlassScene', async () => {
    onPlatform('android');
    await renderThemed(
      <GlassScene>
        <Button onPress={() => undefined} testID="b">
          Join
        </Button>
      </GlassScene>,
    );
    expect(screen.getByTestId('b-blur', hidden).props.blurMethod).toBe('dimezisBlurViewSdk31Plus');
  });

  it('draws no second blur inside a glass surface', async () => {
    onPlatform('ios');
    await renderThemed(
      <GlassSurface>
        <Button onPress={() => undefined} testID="b">
          Join
        </Button>
      </GlassSurface>,
    );
    expect(screen.queryByTestId('b-blur', hidden)).toBeNull();
    await layOut('b');
    expect(screen.getByTestId('b-rim', hidden)).toBeTruthy();
    expect(screen.getByTestId('b-lens', hidden)).toBeTruthy();
    expect(screen.getByTestId('b-inner', hidden)).toBeTruthy();
  });

  it('is the opaque pre-glass button when transparency is reduced', async () => {
    onPlatform('ios');
    await renderThemed(
      <Button reducedTransparency onPress={() => undefined} testID="b">
        Join
      </Button>,
      { theme: 'light' },
    );
    expect(screen.queryByTestId('b-blur', hidden)).toBeNull();
    await layOut('b');
    expect(screen.queryByTestId('b-rim', hidden)).toBeNull();
    expect(screen.queryByTestId('b-lens', hidden)).toBeNull();
    expect(flattenStyle(screen.getByTestId('b').props.style).backgroundColor).toBe(
      colors.light.brand,
    );
  });
});

describe('IconButton is glass', () => {
  for (const theme of THEMES) {
    it(`draws a round glass control with the outline under the ${theme} theme`, async () => {
      onPlatform('ios');
      await renderThemed(
        <IconButton label="Share" variant="glass" testID="i">
          <Icon name="share-2" />
        </IconButton>,
        { theme },
      );
      expect(screen.getByRole('button', { name: 'Share' })).toBeOnTheScreen();
      await layOut('i');
      expect(screen.getByTestId('i-rim', hidden)).toBeTruthy();
      expect(screen.getByTestId('i-lens', hidden)).toBeTruthy();
      expect(screen.getByTestId('i-inner', hidden)).toBeTruthy();
      const material = screen.getByTestId('i-fill', hidden).parent;
      expect(flattenStyle(material?.props.style).borderColor).toBe(glass[theme].border);
      expect(effectiveTarget(screen.getByTestId('i').props)).toBeGreaterThanOrEqual(MIN_TARGET);
    });
  }

  it('stands the primary icon on the brand plate', async () => {
    onPlatform('ios');
    await renderThemed(
      <IconButton label="Add" variant="primary" testID="i">
        <Icon name="plus" />
      </IconButton>,
    );
    expect(flattenStyle(screen.getByTestId('i-fill', hidden).props.style).backgroundColor).toBe(
      glass.dark.plates.brand,
    );
  });

  it('falls back to the opaque surface when transparency is reduced', async () => {
    await renderThemed(
      <IconButton label="Add" variant="secondary" reducedTransparency testID="i">
        <Icon name="plus" />
      </IconButton>,
    );
    await layOut('i');
    expect(screen.queryByTestId('i-rim', hidden)).toBeNull();
    expect(screen.queryByTestId('i-lens', hidden)).toBeNull();
    expect(flattenStyle(screen.getByTestId('i').props.style).backgroundColor).toBe(
      colors.dark.surfaceMuted,
    );
  });
});

describe('Badge tone="glass"', () => {
  for (const theme of THEMES) {
    it(`draws the glass plate with its outline under the ${theme} theme`, async () => {
      onPlatform('android');
      await renderThemed(
        <Badge tone="glass" testID="g">
          Sponsored
        </Badge>,
        { theme },
      );
      expect(screen.getByText('Sponsored')).toBeOnTheScreen();
      const fill = screen.getByTestId('g-glass-fill', hidden);
      expect(flattenStyle(fill.props.style).backgroundColor).toBe(glass[theme].unblurredFill);
      expect(flattenStyle(fill.parent?.props.style).borderColor).toBe(glass[theme].border);
    });
  }
});

describe('GlassSurface v3', () => {
  it('draws the outline, the specular rim, the lens and the inner light', async () => {
    onPlatform('ios');
    await renderThemed(<GlassSurface testID="s" />, { theme: 'light' });
    await layOut('s');
    expect(screen.getByTestId('s-rim', hidden)).toBeTruthy();
    expect(screen.getByTestId('s-lens', hidden)).toBeTruthy();
    expect(screen.getByTestId('s-inner', hidden)).toBeTruthy();
    const fill = screen.getByTestId('s-fill', hidden);
    expect(flattenStyle(fill.props.style).backgroundColor).toBe(glass.light.fill);
    expect(flattenStyle(fill.parent?.props.style)).toMatchObject({
      borderColor: glass.light.border,
      borderWidth: 1,
    });
  });
});

/** Shows what `usePressScale` gives a held-down control. */
function PressProbe() {
  const scale = usePressScale();
  return <Text testID="probe">{String(scale(true))}</Text>;
}

describe('liquid glass leaves the label alone (TASK-117u3)', () => {
  it('draws the label with no transform or opacity of its own, over a hidden material', async () => {
    onPlatform('ios');
    await renderThemed(
      <Button onPress={() => undefined} testID="b">
        Join
      </Button>,
    );
    const label = flattenStyle(screen.getByText('Join').props.style);
    expect(label.transform).toBeUndefined();
    expect(label.opacity).toBeUndefined();
    await layOut('b');
    const material = screen.getByTestId('b-material', hidden);
    expect(material.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(material.props.pointerEvents).toBe('none');
  });

  it('scales a pressed control by the press token, at most 1.02', async () => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValueOnce(false);
    await renderThemed(<PressProbe />);
    const scale = Number(screen.getByTestId('probe').props.children);
    expect(scale).toBeLessThanOrEqual(1.02);
    expect(scale).toBe(makeTheme('dark').motion.pressScale);
  });

  it('does not scale a pressed control when the device asks for reduced motion', async () => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValueOnce(true);
    await renderThemed(<PressProbe />);
    await waitFor(() => {
      expect(screen.getByTestId('probe').props.children).toBe('1');
    });
  });
});

/** The label's worst contrast on a chip, over every ground, at rest and pressed. */
function worstChipContrast(theme: ThemeName, selected: boolean): number {
  const t = makeTheme(theme);
  const recipe = glassChipRecipe(t, selected);
  const canvas = parse(t.colors.canvas);
  const grounds = [canvas];
  for (const glow of Object.values(t.glows)) {
    const peak = glow.stops[0];
    if (peak) grounds.push(over({ ...parse(peak.color), a: peak.opacity }, canvas));
  }
  const label = parse(recipe.foreground);
  return Math.min(
    ...[recipe.fill, recipe.unblurredFill, recipe.pressedFill].flatMap((fill) =>
      grounds.map((ground) => ratio(label, over(parse(fill), ground))),
    ),
  );
}

describe('glass chips and segments (TASK-117u4)', () => {
  for (const theme of THEMES) {
    it(`keeps a ${theme} chip label at 4.5:1 or more, off and on`, () => {
      expect(worstChipContrast(theme, false)).toBeGreaterThanOrEqual(4.5);
      expect(worstChipContrast(theme, true)).toBeGreaterThanOrEqual(4.5);
    });

    it(`draws an off ${theme} Tag on the neutral control glass`, async () => {
      onPlatform('ios');
      await renderThemed(
        <Tag testID="t" onToggle={() => undefined}>
          Ramen
        </Tag>,
        { theme },
      );
      const chip = screen.getByRole('button', { name: 'Ramen' });
      expect(chip.props.accessibilityState).toMatchObject({ selected: false });
      expect(screen.getByTestId('t-blur', hidden)).toBeTruthy();
      await layOut('t', 80, 34);
      expect(screen.getByTestId('t-rim', hidden)).toBeTruthy();
      expect(screen.getByTestId('t-lens', hidden)).toBeTruthy();
      const fill = screen.getByTestId('t-fill', hidden);
      expect(flattenStyle(fill.props.style).backgroundColor).toBe(glass[theme].controlFill);
      expect(flattenStyle(fill.parent?.props.style).borderColor).toBe(glass[theme].border);
      expect(effectiveTarget(screen.getByTestId('t').props)).toBeGreaterThanOrEqual(MIN_TARGET);
    });

    it(`inverts a selected ${theme} Tag and keeps its state`, async () => {
      onPlatform('ios');
      await renderThemed(
        <Tag testID="t" selected>
          Ramen
        </Tag>,
        { theme },
      );
      const c = makeTheme(theme).colors;
      expect(screen.getByRole('button', { name: 'Ramen' }).props.accessibilityState).toMatchObject({
        selected: true,
      });
      expect(flattenStyle(screen.getByTestId('t-fill', hidden).props.style).backgroundColor).toBe(
        c.foreground,
      );
      expect(flattenStyle(screen.getByText('Ramen').props.style).color).toBe(c.foregroundInverse);
    });
  }

  it('takes a tab role and its own name, for a section switcher', async () => {
    await renderThemed(
      <Tag accessibilityRole="tab" accessibilityLabel="People section" selected testID="t">
        People
      </Tag>,
    );
    expect(screen.getByRole('tab', { name: 'People section' })).toBeOnTheScreen();
  });

  it('puts a removable chip and its remove button in one glass pill, as siblings', async () => {
    onPlatform('ios');
    const onRemove = jest.fn();
    await renderThemed(
      <Tag removable onRemove={onRemove} testID="t">
        Ramen
      </Tag>,
    );
    // One blur for the pill; the two controls inside draw none.
    expect(screen.getAllByTestId('t-blur', hidden)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Ramen' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Ramen' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('is the pre-glass chip when transparency is reduced', async () => {
    await renderThemed(
      <Tag reducedTransparency testID="t">
        Ramen
      </Tag>,
    );
    await layOut('t', 80, 34);
    expect(screen.queryByTestId('t-rim', hidden)).toBeNull();
    expect(flattenStyle(screen.getByTestId('t').props.style).backgroundColor).toBe(
      colors.dark.surfaceMuted,
    );
  });

  for (const theme of THEMES) {
    it(`draws the ${theme} segmented track as one glass pill, the segments inside it`, async () => {
      onPlatform('ios');
      await renderThemed(
        <Tabs
          variant="segmented"
          label="Event type"
          value="date"
          testID="seg"
          items={[
            { id: 'meetup', label: 'Meetup' },
            { id: 'date', label: 'Date' },
          ]}
        />,
        { theme },
      );
      expect(screen.getAllByTestId('seg-blur', hidden)).toHaveLength(1);
      await layOut('seg', 200, 40);
      expect(screen.getByTestId('seg-rim', hidden)).toBeTruthy();
      expect(flattenStyle(screen.getByTestId('seg-fill', hidden).props.style).backgroundColor).toBe(
        glass[theme].controlFill,
      );
      const date = screen.getByRole('tab', { name: 'Date' });
      expect(date.props.accessibilityState).toMatchObject({ selected: true });
      expect(flattenStyle(date.props.style).backgroundColor).toBe(
        makeTheme(theme).colors.foreground,
      );
      expect(screen.getByTestId('seg').props).toMatchObject({
        accessibilityRole: 'tablist',
        accessibilityLabel: 'Event type',
      });
    });
  }
});
