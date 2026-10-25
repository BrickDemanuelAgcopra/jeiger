/**
 * The Invitation Style's colour rules (TASK-172 · `EVT-15`; PRD §12 q1272):
 * the text colour is computed, never chosen, and meets WCAG 2.1 AA (4.5:1) on
 * every preset and on every custom hue.
 */

import { describe, expect, it } from 'vitest';

import {
  contrastRatio,
  foregroundFor,
  hslToHex,
  INVITATION_FOREGROUNDS,
  INVITATION_PALETTE_COLOURS,
  INVITATION_PALETTES,
  InvitationStyleWriteSchema,
  paletteForHue,
  relativeLuminance,
  resolveColours,
} from '../src/invitation-style.js';

const AA = 4.5;

describe('the colour maths', () => {
  it('agrees with WCAG’s own reference values', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 6);
    expect(relativeLuminance('#000000')).toBe(0);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 6);
    // WebAIM's checker: #777777 on white is 4.48:1.
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it('converts HSL like CSS does', () => {
    expect(hslToHex(0, 100, 50)).toBe('#ff0000');
    expect(hslToHex(120, 100, 25)).toBe('#008000');
    expect(hslToHex(240, 100, 50)).toBe('#0000ff');
    expect(hslToHex(0, 0, 100)).toBe('#ffffff');
  });

  it('picks the text colour that contrasts more', () => {
    expect(foregroundFor('#ffffff')).toBe(INVITATION_FOREGROUNDS.dark);
    expect(foregroundFor('#000000')).toBe(INVITATION_FOREGROUNDS.light);
  });
});

describe('every preset meets AA', () => {
  it.each(INVITATION_PALETTES)('%s', (id) => {
    const { background } = INVITATION_PALETTE_COLOURS[id];
    const foreground = foregroundFor(background);
    expect(contrastRatio(background, foreground)).toBeGreaterThanOrEqual(AA);
    expect(resolveColours({ palette: id, customHue: null }).foreground).toBe(foreground);
  });
});

describe('every custom hue meets AA', () => {
  it('holds for all 360 hues', () => {
    const failing = Array.from({ length: 360 }, (_, hue) => hue).filter((hue) => {
      const { background } = paletteForHue(hue);
      return contrastRatio(background, foregroundFor(background)) < AA;
    });
    expect(failing).toEqual([]);
  });

  it('holds even for the worst grey there is', () => {
    // The luminance where black and white contrast equally; the larger of the
    // two is the smallest it can ever be, and it still clears AA.
    let worst = Number.POSITIVE_INFINITY;
    for (let value = 0; value <= 255; value += 1) {
      const grey = `#${value.toString(16).padStart(2, '0').repeat(3)}`;
      worst = Math.min(worst, contrastRatio(grey, foregroundFor(grey)));
    }
    expect(worst).toBeGreaterThanOrEqual(4.58);
  });
});

describe('what an editor saves', () => {
  const base = { templateId: null, posterMediaId: null, font: 'classic', effect: 'none' } as const;

  it('takes a preset or a hue, never both and never neither', () => {
    expect(
      InvitationStyleWriteSchema.safeParse({ ...base, palette: 'ember', customHue: null }).success,
    ).toBe(true);
    expect(
      InvitationStyleWriteSchema.safeParse({ ...base, palette: null, customHue: 200 }).success,
    ).toBe(true);
    expect(
      InvitationStyleWriteSchema.safeParse({ ...base, palette: 'ember', customHue: 200 }).success,
    ).toBe(false);
    expect(
      InvitationStyleWriteSchema.safeParse({ ...base, palette: null, customHue: null }).success,
    ).toBe(false);
  });

  it('refuses a hue out of range and anything not in the catalogues', () => {
    expect(
      InvitationStyleWriteSchema.safeParse({ ...base, palette: null, customHue: 360 }).success,
    ).toBe(false);
    expect(
      InvitationStyleWriteSchema.safeParse({
        ...base,
        palette: 'ember',
        customHue: null,
        font: 'comic',
      }).success,
    ).toBe(false);
    expect(
      InvitationStyleWriteSchema.safeParse({
        ...base,
        palette: 'ember',
        customHue: null,
        colour: '#fff',
      }).success,
    ).toBe(false);
  });
});
