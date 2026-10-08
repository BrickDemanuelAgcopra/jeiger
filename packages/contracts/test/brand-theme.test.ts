/**
 * A brand's theme box (TASK-107f): read into exactly what its key's catalogue
 * schema accepts, a bad colour line named by number, and the stored value
 * shown in the box it is read back from — a property over every colour map.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BRAND_OPERATOR_SETTINGS,
  brandThemeTextOf,
  brandThemeValueOf,
  configKey,
} from '../src/index.js';

describe('brandThemeValueOf', () => {
  it('reads a name trimmed and refuses an empty or over-long one', () => {
    expect(brandThemeValueOf('site.name', '  Acme Dating ')).toEqual({
      ok: true,
      value: 'Acme Dating',
    });
    expect(brandThemeValueOf('site.name', '   ')).toEqual({
      ok: false,
      problem: { kind: 'refused' },
    });
    expect(brandThemeValueOf('site.name', 'x'.repeat(65)).ok).toBe(false);
  });

  it('reads an address, an empty box as null, and refuses what is not one', () => {
    for (const key of ['site.logo_url', 'site.favicon_url'] as const) {
      expect(brandThemeValueOf(key, ' https://cdn.example.com/a.png ')).toEqual({
        ok: true,
        value: 'https://cdn.example.com/a.png',
      });
      expect(brandThemeValueOf(key, '')).toEqual({ ok: true, value: null });
      expect(brandThemeValueOf(key, 'not a url')).toEqual({
        ok: false,
        problem: { kind: 'refused' },
      });
    }
  });

  it('reads colours a line each, prefix and case forgiven, and names a bad line', () => {
    expect(
      brandThemeValueOf('site.brand_colors', 'brand = #FF5A1F\n\n--jeiger-surface: #ffffff\n'),
    ).toEqual({ ok: true, value: { brand: '#ff5a1f', surface: '#ffffff' } });
    expect(brandThemeValueOf('site.brand_colors', '')).toEqual({ ok: true, value: {} });
    expect(brandThemeValueOf('site.brand_colors', 'brand = red')).toEqual({
      ok: false,
      problem: { kind: 'not_a_colour', line: 1, colour: 'red' },
    });
    expect(brandThemeValueOf('site.brand_colors', 'brand = #ffffff\nBrand Name = #000000')).toEqual(
      { ok: false, problem: { kind: 'line_shape', line: 2 } },
    );
    expect(brandThemeValueOf('site.brand_colors', 'no separator')).toEqual({
      ok: false,
      problem: { kind: 'line_shape', line: 1 },
    });
    expect(brandThemeValueOf('site.brand_colors', 'brand=#ffffff\nbrand=#000000')).toEqual({
      ok: false,
      problem: { kind: 'token_twice', line: 2, token: 'brand' },
    });
  });

  it('accepts nothing its key’s catalogue schema refuses', () => {
    const texts = ['Acme', '', ' ', 'https://x.example.com/l.svg', 'ftp:/nope', 'brand = #123456'];
    for (const key of BRAND_OPERATOR_SETTINGS) {
      for (const text of texts) {
        const read = brandThemeValueOf(key, text);
        if (read.ok) expect(configKey(key)!.schema.safeParse(read.value).success).toBe(true);
      }
    }
  });
});

describe('brandThemeTextOf', () => {
  it('shows nothing for no value, and a string as itself', () => {
    expect(brandThemeTextOf('site.logo_url', null)).toBe('');
    expect(brandThemeTextOf('site.logo_url', undefined)).toBe('');
    expect(brandThemeTextOf('site.name', 'JEIGER')).toBe('JEIGER');
    expect(brandThemeTextOf('site.brand_colors', {})).toBe('');
    expect(brandThemeTextOf('site.brand_colors', 'not a map')).toBe('');
  });

  it('round-trips every colour map through its box', () => {
    const token = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,15}$/u);
    const colour = fc.stringMatching(/^#[0-9a-f]{6}$/u);
    fc.assert(
      fc.property(fc.dictionary(token, colour, { maxKeys: 8 }), (colours) => {
        const read = brandThemeValueOf(
          'site.brand_colors',
          brandThemeTextOf('site.brand_colors', colours),
        );
        expect(read).toEqual({ ok: true, value: colours });
      }),
    );
  });
});
