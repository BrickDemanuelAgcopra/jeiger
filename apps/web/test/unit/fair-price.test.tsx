/**
 * TASK-106o · `MON-3` · PRD §12 q1101 — the Certified Partner badge and the
 * fair-price estimate on the listing page.
 *
 * - The header reads `certified` as each program's own label, and keeps the
 *   generic word for a response without the programs.
 * - The estimate draws each range in its own currency, a single figure where
 *   low and high agree, says it is a guide and not a quote, and links to
 *   Request Quote only when the page was given somewhere to send the visitor.
 * - Both languages carry every string the section draws.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FairPriceEstimates } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import type { ApiBusiness } from '@/lib/server/business';

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
  getLocale: async () => 'en-US',
}));

const { FairPrice } = await import('@/components/business/fair-price');
const { BusinessHeader } = await import('@/components/business/business-header');

const PROGRAM = '11111111-1111-4111-8111-111111111111';

afterEach(cleanup);

function estimates(overrides: Partial<FairPriceEstimates> = {}): FairPriceEstimates {
  return {
    programId: PROGRAM,
    categoryId: '22222222-2222-4222-8222-222222222222',
    name: 'Certified Plumbing',
    badgeLabel: 'Certified Plumber',
    region: 'US',
    estimates: [
      {
        key: 'drain',
        label: 'Unclog a drain',
        currency: 'USD',
        lowMinor: 12_000,
        highMinor: 25_000,
      },
      { key: 'callout', label: 'Call-out fee', currency: 'USD', lowMinor: 8_000, highMinor: 8_000 },
    ],
    ...overrides,
  };
}

function listing(overrides: Partial<ApiBusiness> = {}): ApiBusiness {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    slug: 'pipes',
    upgrades: { branding: false, highlights: false, verifiedLicense: false, portfolio: false },
    logoMediaId: null,
    cta: null,
    slideshowMediaIds: [],
    name: 'Pipes & Co',
    description: null,
    specialties: [],
    history: null,
    address: null,
    coordinates: null,
    locationId: null,
    phone: null,
    website: null,
    priceLevel: null,
    yearsInBusiness: null,
    categoryIds: [],
    primaryCategoryId: null,
    attributes: [],
    highlights: [],
    venueCapable: false,
    venueCapacity: null,
    venueBookable: false,
    status: 'published',
    claimedAt: null,
    verifiedAt: null,
    licenseVerifiedAt: null,
    badges: ['claimed', 'certified'],
    certifiedPrograms: [{ programId: PROGRAM, badgeLabel: 'Certified Plumber' }],
    region: null,
    openState: null,
    timezone: null,
    digest: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('the certified badge in the header', () => {
  it('shows the program’s own label in place of the generic word', async () => {
    render(
      await BusinessHeader({
        business: listing(),
        rating: null,
        reviewCount: 0,
        categoryNames: [],
      }),
    );
    expect(screen.getByText('Certified Plumber')).toBeTruthy();
    expect(screen.queryByText('Certified partner')).toBeNull();
    expect(screen.getByText('Claimed')).toBeTruthy();
  });

  it('keeps the generic word when the response names no program', async () => {
    render(
      await BusinessHeader({
        business: listing({ certifiedPrograms: [] }),
        rating: null,
        reviewCount: 0,
        categoryNames: [],
      }),
    );
    expect(screen.getByText('Certified partner')).toBeTruthy();
  });

  it('says the rating as a sentence, the template filled by the stars and not by next-intl', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(
        await BusinessHeader({
          business: listing(),
          rating: 4.5,
          reviewCount: 12,
          categoryNames: [],
        }),
      );
      expect(screen.getByText('4.5 out of 5')).toBeTruthy();
      // `t('ratingLabel')` without values was a FORMATTING_ERROR on every render.
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});

describe('the fair-price estimate', () => {
  it('draws each range in its currency, a single figure where the ends agree', async () => {
    render((await FairPrice({ programs: [estimates()], quoteHref: '/biz/pipes/quote' }))!);

    const section = screen.getByRole('region', { name: 'Fair-price estimate' });
    expect(within(section).getByRole('heading', { name: 'Certified Plumbing' })).toBeTruthy();
    expect(within(section).getByText('Unclog a drain')).toBeTruthy();
    expect(within(section).getByText('$120.00 – $250.00')).toBeTruthy();
    expect(within(section).getByText('$80.00')).toBeTruthy();
    // A guide, never a quote — the business sets its own price.
    expect(within(section).getByText(/not a quote/u)).toBeTruthy();
    expect(
      within(section).getByRole('link', { name: 'Request a quote' }).getAttribute('href'),
    ).toBe('/biz/pipes/quote');
  });

  it('offers no quote link when the page has nowhere to send the visitor', async () => {
    render((await FairPrice({ programs: [estimates()] }))!);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('draws nothing without a program that has ranges', async () => {
    expect(await FairPrice({ programs: [] })).toBeNull();
  });

  it('has every string in both languages', () => {
    const keys = Object.keys(en.business.fairPrice).sort();
    expect(Object.keys(es.business.fairPrice).sort()).toEqual(keys);
    for (const key of keys) {
      expect((es.business.fairPrice as Record<string, string>)[key]?.length).toBeGreaterThan(0);
    }
  });
});
