import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as fixtures from '../src/fixtures/consumer-kit.js';
import * as barrel from '../src/index.js';

/**
 * The fixtures are demo data for Storybook. An app importing them would ship
 * "Kōya Izakaya" to production, so the barrier is tested rather than trusted to
 * a comment.
 */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('fixtures stay out of the public surface', () => {
  it('is not re-exported from the package barrel', () => {
    const leaked = Object.keys(fixtures).filter((name) => name in barrel);
    expect(leaked, 'fixtures must be reachable only through @jeiger/ui/fixtures').toStrictEqual([]);
  });

  it('is not reachable through the barrel by any import path', () => {
    // The barrel *documents* the exclusion in prose, so the assertion has to
    // look at the import and export statements rather than at the word.
    const source = readFileSync(join(packageRoot, 'src/index.ts'), 'utf8');
    const statements = [...source.matchAll(/^\s*(?:export|import)\b.*$/gm)].map(
      (match) => match[0],
    );
    expect(statements.filter((line) => line.includes('fixtures'))).toStrictEqual([]);
  });

  it('models money as integer minor units, like the rest of the system', () => {
    // CLAUDE.md forbids float money. A fixture that wrote `48` for $48 would
    // teach every consumer of this data the wrong shape.
    for (const product of fixtures.products) {
      expect(Number.isInteger(product.priceMinor), product.name).toBe(true);
      expect(product.currency).toMatch(/^[A-Z]{3}$/);
    }
  });

  it('carries the imported catalogue in full', () => {
    // The kit's masonry needs enough cards, and enough variety of aspect ratio,
    // for the layout to actually be masonry rather than a grid of equal tiles.
    expect(fixtures.products).toHaveLength(16);
    expect(new Set(fixtures.products.map((product) => product.aspect)).size).toBeGreaterThan(5);
    expect(fixtures.products.some((product) => product.featured)).toBe(true);
    expect(fixtures.products.some((product) => product.sponsored)).toBe(true);
  });
});
