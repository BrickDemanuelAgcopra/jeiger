import { jeigerTokens, oklchToCss, oklchToHex } from '@jeiger/config';

import {
  PLATFORM_OVERRIDES,
  REQUIRED_FONTS,
  colors,
  control,
  masonry,
  palette,
  radius,
  space,
  type,
} from '../src/theme';

/**
 * The single-source guarantee, asserted rather than assumed.
 *
 * `packages/ui` (web) and `packages/ui-native` both derive from
 * `jeigerTokens`, so they *cannot* drift — but "cannot" is only true while the
 * derivation stays a derivation. This suite fails the moment a value is typed
 * in by hand, and it fails on any difference between the platforms that is not
 * declared in `PLATFORM_OVERRIDES`.
 */

const ROOT_FONT_PX = 16;

function rem(value: string): number {
  return value.endsWith('rem') ? Number.parseFloat(value) * ROOT_FONT_PX : Number.parseFloat(value);
}

function camel(key: string): string {
  return key.replaceAll(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

describe('palette', () => {
  it('carries every ramp step the web has, and no extras', () => {
    expect(Object.keys(palette).toSorted()).toStrictEqual(
      Object.keys(jeigerTokens.palette).map(camel).toSorted(),
    );
  });

  it('converts each step to exactly what the web renders', () => {
    // Compared as one object so a failure names every token that drifted,
    // rather than stopping at the first — Jest has no per-assertion message.
    const derived = Object.fromEntries(
      Object.keys(jeigerTokens.palette).map((token) => [
        token,
        palette[camel(token) as keyof typeof palette],
      ]),
    );
    const expected = Object.fromEntries(
      Object.entries(jeigerTokens.palette).map(([token, value]) => [token, oklchToHex(value)]),
    );
    expect(derived).toStrictEqual(expected);
  });

  it('does not carry the imported kit approximations', () => {
    // The zip's theme.ts claimed these. They are different colours from the
    // ones the web paints — see packages/config/test/color.test.ts.
    expect(palette.ember500).not.toBe('#E7733A');
    expect(palette.ember600).not.toBe('#C75A22');
    expect(palette.amber500).not.toBe('#E8B23B');
  });
});

describe('semantic colour', () => {
  for (const theme of ['dark', 'light'] as const) {
    it(`has exactly the web's ${theme} token names`, () => {
      // The web's light map only restates what changes, so the full key set is
      // the dark one on both platforms.
      expect(Object.keys(colors[theme]).toSorted()).toStrictEqual(
        Object.keys(jeigerTokens.semantic.dark).map(camel).toSorted(),
      );
    });

    it(`resolves every ${theme} token to the web's value`, () => {
      const web = {
        ...jeigerTokens.semantic.dark,
        ...(theme === 'light' ? jeigerTokens.semantic.light : {}),
      } as Record<string, string>;

      const derived: Record<string, string> = {};
      const expected: Record<string, string> = {};

      for (const [token, value] of Object.entries(web)) {
        if (token in PLATFORM_OVERRIDES) continue;
        const reference = /^var\(--color-([a-z0-9-]+)\)$/.exec(value);
        expected[token] = reference
          ? oklchToHex(jeigerTokens.palette[reference[1] as 'bone'])
          : oklchToCss(value);
        derived[token] = colors[theme][camel(token) as 'brand'];
      }

      expect(derived).toStrictEqual(expected);
    });
  }

  it('differs from the web in exactly the declared places, and nowhere else', () => {
    // This is the assertion the whole file exists for: an undeclared difference
    // is a bug, and a declared one is a decision with a reason attached.
    const declared = Object.keys(PLATFORM_OVERRIDES);
    expect(declared).toStrictEqual(['glass']);

    for (const theme of ['dark', 'light'] as const) {
      const web = {
        ...jeigerTokens.semantic.dark,
        ...(theme === 'light' ? jeigerTokens.semantic.light : {}),
      } as Record<string, string>;

      const differing = Object.keys(web).filter((token) => {
        const reference = /^var\(--color-([a-z0-9-]+)\)$/.exec(web[token] as string);
        const expected = reference
          ? oklchToHex(jeigerTokens.palette[reference[1] as 'bone'])
          : oklchToCss(web[token] as string);
        return colors[theme][camel(token) as 'brand'] !== expected;
      });

      expect(differing.toSorted()).toStrictEqual(declared);
    }
  });

  it('applies the declared glass alpha, keeping the underlying colour', () => {
    for (const theme of ['dark', 'light'] as const) {
      expect(colors[theme].glass).toContain(`, ${PLATFORM_OVERRIDES.glass[theme]})`);
      expect(colors[theme].glass).toMatch(/^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
    }
  });
});

describe('typography', () => {
  it('uses the web font sizes, including the display sizes the kit had shrunk', () => {
    const sizes = Object.fromEntries(
      Object.keys(jeigerTokens.typeRoles).map((role) => [role, type[camel(role) as 'h1'].fontSize]),
    );
    const expected = Object.fromEntries(
      Object.entries(jeigerTokens.typeRoles).map(([role, spec]) => [
        role,
        jeigerTokens.textScalePx[spec.size],
      ]),
    );
    expect(sizes).toStrictEqual(expected);
    // The imported kit had hero 48 / h1 32 / h2 26.
    expect(type.hero.fontSize).toBe(64);
    expect(type.h1.fontSize).toBe(36);
    expect(type.h2.fontSize).toBe(28);
  });

  it('derives line height from the role leading, not from a guess', () => {
    expect(type.h1.lineHeight).toBe(Math.round(36 * 1.05));
    expect(type.body.lineHeight).toBe(Math.round(16 * 1.5));
    // `1` means exactly the font size — a label sets its own solid leading.
    expect(type.label.lineHeight).toBe(type.label.fontSize);
  });

  it('converts em tracking into points', () => {
    // -0.03em at 36pt.
    expect(type.h1.letterSpacing).toBeCloseTo(-1.08, 5);
    expect(type.body.letterSpacing).toBe(0);
  });

  it('uppercases exactly the one role the web uppercases', () => {
    const uppercase = Object.entries(type)
      .filter(([, style]) => style.textTransform === 'uppercase')
      .map(([role]) => role);
    expect(uppercase).toStrictEqual(['label']);
  });

  it('names only fonts the app can actually load', () => {
    for (const family of REQUIRED_FONTS) {
      expect(family).toMatch(/^(Sora|Manrope|JetBrainsMono)_\d{3}[A-Za-z]+$/);
    }
    // Every role's family must be in the required list, or an app loads a
    // subset and the missing faces fall back to the system font silently.
    for (const style of Object.values(type)) {
      expect(REQUIRED_FONTS).toContain(style.fontFamily);
    }
  });
});

describe('space, radius and controls', () => {
  it('is the web 4pt grid', () => {
    const unit = rem(jeigerTokens.spacingBase);
    expect(unit).toBe(4);
    expect(space[4]).toBe(16);
    expect(space[10]).toBe(40);
  });

  it('converts every radius, including the roles', () => {
    const derived = Object.fromEntries(
      Object.keys(jeigerTokens.radius).map((name) => [name, radius[camel(name) as 'lg']]),
    );
    const expected = Object.fromEntries(
      Object.entries(jeigerTokens.radius).map(([name, value]) => [name, rem(value)]),
    );
    expect(derived).toStrictEqual(expected);
    expect(radius.card).toBe(rem(jeigerTokens.radius.lg));
    expect(radius.button).toBe(rem(jeigerTokens.radius.pill));
    expect(radius.input).toBe(rem(jeigerTokens.radius.md));
    expect(radius.sheet).toBe(rem(jeigerTokens.radius.xl));
  });

  it('keeps the WCAG target size the web declares', () => {
    expect(control.hitTarget).toBe(rem(jeigerTokens.control['hit-target']));
    expect(control.hitTarget).toBe(44);
  });
});

describe('masonry', () => {
  it('defaults to the shared phone column count rather than a hard-coded 2', () => {
    expect(masonry.columns).toBe(Number(jeigerTokens.masonry['columns-sm']));
    expect(masonry.gap).toBe(rem(jeigerTokens.masonry.gap));
    expect(masonry.colMin).toBe(rem(jeigerTokens.masonry['col-min']));
  });
});
