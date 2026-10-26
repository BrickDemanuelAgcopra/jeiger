/**
 * TASK-180 · the product page's action bar carries the card's structure (`HOME-3`,
 * `HOME-8`, PRD §12 q1290): one **Create Event** button whose menu holds **Create
 * Meetup Event** and **Set Up a Date**, in English and Spanish. The gates are
 * unchanged — `hide` draws no entry (and no button when both hide), `upgrade`
 * marks the entry, signed in only.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

/** Open the Create Event menu from the keyboard, as Radix expects in jsdom. */
function openCreateEvent(name: string | RegExp = 'Create Event'): void {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
}

describe('ProductActions Create Event menu (q1290)', () => {
  it('is one Create Event button holding Create Meetup Event and Set Up a Date', () => {
    draw({ 'create-meetup-event': 'allow', 'create-date-event': 'allow' });
    expect(screen.queryByRole('button', { name: /Set Up a Date|Create Meetup/u })).toBeNull();

    openCreateEvent();
    expect(screen.getByRole('menuitem', { name: 'Create Meetup Event' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Set Up a Date' })).toBeInTheDocument();
  });

  it('names them in Spanish too', () => {
    draw({ 'create-meetup-event': 'allow', 'create-date-event': 'allow' }, 'es');
    openCreateEvent('Crear evento');
    expect(screen.getByRole('menuitem', { name: 'Crear evento Meetup' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Organizar una cita' })).toBeInTheDocument();
  });

  it('draws no button when both children hide', () => {
    draw({ 'create-meetup-event': 'hide', 'create-date-event': 'hide' });
    expect(screen.queryByRole('button', { name: /Create Event/u })).toBeNull();
  });

  it('draws nothing for a hidden child, and marks an upgrade only when signed in', () => {
    draw({ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' }, 'en', false);
    openCreateEvent();
    expect(screen.queryByRole('menuitem', { name: /Set Up a Date/u })).toBeNull();
    // Signed out, no mark: the press goes to sign-in, which says it (TASK-144a).
    expect(screen.getByRole('menuitem', { name: /^Create Meetup Event/u })).toHaveTextContent(
      /^Create Meetup Event$/u,
    );
    cleanup();

    draw({ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' }, 'en', true);
    openCreateEvent();
    expect(screen.getByRole('menuitem', { name: /^Create Meetup Event/u })).toHaveTextContent(
      en.feed.upgradeLabel,
    );
  });
});
