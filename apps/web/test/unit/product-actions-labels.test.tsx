/**
 * TASK-153 · the product page's action bar names its two event buttons as the
 * card does (`HOME-3`, `HOME-8`, PRD §12 q1250): **Create Meetup** and **Set Up
 * a Date**, in English and Spanish. The gate is unchanged — `hide` draws no
 * button, `upgrade` draws it marked.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductCardAvailability } from '@jeiger/ui';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/product.actions', () => ({
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(async () => []),
  recordProductAction: vi.fn(),
}));

const { ProductActions } = await import('@/components/products/product-actions');

afterEach(cleanup);

function draw(
  availability: ProductCardAvailability,
  locale: 'en' | 'es' = 'en',
  signedIn = true,
): void {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es}>
      <ProductActions
        csrf="csrf"
        signedIn={signedIn}
        productId="6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b"
        productName="Cedar hand plane"
        availability={availability}
        share={{ url: 'https://jeiger.test/p', appUrl: 'jeiger://p' }}
        visitUrl={null}
        signInHref="/sign-in"
      />
    </NextIntlClientProvider>,
  );
}

describe('ProductActions event buttons (q1250)', () => {
  it('names them Create Meetup and Set Up a Date', () => {
    draw({ 'create-meetup-event': 'allow', 'create-date-event': 'allow' });
    expect(screen.getByRole('button', { name: 'Create Meetup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set Up a Date' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Meetup Event|Date Event/u })).toBeNull();
  });

  it('names them in Spanish too', () => {
    draw({ 'create-meetup-event': 'allow', 'create-date-event': 'allow' }, 'es');
    expect(screen.getByRole('button', { name: 'Crear Meetup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Organizar una cita' })).toBeInTheDocument();
  });

  it('draws nothing for a hidden gate, and marks an upgrade only when signed in', () => {
    draw({ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' }, 'en', false);
    expect(screen.queryByRole('button', { name: /Set Up a Date/u })).toBeNull();
    // Signed out, no mark: the press goes to sign-in, which says it (TASK-144a).
    expect(screen.getByRole('button', { name: /^Create Meetup/u })).toHaveTextContent(
      /^Create Meetup$/u,
    );
    cleanup();

    draw({ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' }, 'en', true);
    expect(screen.getByRole('button', { name: /^Create Meetup/u })).toHaveTextContent(
      en.feed.upgradeLabel,
    );
  });
});
