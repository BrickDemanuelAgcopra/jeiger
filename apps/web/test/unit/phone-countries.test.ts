/**
 * TASK-133 · `EVT-6`, PRD §12 q1236 — the phone box's country picker.
 *
 * The list is every country `libphonenumber-js` reads, named in the viewer's
 * language with its calling code; the default is the viewer's region from
 * `x-jeiger-country`, and nothing — never a guess — when the header is absent
 * or names a country the library does not know.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const inbound = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => inbound.get(name) ?? null }),
}));

const { phoneCountryOptions, viewerPhoneCountry } = await import('@/lib/server/phone-countries');

beforeEach(() => inbound.clear());

describe('phoneCountryOptions', () => {
  it('names each country for the viewer, with its calling code, sorted by that name', () => {
    const english = phoneCountryOptions('en');
    expect(english).toContainEqual({ value: 'PH', label: 'Philippines (+63)' });
    expect(english).toContainEqual({ value: 'GB', label: 'United Kingdom (+44)' });
    const labels = english.map((option) => option.label);
    expect(labels).toEqual(labels.toSorted((a, b) => a.localeCompare(b, 'en')));

    expect(phoneCountryOptions('es')).toContainEqual({ value: 'PH', label: 'Filipinas (+63)' });
  });
});

describe('viewerPhoneCountry', () => {
  it('is the region the ingress names', async () => {
    inbound.set('x-jeiger-country', 'ph');
    expect(await viewerPhoneCountry()).toBe('PH');
  });

  it('is nothing when the region is absent or unknown to the library', async () => {
    expect(await viewerPhoneCountry()).toBeUndefined();
    inbound.set('x-jeiger-country', 'ZZ');
    expect(await viewerPhoneCountry()).toBeUndefined();
  });
});
