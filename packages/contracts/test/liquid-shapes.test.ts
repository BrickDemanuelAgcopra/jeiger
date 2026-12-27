/**
 * TASK-306, TASK-307 · the water shapes and where the pictures go.
 *
 * - Every outline stays inside its box and is a number everywhere, whatever the
 *   seed and the moment; it moves, and no two kinds are the same outline.
 * - A picture never touches the form, the logo or another picture, on a laptop
 *   or a phone, and the three are three sizes.
 * - The next set repeats no product of the last while there are others.
 * - A sponsored product is never shown: nobody labels or counts it here.
 */

import { describe, expect, it } from 'vitest';

import {
  LIQUID_BOX,
  LIQUID_KINDS,
  liquidPath,
  pickFresh,
  placePictures,
  type PictureBox,
} from '../src/liquid-shapes.js';
import type { MasonryCard } from '../src/feed.js';
import { showcaseOf } from '../src/showcase.js';

/** A repeatable random source (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('liquidPath', () => {
  it.each(LIQUID_KINDS)('%s stays in its box and keeps moving', (kind) => {
    for (const seed of [0, 0.13, 0.5, 0.77, 0.999]) {
      for (let t = 0; t < 6; t += 0.5) {
        const path = liquidPath(kind, seed, t);
        expect(path).not.toContain('NaN');
        const numbers = path.match(/-?\d+(?:\.\d+)?/gu)?.map(Number) ?? [];
        expect(Math.min(...numbers)).toBeGreaterThanOrEqual(-2);
        expect(Math.max(...numbers)).toBeLessThanOrEqual(LIQUID_BOX + 2);
      }
      expect(liquidPath(kind, seed, 1)).not.toBe(liquidPath(kind, seed, 0));
    }
  });

  it('draws a different outline for each kind', () => {
    expect(new Set(LIQUID_KINDS.map((kind) => liquidPath(kind, 0.4, 1))).size).toBe(
      LIQUID_KINDS.length,
    );
  });
});

const overlaps = (a: PictureBox, b: PictureBox): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('placePictures', () => {
  it.each([
    ['a laptop', { width: 1440, height: 900 }, { x: 496, y: 160, width: 448, height: 700 }],
    ['a phone', { width: 390, height: 1040 }, { x: 16, y: 220, width: 358, height: 708 }],
  ])('keeps clear of the form on %s, at three sizes', (_name, area, card) => {
    const logo = { x: area.width / 2 - 100, y: 112, width: 200, height: 40 };
    let full = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const places = placePictures({
        area,
        obstacles: [card, logo],
        count: 3,
        random: seeded(seed),
      });
      const boxes = places.map(({ x, y, size }) => ({ x, y, width: size, height: size }));
      for (const [index, box] of boxes.entries()) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(area.width + 1);
        expect(box.y + box.height).toBeLessThanOrEqual(area.height + 1);
        for (const other of [card, logo, ...boxes.slice(0, index)]) {
          expect(overlaps(box, other)).toBe(false);
        }
      }
      if (places.length === 3) full += 1;
    }
    // Room for all three nearly every time.
    expect(full).toBeGreaterThan(190);
  });

  it('fits a strip as wide as a tablet, where the page sizes would not', () => {
    const area = { width: 1180, height: 120 };
    for (let seed = 1; seed <= 50; seed += 1) {
      expect(placePictures({ area, obstacles: [], count: 3, random: seeded(seed) })).toHaveLength(
        3,
      );
    }
  });

  it('draws nothing where there is no room', () => {
    const area = { width: 390, height: 600 };
    const obstacles = [{ x: 0, y: 40, width: 390, height: 520 }];
    expect(placePictures({ area, obstacles, count: 3, random: seeded(3) })).toEqual([]);
  });
});

describe('pickFresh', () => {
  it('repeats nothing from the last set while there are others', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const next = pickFresh(items, ['a', 'b', 'c'], 3, seeded(1));
    expect(next.toSorted()).toEqual(['d', 'e', 'f']);
    expect(new Set(pickFresh(items, ['a', 'b', 'c', 'd'], 3, seeded(1))).size).toBe(3);
  });
});

const card = (productId: string, sponsored: boolean, widths: number[]): MasonryCard =>
  ({
    productId,
    sponsored,
    image: { variants: widths.map((width) => ({ url: `https://cdn.test/${width}`, width })) },
  }) as unknown as MasonryCard;

describe('showcaseOf', () => {
  it('leaves out sponsored products and picks two sizes', () => {
    expect(showcaseOf([card('1', false, [1280, 320, 640]), card('2', true, [320])])).toEqual([
      {
        id: '1',
        small: { url: 'https://cdn.test/320', width: 320 },
        large: { url: 'https://cdn.test/640', width: 640 },
      },
    ]);
  });
});
