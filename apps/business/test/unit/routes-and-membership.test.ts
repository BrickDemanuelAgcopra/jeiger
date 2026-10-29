/**
 * The URL scheme and the membership model — the two things every screen in this
 * app is built on.
 *
 * `safeReturnTo` is the security one: `?next=` comes from `proxy.ts` and is
 * followed after a sign-in, which is the classic open-redirect hop.
 */

import { describe, expect, it } from 'vitest';
import type { MyBusiness } from '@jeiger/contracts';

import {
  AFTER_SIGN_IN,
  businessPath,
  isAuthPath,
  isPublicPath,
  isUnguarded,
  safeReturnTo,
} from '@/lib/routes';
import { badgeKeysOf, can, membershipOf, placeLabel } from '@/lib/membership';
import { CancelFormSchema, formatMoney } from '@/lib/billing-form';
import { BUSINESS_ROLE_KEYS, TeamGrantSchema, roleOption } from '@/lib/team-form';

const BUSINESS = '44444444-2222-4333-8444-555555555555';

function membership(overrides: Partial<MyBusiness> = {}): MyBusiness {
  return {
    id: BUSINESS,
    slug: 'joes-bakery',
    name: "Joe's Bakery",
    status: 'published',
    locality: 'Shoreditch',
    region: 'London',
    country: 'GB',
    venueCapable: false,
    claimedAt: '2026-01-01T00:00:00.000Z',
    verifiedAt: null,
    licenseVerifiedAt: null,
    roles: ['business.manager'],
    permissions: ['permission.business.edit'],
    isOwner: false,
    ...overrides,
  };
}

describe('businessPath', () => {
  it('states the URL shape once', () => {
    expect(businessPath(BUSINESS)).toBe(`/b/${BUSINESS}`);
    expect(businessPath(BUSINESS, 'products')).toBe(`/b/${BUSINESS}/products`);
    // A caller that passed a leading slash gets the same path rather than `//`.
    expect(businessPath(BUSINESS, '/products')).toBe(`/b/${BUSINESS}/products`);
  });

  it('encodes the id, so a malformed one cannot escape the segment', () => {
    expect(businessPath('a/b')).toBe('/b/a%2Fb');
  });
});

describe('safeReturnTo', () => {
  it('keeps an internal path', () => {
    expect(safeReturnTo(`/b/${BUSINESS}/products`)).toBe(`/b/${BUSINESS}/products`);
  });

  it('refuses an absolute URL', () => {
    expect(safeReturnTo('https://evil.example')).toBe(AFTER_SIGN_IN);
  });

  it('refuses a scheme-relative URL, which is a different origin despite the slash', () => {
    expect(safeReturnTo('//evil.example')).toBe(AFTER_SIGN_IN);
  });

  it('refuses a backslash, which some agents normalise to a slash', () => {
    expect(safeReturnTo('/\\evil.example')).toBe(AFTER_SIGN_IN);
  });

  it('falls back for nothing at all', () => {
    expect(safeReturnTo(undefined)).toBe(AFTER_SIGN_IN);
    expect(safeReturnTo(null)).toBe(AFTER_SIGN_IN);
  });
});

describe('the proxy path predicates', () => {
  it('leaves the BFF routes and Next assets alone', () => {
    expect(isUnguarded('/api/media')).toBe(true);
    expect(isUnguarded('/_next/static/x.js')).toBe(true);
    expect(isUnguarded(`/b/${BUSINESS}`)).toBe(false);
  });

  it('treats only sign-in and sign-up as reachable without a session', () => {
    expect(isPublicPath('/login')).toBe(true);
    // TASK-198: creating an account cannot need one.
    expect(isPublicPath('/signup')).toBe(true);
    expect(isPublicPath('/start')).toBe(false);
    expect(isPublicPath(`/b/${BUSINESS}`)).toBe(false);
  });

  it('does not treat a path that merely starts with the same letters as sign-in', () => {
    // `/loginsomething` is not under `/login`.
    expect(isAuthPath('/login')).toBe(true);
    expect(isAuthPath('/login/mfa')).toBe(true);
    expect(isAuthPath('/loginsomething')).toBe(false);
    expect(isAuthPath('/signup')).toBe(true);
    expect(isAuthPath('/signupsomething')).toBe(false);
  });
});

