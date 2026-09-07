import { describe, expect, it } from 'vitest';

import { oklchToCss, oklchToHex, oklchToRgba, parseOklch } from '../src/color.js';
import { jeigerTokens } from '../src/tailwind-preset.js';

/**
 * The expected hex values below were **measured from Chrome**, not produced by
 * the implementation under test.
 *
 * Each token was painted to a 1×1 `<canvas>` — which is sRGB-backed, so the
 * browser performs its own OKLCH → sRGB conversion including gamut mapping —
 * and the pixel read back with `getImageData`. That makes this an independent
 * check: if the matrices or the §13.2 search ever drift, the test fails against
 * a browser's answer rather than against a restatement of our own.
 *
 * The same measurement is what showed the imported React Native kit's
 * hand-converted palette to be wrong (TASK-004c); those values are kept in the
 * second block so the correction stays visible rather than becoming folklore.
 */

/** token → what Chrome's canvas rasteriser produced. */
const CHROME_MEASURED: ReadonlyArray<readonly [string, string]> = [
  ['oklch(0.82 0.13 45)', '#FFA87B'], // ember-300
  ['oklch(0.76 0.17 43)', '#FF8850'], // ember-400
  ['oklch(0.70 0.19 42)', '#FB6C2B'], // ember-500
  ['oklch(0.60 0.19 40)', '#D84A00'], // ember-600
  ['oklch(0.50 0.17 38)', '#AE3100'], // ember-700
  ['oklch(0.82 0.12 292)', '#C6B6FF'], // uv-300
  ['oklch(0.70 0.19 290)', '#9F84FF'], // uv-500
  ['oklch(0.60 0.19 289)', '#8065E8'], // uv-600
  ['oklch(0.50 0.17 288)', '#624BBC'], // uv-700
  ['oklch(0.10 0.012 45)', '#060302'], // regolith-0
  ['oklch(0.17 0.014 45)', '#150E0A'], // regolith-100
  ['oklch(0.55 0.014 45)', '#796F6B'], // regolith-500
  ['oklch(0.93 0.008 58)', '#ECE7E3'], // regolith-800
  ['oklch(0.975 0.006 60)', '#FAF6F3'], // regolith-900
  ['oklch(0.99 0.004 70)', '#FEFBF9'], // bone
  ['oklch(0.70 0.17 150)', '#37BB62'], // green-500
  ['oklch(0.78 0.16 80)', '#ECAA0B'], // amber-500
  ['oklch(0.64 0.21 25)', '#F14445'], // red-500
  ['oklch(0.55 0.17 150)', '#008B35'], // light success
  ['oklch(0.66 0.16 75)', '#C98000'], // light warning
  ['oklch(0.55 0.21 25)', '#D01C29'], // light danger
];

/**
 * What `docs/design/Jeiger.zip`'s `theme.ts` claimed these tokens were. Kept as
 * a record of the correction: every one of them is a different colour from what
 * the web paints, several by more than a tenth of a channel.
 */
const IMPORTED_KIT_CLAIMED: ReadonlyArray<readonly [string, string, string]> = [
  ['oklch(0.60 0.19 40)', '#C75A22', 'ember-600'],
  ['oklch(0.78 0.16 80)', '#E8B23B', 'amber-500'],
  ['oklch(0.55 0.17 150)', '#2E8A50', 'light success'],
];

function channels(hex: string): readonly [number, number, number] {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as unknown as readonly [
    number,
    number,
    number,
  ];
}

function maxChannelDelta(a: string, b: string): number {
  const [ar, ag, ab] = channels(a);
  const [br, bg, bb] = channels(b);
  return Math.max(Math.abs(ar - br), Math.abs(ag - bg), Math.abs(ab - bb));
}

describe('parseOklch', () => {
  it('reads the forms the token file writes', () => {
    expect(parseOklch('oklch(0.70 0.19 42)')).toStrictEqual({ l: 0.7, c: 0.19, h: 42, alpha: 1 });
    expect(parseOklch('oklch(0.70 0.19 42 / 0.16)')).toStrictEqual({
      l: 0.7,
      c: 0.19,
      h: 42,
      alpha: 0.16,
    });
  });

  it('accepts a percentage lightness, which CSS allows', () => {
    expect(parseOklch('oklch(70% 0.19 42)').l).toBeCloseTo(0.7, 10);
  });

  it('refuses anything that is not an oklch colour, rather than guessing', () => {
    expect(() => parseOklch('#FB6C2B')).toThrow(/not an oklch/);
    expect(() => parseOklch('rgb(1 2 3)')).toThrow(/not an oklch/);
  });
});

