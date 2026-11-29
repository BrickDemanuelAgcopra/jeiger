/**
 * The launch catalogue and its photo prompts are one list (TASK-117a).
 *
 * `docs/launch-catalogue/photo-prompts.md` is what the owner generated the
 * photos from, and the seed finds each photo by the file name written there.
 * A product renamed in one file and not the other is a card with no picture,
 * which the masonry drops silently, so this reads the document and compares.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  LAUNCH_CATEGORIES,
  LAUNCH_MERCHANTS,
  MERCHANT_PHOTOS,
  merchantPhotoPath,
  productPhotoPath,
  launchMerchantsNamed,
} from '../../src/infra/launch-catalogue/launch-catalogue.data.js';

const DOC = fileURLToPath(
  new URL('../../../../docs/launch-catalogue/photo-prompts.md', import.meta.url),
);

interface DocRow {
  readonly path: string;
  readonly ratio: string;
  readonly price: string | null;
}

/** Every photo row: `| \`file.png\` | ratio | [price |] prompt |`. */
function docRows(): DocRow[] {
  const rows: DocRow[] = [];
  let folder = '';
  for (const line of readFileSync(DOC, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('## Business photos')) folder = 'businesses';
    if (line.startsWith('## Product photos')) folder = 'products';
    const cells = line.split('|').map((cell) => cell.trim());
    const file = /^`([a-z0-9-]+--[a-z0-9-]+)\.png`$/.exec(cells[1] ?? '')?.[1];
    if (file === undefined) continue;
    rows.push({
      path: `${folder}/${file}`,
      ratio: cells[2] ?? '',
      price: folder === 'products' ? (cells[3] ?? null) : null,
    });
  }
  return rows;
}

function byPath(a: DocRow, b: DocRow): number {
  return a.path.localeCompare(b.path);
}

function usd(minor: number): string {
  return `$${(minor / 100).toFixed(2)}`;
}

describe('the launch catalogue', () => {
  it('names exactly the photos the prompts document asks for, with the same ratios and prices', () => {
    const expected: DocRow[] = LAUNCH_MERCHANTS.flatMap((merchant) => [
      ...MERCHANT_PHOTOS.map((photo) => ({
        path: merchantPhotoPath(merchant, photo),
        ratio: photo === 'storefront' ? '3:2' : '4:3',
        price: null,
      })),
      ...merchant.products.map((product) => ({
        path: productPhotoPath(merchant, product),
        ratio: product.ratio,
        price: usd(product.priceMinor),
      })),
    ]);

    expect(docRows().toSorted(byPath)).toEqual(expected.toSorted(byPath));
    expect(expected).toHaveLength(75);
  });

  it('files every merchant under a subcategory that exists', () => {
    for (const merchant of LAUNCH_MERCHANTS) {
      expect(Object.keys(LAUNCH_CATEGORIES[merchant.category].subcategories)).toContain(
        merchant.subcategory,
      );
    }
  });

  it('keeps slugs unique, prices whole positive cents, and hours well formed', () => {
    const slugs = LAUNCH_MERCHANTS.map((merchant) => merchant.slug);
    expect(new Set(slugs).size).toBe(slugs.length);

    for (const merchant of LAUNCH_MERCHANTS) {
      const productSlugs = merchant.products.map((product) => product.slug);
      expect(new Set(productSlugs).size).toBe(productSlugs.length);
      for (const product of merchant.products) {
        expect(Number.isInteger(product.priceMinor) && product.priceMinor > 0).toBe(true);
      }
      for (const opening of merchant.hours) {
        expect(opening.opens).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
        expect(opening.closes).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
        expect(opening.opens < opening.closes).toBe(true);
      }
    }
  });

  it('narrows a run to the merchants --only names, and refuses a name it does not know', () => {
    expect(launchMerchantsNamed(undefined)).toBe(LAUNCH_MERCHANTS);
    expect(
      launchMerchantsNamed(' dinkwell-pickleball , skyhollow-rooftop ').map((m) => m.slug),
    ).toEqual(['skyhollow-rooftop', 'dinkwell-pickleball']);
    expect(() => launchMerchantsNamed('dinkwell-pickleball,nowhere')).toThrow(/nowhere/);
    expect(() => launchMerchantsNamed(',')).toThrow();
  });

  it('places every merchant inside New York City', () => {
    for (const { point } of LAUNCH_MERCHANTS) {
      expect(point.latitude).toBeGreaterThan(40.49);
      expect(point.latitude).toBeLessThan(40.92);
      expect(point.longitude).toBeGreaterThan(-74.26);
      expect(point.longitude).toBeLessThan(-73.7);
    }
  });
});
