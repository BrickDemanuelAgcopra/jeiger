/**
 * The storefront's mark in the header (TASK-107g · `MON-4`): a brand's logo
 * from the CDN, else its name in the wordmark's type, else JEIGER's own — and
 * the link home named after the storefront in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { CORE_STOREFRONT, type Storefront } from '@/lib/brand-view';

const state = vi.hoisted(() => ({
  shop: undefined as unknown as Storefront,
  locale: 'en' as 'en' | 'es',
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: state.locale,
      messages: state.locale === 'en' ? en : es,
      namespace: namespace as never,
    }),
}));
vi.mock('@/lib/server/brand', () => ({ storefront: async () => state.shop }));
vi.mock('@/lib/server/env', () => ({
  publicEnv: () => ({ cdnUrl: 'http://127.0.0.1:9000/media-public' }),
}));

const { BrandHomeLink } = await import('@/components/brand/brand-home-link');

afterEach(cleanup);

const NORTHWIND: Storefront = {
  brand: { slug: 'northwind', name: 'Northwind' },
  siteName: 'Northwind Market',
  logoUrl: null,
  faviconUrl: null,
  colors: {},
};

async function draw(shop: Storefront, locale: 'en' | 'es' = 'en'): Promise<HTMLElement> {
  state.shop = shop;
  state.locale = locale;
  render(await BrandHomeLink());
  return screen.getByTestId('brand-home');
}

describe('BrandHomeLink', () => {
  it('draws JEIGER on the core, linking home', async () => {
    const link = await draw(CORE_STOREFRONT);
    expect(link).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'JEIGER home' })).toBe(link);
    // TASK-231: the handwritten logo, its name visually hidden.
    expect(link).toHaveTextContent(/^JEIGER$/u);
    expect(link.querySelector('[data-slot="jeiger-logo"]')).not.toBeNull();
    expect(screen.queryByTestId('brand-logo')).toBeNull();
  });

  it('draws a brand without a logo as its site name, the tile its first letter', async () => {
    const link = await draw(NORTHWIND);
    expect(screen.getByRole('link', { name: 'Northwind Market home' })).toBe(link);
    expect(link).toHaveTextContent('NNorthwind Market');
    expect(link).not.toHaveTextContent('JEIGER');
  });

  it('draws a logo on the CDN origin, decorative inside the named link', async () => {
    const logoUrl = 'http://127.0.0.1:9000/media-public/brands/northwind/logo.svg';
    await draw({ ...NORTHWIND, logoUrl });
    const logo = screen.getByTestId('brand-logo');
    expect(logo).toHaveAttribute('src', logoUrl);
    expect(logo).toHaveAttribute('alt', '');
    expect(screen.getByRole('link', { name: 'Northwind Market home' })).toContainElement(logo);
  });

  it('draws the name instead of a logo off the CDN origin', async () => {
    await draw({ ...NORTHWIND, logoUrl: 'https://elsewhere.example/logo.svg' });
    expect(screen.queryByTestId('brand-logo')).toBeNull();
    expect(screen.getByTestId('brand-home')).toHaveTextContent('Northwind Market');
  });

  it('names the link in Spanish too', async () => {
    await draw(NORTHWIND, 'es');
    expect(screen.getByRole('link', { name: 'Inicio de Northwind Market' })).toBeInTheDocument();
  });
});