describe('membership', () => {
  it('answers a permission held at this listing', () => {
    expect(can(membership(), 'permission.business.edit')).toBe(true);
    expect(can(membership(), 'permission.billing.manage')).toBe(false);
  });

  it('answers false for no membership at all', () => {
    expect(can(undefined, 'permission.business.edit')).toBe(false);
  });

  it('finds one listing among several', () => {
    const other = membership({ id: '55555555-2222-4333-8444-555555555555' });
    expect(membershipOf([other, membership()], BUSINESS)?.id).toBe(BUSINESS);
    expect(membershipOf([other], BUSINESS)).toBeUndefined();
  });

  it('renders a place without "undefined, undefined" for an unfilled address', () => {
    expect(placeLabel(membership())).toBe('Shoreditch, London');
    expect(placeLabel(membership({ locality: null, region: null }))).toBe('');
    expect(placeLabel(membership({ locality: null }))).toBe('London');
  });

  it('derives badges from the timestamps, so one cannot be out of date', () => {
    expect(badgeKeysOf(membership())).toEqual(['claimed']);
    expect(
      badgeKeysOf(membership({ verifiedAt: '2026-01-01T00:00:00.000Z', venueCapable: true })),
    ).toEqual(['claimed', 'verified', 'venue']);
    expect(badgeKeysOf(membership({ claimedAt: null }))).toEqual([]);
  });
});

describe('the cancellation form', () => {
  it('requires a comment when the reason is "other"', () => {
    // A year of "other" with no comment is a year of unusable churn data.
    expect(CancelFormSchema.safeParse({ reason: 'other', comment: null }).success).toBe(false);
    expect(CancelFormSchema.safeParse({ reason: 'other', comment: 'Moved.' }).success).toBe(true);
  });

  it('accepts a listed reason with no comment', () => {
    expect(CancelFormSchema.safeParse({ reason: 'too_expensive', comment: null }).success).toBe(
      true,
    );
  });

  it('refuses a reason nobody catalogued', () => {
    expect(CancelFormSchema.safeParse({ reason: 'because', comment: null }).success).toBe(false);
  });
});

describe('formatMoney', () => {
  it('divides by 100 at the edge of rendering and nowhere else', () => {
    expect(formatMoney(1250, 'GBP', 'en-GB')).toContain('12.50');
  });

  it('lets the locale place the symbol', () => {
    // `1 234,00 €` and `€1,234.00` are the same amount; the position is a
    // property of the locale rather than of the currency.
    const british = formatMoney(123_400, 'EUR', 'en-GB');
    const spanish = formatMoney(123_400, 'EUR', 'es-ES');
    expect(british).not.toBe(spanish);
  });
});

describe('the team form', () => {
  it('offers exactly the eight business roles, from the catalogue', () => {
    expect(BUSINESS_ROLE_KEYS).toHaveLength(8);
    expect(BUSINESS_ROLE_KEYS).toContain('business.owner');
    expect(BUSINESS_ROLE_KEYS).toContain('business.billing_only');
    // Not an internal or an organizer role.
    expect(BUSINESS_ROLE_KEYS).not.toContain('super_admin');
    expect(BUSINESS_ROLE_KEYS.some((key) => key.startsWith('group.'))).toBe(false);
  });

  it('carries the catalogue’s own description, so the picker explains itself', () => {
    expect(roleOption('business.billing_only')?.label).toBe('Billing Only');
    expect(roleOption('business.billing_only')?.description).toContain('invoices');
    expect(roleOption('not.a.role')).toBeUndefined();
  });

  it('refuses a role that is not a business one', () => {
    const grant = { userId: '11111111-1111-4111-8111-111111111111', role: 'super_admin' };
    expect(TeamGrantSchema.safeParse(grant).success).toBe(false);
  });

  it('refuses something that is not an account id', () => {
    expect(
      TeamGrantSchema.safeParse({ userId: 'someone@example.test', role: 'business.manager' })
        .success,
    ).toBe(false);
  });

  it('accepts the three §38 columns alongside the role', () => {
    const parsed = TeamGrantSchema.safeParse({
      userId: '11111111-1111-4111-8111-111111111111',
      role: 'business.manager',
      jobTitle: 'Head of Bookings',
      locationIds: [],
      modules: ['inbox', 'products'],
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a module nobody catalogued', () => {
    expect(
      TeamGrantSchema.safeParse({
        userId: '11111111-1111-4111-8111-111111111111',
        role: 'business.manager',
        modules: ['everything'],
      }).success,
    ).toBe(false);
  });
});
