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

/**
 * Points along what an absolute M/C/L path draws. A curve's control points are
 * not drawn and may lie outside the frame, so each cubic is sampled instead.
 */
function points(d: string): Array<[number, number]> {
  const tokens = d.match(/[MCL]|-?\d+(?:\.\d+)?/gu) ?? [];
  const drawn: Array<[number, number]> = [];
  let command = 'M';
  let current: [number, number] = [0, 0];
  let index = 0;
  const next = (): [number, number] => {
    const pair: [number, number] = [Number(tokens[index]), Number(tokens[index + 1])];
    index += 2;
    return pair;
  };
  while (index < tokens.length) {
    const token = tokens[index] ?? '';
    if (/^[MCL]$/u.test(token)) {
      command = token;
      index += 1;
      continue;
    }
    if (command === 'C') {
      const [c1, c2, end] = [next(), next(), next()];
      for (let step = 0; step <= 200; step += 1) {
        const t = step / 200;
        const u = 1 - t;
        const at = (axis: 0 | 1) =>
          u ** 3 * current[axis] +
          3 * u * u * t * c1[axis] +
          3 * u * t * t * c2[axis] +
          t ** 3 * end[axis];
        drawn.push([at(0), at(1)]);
      }
      current = end;
    } else {
      current = next();
      drawn.push(current);
    }
  }
  return drawn;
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
