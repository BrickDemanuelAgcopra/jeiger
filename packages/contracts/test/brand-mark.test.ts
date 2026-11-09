/**
 * TASK-231: the logo's and the mark's geometry stays inside the frames every
 * surface draws them in, and the gradient names palette steps that exist.
 */
import { describe, expect, it } from 'vitest';
import { jeigerTokens } from '@jeiger/config';

import {
  JEIGER_BRAND_GRADIENT,
  JEIGER_BRAND_GRADIENT_OFFSETS,
  JEIGER_LOGO_ASPECT,
  JEIGER_LOGO_DOTS,
  JEIGER_LOGO_PATH,
  JEIGER_LOGO_PHASES,
  JEIGER_LOGO_STROKE,
  JEIGER_LOGO_VIEWBOX,
  JEIGER_MARK_PATH,
  JEIGER_MARK_STROKE,
  JEIGER_MARK_VIEWBOX,
} from '../src/brand-mark.js';

/** Every coordinate pair in an absolute M/C/L path. */
function points(d: string): Array<[number, number]> {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
  const pairs: Array<[number, number]> = [];
  for (let index = 0; index + 1 < numbers.length; index += 2) {
    pairs.push([numbers[index] ?? 0, numbers[index + 1] ?? 0]);
  }
  return pairs;
}

function frame(viewBox: string) {
  const [x = 0, y = 0, width = 0, height = 0] = viewBox.split(' ').map(Number);
  return { x, y, width, height };
}

describe('the logo', () => {
  it('uses only absolute moves, curves and lines, one stroke', () => {
    expect(JEIGER_LOGO_PATH).toMatch(/^M[\d. MCL-]+$/u);
    expect(JEIGER_LOGO_PATH.match(/M/gu)).toHaveLength(1);
  });

  it('keeps every point and the dots inside its frame, stroke included', () => {
    const box = frame(JEIGER_LOGO_VIEWBOX);
    const half = JEIGER_LOGO_STROKE / 2;
    for (const [x, y] of [JEIGER_LOGO_PATH, ...JEIGER_LOGO_DOTS].flatMap(points)) {
      expect(x - half).toBeGreaterThanOrEqual(box.x);
      expect(x + half).toBeLessThanOrEqual(box.x + box.width);
      expect(y - half).toBeGreaterThanOrEqual(box.y);
      expect(y + half).toBeLessThanOrEqual(box.y + box.height);
    }
    expect(JEIGER_LOGO_ASPECT).toBeCloseTo(box.width / box.height, 6);
  });

  it('traces, holds and wipes in that order', () => {
    expect(JEIGER_LOGO_PHASES.traced).toBeLessThan(JEIGER_LOGO_PHASES.held);
    expect(JEIGER_LOGO_PHASES.held).toBeLessThan(JEIGER_LOGO_PHASES.wiped);
  });
});

describe('the mark', () => {
  it('keeps the J inside its tile, stroke included', () => {
    const box = frame(JEIGER_MARK_VIEWBOX);
    const half = JEIGER_MARK_STROKE / 2;
    for (const [x, y] of points(JEIGER_MARK_PATH)) {
      expect(x - half).toBeGreaterThanOrEqual(box.x);
      expect(x + half).toBeLessThanOrEqual(box.width);
      expect(y - half).toBeGreaterThanOrEqual(box.y);
      expect(y + half).toBeLessThanOrEqual(box.height);
    }
  });
});

describe('the gradient', () => {
  it('names palette steps, three per theme, one per offset', () => {
    for (const steps of [JEIGER_BRAND_GRADIENT.dark, JEIGER_BRAND_GRADIENT.light]) {
      expect(steps).toHaveLength(JEIGER_BRAND_GRADIENT_OFFSETS.length);
      for (const step of steps) expect(Object.keys(jeigerTokens.palette)).toContain(step);
    }
  });
});
