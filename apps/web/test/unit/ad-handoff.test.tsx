/**
 * q987 · a sponsored click's unit id, handed on by the listing's Website links
 * (`AdHandoff`; ADR-144 §5).
 *
 * - Arriving with `?jeiger_unit=<id>` records it for that listing and adds it
 *   to every `data-ad-handoff` link, keeping the link's own query.
 * - A later page of the same listing (a tab link drops the query) still hands
 *   it on; another listing's links never do.
 * - A malformed id is ignored, and a link added after the page opened gets the
 *   id at the click.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AdHandoff } from '@/components/ads/ad-handoff';

const UNIT = 'AbCdEfGhIjKlMnOpQrStUv';
const LISTING = 'cccccccc-0000-4000-8000-000000000001';
const OTHER = 'cccccccc-0000-4000-8000-000000000002';

function page(
  businessId: string,
  search: string,
  website = 'https://brand.example/stores?city=leeds',
) {
  window.history.replaceState(null, '', `/biz/x${search}`);
  return render(
    <>
      <AdHandoff businessId={businessId} />
      <a href={website} data-ad-handoff={businessId}>
        Website
      </a>
    </>,
  );
}

beforeEach(() => window.sessionStorage.clear());
afterEach(cleanup);

describe('AdHandoff', () => {
  it('hands the arriving unit id to the website, keeping its query', () => {
    page(LISTING, `?via=ad&jeiger_unit=${UNIT}`);
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      `https://brand.example/stores?city=leeds&jeiger_unit=${UNIT}`,
    );
  });

  it('remembers it on the listing’s other pages, and never for another listing', () => {
    page(LISTING, `?jeiger_unit=${UNIT}`);
    cleanup();
    page(LISTING, '');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      `https://brand.example/stores?city=leeds&jeiger_unit=${UNIT}`,
    );
    cleanup();
    page(OTHER, '');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      'https://brand.example/stores?city=leeds',
    );
  });

  it('ignores a malformed id', () => {
    page(LISTING, '?jeiger_unit=not-a-unit');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      'https://brand.example/stores?city=leeds',
    );
  });

  it('adds it at the click to a link drawn after the page opened', () => {
    window.history.replaceState(null, '', `/biz/x?jeiger_unit=${UNIT}`);
    const { rerender } = render(<AdHandoff businessId={LISTING} />);
    rerender(
      <>
        <AdHandoff businessId={LISTING} />
        <a href="https://brand.example" data-ad-handoff={LISTING}>
          Website
        </a>
      </>,
    );
    const link = screen.getByRole('link', { name: 'Website' });
    expect(link).toHaveAttribute('href', 'https://brand.example');
    fireEvent.click(link);
    expect(link).toHaveAttribute('href', `https://brand.example?jeiger_unit=${UNIT}`);
  });
});
