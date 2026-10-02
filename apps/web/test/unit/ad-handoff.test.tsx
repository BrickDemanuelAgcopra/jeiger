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
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';

vi.mock('@/actions/counter-code.actions', () => ({ counterCodeAction: vi.fn() }));
const { counterCodeAction } = await import('@/actions/counter-code.actions');
const { CounterCode } = await import('@/components/ads/counter-code');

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

/* TASK-101p (q987) · the code a sponsored visitor shows at the till. */
describe('CounterCode', () => {
  const panel = (businessId: string, search: string) => {
    window.history.replaceState(null, '', `/biz/x${search}`);
    return render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="Europe/London">
        <CounterCode businessId={businessId} csrf="token" />
      </NextIntlClientProvider>,
    );
  };

  it('draws nothing on a listing this tab did not reach from a sponsored link', () => {
    panel(LISTING, '');
    expect(screen.queryByTestId('counter-code')).toBeNull();
  });

  it('asks for the remembered unit’s code on press and shows it grouped for a till', async () => {
    vi.mocked(counterCodeAction).mockResolvedValue({
      ok: true,
      data: { code: 'ABCD2345', expiresAt: '2026-11-11T12:00:05.000Z' },
    });
    panel(LISTING, `?jeiger_unit=${UNIT}`);
    // Not minted on arrival: only a press asks.
    expect(counterCodeAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Show my code' }));

    expect(await screen.findByTestId('counter-code-value')).toHaveTextContent('ABCD-2345');
    const form = vi.mocked(counterCodeAction).mock.calls[0]?.[1];
    expect(form?.get('unitId')).toBe(UNIT);
    expect(form?.get('_csrf')).toBe('token');
    expect(screen.getByText(/Valid until/u)).toBeInTheDocument();
  });

  it('says the offer has ended when the API no longer knows the unit', async () => {
    vi.mocked(counterCodeAction).mockResolvedValue({
      ok: false,
      message: 'This offer has ended for this visit.',
      fieldErrors: [],
      code: 'unknown_unit',
    });
    panel(OTHER, `?jeiger_unit=${UNIT}`);
    fireEvent.click(screen.getByRole('button', { name: 'Show my code' }));
    expect(await screen.findByText('This offer has ended for this visit.')).toBeInTheDocument();
    expect(screen.queryByTestId('counter-code-value')).toBeNull();
  });
});