describe('oklchToHex', () => {
  it('agrees with what Chrome paints, channel for channel', () => {
    for (const [token, chrome] of CHROME_MEASURED) {
      expect(oklchToHex(token), `${token} should render as Chrome renders it`).toBe(chrome);
    }
  });

  it('converges on the gamut boundary instead of running away past it', () => {
    // Past the boundary there is no more colour to be had, so asking for more
    // chroma must stop changing the answer. A naive implementation keeps
    // multiplying and clamping, and drifts in lightness as it does.
    const boundary = oklchToHex('oklch(0.60 0.26 40)');
    for (const chroma of [0.3, 0.4, 0.8]) {
      expect(oklchToHex(`oklch(0.60 ${chroma} 40)`), `chroma ${chroma}`).toBe(boundary);
    }

    // And a colour inside the gamut is still free to differ from the boundary.
    expect(maxChannelDelta(boundary, oklchToHex('oklch(0.60 0.12 40)'))).toBeGreaterThan(16);
  });

  it('keeps lightness monotonic through the mapping', () => {
    // The §13.2 search only ever reduces chroma, so a lighter request must stay
    // lighter even when both ends are out of gamut.
    const light = channels(oklchToHex('oklch(0.75 0.30 40)'));
    const dark = channels(oklchToHex('oklch(0.45 0.30 40)'));
    expect(light[0] + light[1] + light[2]).toBeGreaterThan(dark[0] + dark[1] + dark[2]);
  });

  it('pins the achromatic ends exactly', () => {
    expect(oklchToHex('oklch(1 0 0)')).toBe('#FFFFFF');
    expect(oklchToHex('oklch(0 0 0)')).toBe('#000000');
  });
});

describe('oklchToRgba', () => {
  it('keeps the alpha and converts the colour underneath it', () => {
    expect(oklchToRgba('oklch(0.70 0.19 42 / 0.16)')).toBe('rgba(251, 108, 43, 0.16)');
  });

  it('handles the hairline tokens, which are pure white and black at low alpha', () => {
    expect(oklchToRgba('oklch(1 0 0 / 0.08)')).toBe('rgba(255, 255, 255, 0.08)');
    expect(oklchToRgba('oklch(0 0 0 / 0.14)')).toBe('rgba(0, 0, 0, 0.14)');
  });
});

describe('oklchToCss', () => {
  it('picks hex for an opaque colour and rgba for a translucent one', () => {
    expect(oklchToCss('oklch(0.70 0.19 42)')).toBe('#FB6C2B');
    expect(oklchToCss('oklch(0.70 0.19 42 / 0.16)')).toBe('rgba(251, 108, 43, 0.16)');
  });
});

describe('the imported React Native kit', () => {
  it('shipped hand-converted hex that does not match what the web paints', () => {
    // Not a regression guard — a record of why packages/ui-native derives its
    // palette instead of carrying the kit's values (TASK-004c, ADR-012).
    for (const [token, claimed, name] of IMPORTED_KIT_CLAIMED) {
      const actual = oklchToHex(token);
      expect(actual, `${name} should not silently match the kit's approximation`).not.toBe(claimed);
      expect(maxChannelDelta(actual, claimed), `${name} drift`).toBeGreaterThan(16);
    }
  });
});

describe('every palette token converts', () => {
  it('produces a usable colour for each entry, with no throw and no NaN', () => {
    for (const [name, value] of Object.entries(jeigerTokens.palette)) {
      const hex = oklchToHex(value);
      expect(hex, name).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('preserves the ramp order — a lighter step never converts darker', () => {
    // A conversion bug that inverted or flattened a ramp would still produce
    // valid hex, so the ordering is what actually has to hold.
    const luminance = (hex: string) => {
      const [r, g, b] = channels(hex);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const ramp of ['ember', 'uv'] as const) {
      const steps = [300, 400, 500, 600, 700].map((step) =>
        luminance(oklchToHex(jeigerTokens.palette[`${ramp}-${step}` as 'ember-300'])),
      );
      for (let i = 1; i < steps.length; i += 1) {
        expect(
          steps[i],
          `${ramp}-${(i + 3) * 100} should be darker than the step before`,
        ).toBeLessThan(steps[i - 1] as number);
      }
    }
  });
});
