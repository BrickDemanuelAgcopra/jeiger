/**
 * The brand page's point and distances (TASK-336 · `ADS-5`).
 */

import { describe, expect, it } from 'vitest';

import { kilometresOf, originOf } from '@/lib/organization-page';
import { isPublicPath } from '@/lib/routes';

describe('the point in the address', () => {
  it('is a pair of numbers on the globe, or nothing', () => {
    expect(originOf('40.713', '-74.006')).toEqual({ latitude: 40.713, longitude: -74.006 });
    for (const [lat, lon] of [
      [undefined, '1'],
      ['1', undefined],
      ['', ''],
      ['north', '1'],
      ['91', '0'],
      ['0', '181'],
      [['1', '2'], '0'],
    ] as const) {
      expect(originOf(lat as never, lon as never)).toBeNull();
    }
  });
});

describe('a distance', () => {
  it('is to one decimal under ten kilometres and whole above', () => {
    expect(kilometresOf(450)).toBe(0.5);
    expect(kilometresOf(9_940)).toBe(9.9);
    expect(kilometresOf(12_400)).toBe(12);
  });
});

describe('the page', () => {
  it('is open to a signed-out visitor, and only at a brand’s own address', () => {
    expect(isPublicPath('/brands/10c10c10-0000-4000-8000-000000000001')).toBe(true);
    expect(isPublicPath('/brands')).toBe(false);
    expect(isPublicPath('/brands/10c10c10-0000-4000-8000-000000000001/edit')).toBe(false);
  });
});
