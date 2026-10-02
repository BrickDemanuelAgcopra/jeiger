import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BusinessCard } from '../src/components/business-card.js';

const business = {
  id: 'b1',
  name: 'Brand Leeds',
  category: 'Café',
  snippet: 'matched words',
  sponsored: true,
};

describe('BusinessCard — an enterprise unit’s creative (q996)', () => {
  it('draws the creative in place of the snippet, with its partner', () => {
    render(
      <BusinessCard
        business={{
          ...business,
          promotion: {
            headline: 'Fresh at Leeds',
            body: 'Open late',
            coBrandLabel: 'With Corner Café',
            coBrandLogoUrl: 'https://cdn.test/logo-thumb.webp',
          },
        }}
        href="/biz/brand-leeds"
      />,
    );
    expect(screen.getByText('Fresh at Leeds')).toBeInTheDocument();
    expect(screen.getByText('Open late')).toBeInTheDocument();
    expect(screen.getByText('With Corner Café')).toBeInTheDocument();
    expect(screen.queryByText('matched words')).toBeNull();
    // q998 · decorative: the label beside it names the partner.
    const logo = document.querySelector('[data-slot="co-brand-logo"]');
    expect(logo).toHaveAttribute('src', 'https://cdn.test/logo-thumb.webp');
    expect(logo).toHaveAttribute('alt', '');
  });

  it('keeps the snippet for a card with no creative', () => {
    render(<BusinessCard business={business} href="/biz/brand-leeds" />);
    expect(screen.getByText('matched words')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="promotion"]')).toBeNull();
  });
});
