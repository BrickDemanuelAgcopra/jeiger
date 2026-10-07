/**
 * Data Licensing's actions and forms (TASK-106m · `MON-3`): what each action
 * sends and where it lands, that a refusal names its box in a sentence before
 * any request, that a price is read in its own currency's exponent, that a
 * reasonless 503 says nothing was stored, and that the dataset form offers
 * only the chosen source's columns — keeping a saved one the source dropped.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import type { AdminDataset, DatasetSource } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/data-licensing.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { DatasetForm } = await import('@/components/data-licensing/forms');

const DATASET_ID = '22222222-2222-4222-8222-222222222222';
const LICENCE_ID = '33333333-3333-4333-8333-333333333333';
const BASE = '/monetization/data-licensing';

const REVIEWS: DatasetSource = {
  key: 'content.reviews',
  title: 'Review ratings',
  description: 'Ratings.',
  subject: 'the author of a review',
  columns: [
    { name: 'reviewed', role: 'dimension', description: 'kind' },
    { name: 'month', role: 'dimension', description: 'month' },
    { name: 'reviews', role: 'measure', description: 'count' },
  ],
};
const EVENTS: DatasetSource = {
  key: 'events.attendance',
  title: 'Attendance',
  description: 'Attendance.',
  subject: 'an attendee',
  columns: [
    { name: 'weekday', role: 'dimension', description: 'day' },
    { name: 'attendees', role: 'measure', description: 'count' },
  ],
};

const DRAFT: AdminDataset = {
  id: DATASET_ID,
  key: 'review-ratings',
  title: 'Review ratings',
  description: 'By kind and month.',
  status: 'draft',
  columns: [],
  k: 10,
  publishedAt: null,
  source: 'content.reviews',
  // `rating` was offered once and is no longer: kept ticked, never dropped.
  dimensions: ['reviewed', 'rating'],
  measures: ['reviews'],
  createdBy: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  retiredAt: null,
};

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const entry of value) data.append(name, entry);
  }
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
});

describe('datasets', () => {
  it('creates a draft from the ticked columns, then opens it', async () => {
    apiFetch.mockResolvedValue(DRAFT);
    await expect(
      actions.createDatasetAction(
        undefined,
        form({
          key: 'review-ratings',
          title: ' Review ratings ',
          description: 'By kind and month.',
          source: 'content.reviews',
          dimensions: ['reviewed', 'month'],
          measures: ['reviews'],
          k: '10',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/datasets/${DATASET_ID}?done=created`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.finance.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/datasets',
        body: {
          key: 'review-ratings',
          title: 'Review ratings',
          description: 'By kind and month.',
          source: 'content.reviews',
          dimensions: ['reviewed', 'month'],
          measures: ['reviews'],
          k: 10,
        },
      }),
    );
  });

  it('names a bad key, no dimension and a k below the floor, and sends nothing', async () => {
    const result = await actions.createDatasetAction(
      undefined,
      form({ key: 'Bad Key', title: 'T', description: 'D', source: 'content.reviews', k: '1' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const byPath = Object.fromEntries(
      result.fieldErrors.map((error) => [error.path, error.message]),
    );
    expect(byPath).toMatchObject({
      key: 'Lower-case letters, digits and dashes, 3 to 64, a letter first — e.g. review-ratings.',
      dimensions: 'Tick at least one dimension of the source.',
      k: 'A whole number from 2 to 1 000.',
    });
  });

  it('rewrites a draft in place', async () => {
    const result = await actions.updateDatasetAction(
      undefined,
      form({
        datasetId: DATASET_ID,
        key: 'review-ratings',
        title: 'Renamed',
        description: 'By kind and month.',
        source: 'content.reviews',
        dimensions: ['reviewed'],
        k: '12',
      }),
    );
    expect(result).toEqual({ ok: true, data: { id: DATASET_ID } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'PUT', path: `/admin/datasets/${DATASET_ID}` }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('publishes and lands on its outcome', async () => {
    await expect(
      actions.transitionDatasetAction(
        undefined,
        form({ datasetId: DATASET_ID, action: 'publish' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/datasets/${DATASET_ID}?done=published`);
  });

  it('offers the chosen source’s columns, and keeps a saved one the source dropped', () => {
    render(<DatasetForm dataset={DRAFT} sources={[REVIEWS, EVENTS]} csrfField={null} />);
    const boxes = () =>
      screen
        .getAllByRole('checkbox')
        .map((box) => [(box as HTMLInputElement).value, (box as HTMLInputElement).checked]);
    expect(boxes()).toEqual([
      ['reviewed', true],
      ['month', false],
      ['rating', true],
      ['reviews', true],
    ]);
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'events.attendance' } });
    expect(boxes()).toEqual([
      ['weekday', false],
      ['attendees', false],
    ]);
  });
});

describe('licences', () => {
  const offer = {
    licenceId: LICENCE_ID,
    delivery: 'feed',
    cadence: 'monthly',
    startsAt: '2026-11-01T00:00',
    endsAt: '2027-11-01T00:00',
    terms: 'Internal benchmarking only.',
  };

  it.each([
    ['CAD', '1200.50', 120_050],
    ['JPY', '150000', 150_000],
    ['KWD', '12.345', 12_345],
  ])('reads a %s price in its own exponent', async (currency, price, minor) => {
    apiFetch.mockResolvedValue({});
    await expect(
      actions.offerLicenceAction(undefined, form({ ...offer, currency, price })),
    ).resolves.toMatchObject({ ok: false }); // the stub answer is not a licence
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/data-licences/${LICENCE_ID}/offer`,
        body: {
          delivery: 'feed',
          cadence: 'monthly',
          startsAt: '2026-11-01T00:00:00.000Z',
          endsAt: '2027-11-01T00:00:00.000Z',
          priceMinor: minor,
          currency,
          terms: 'Internal benchmarking only.',
        },
      }),
    );
  });

  it('drops the cadence of an export, and names a price the currency cannot hold', async () => {
    const result = await actions.offerLicenceAction(
      undefined,
      form({ ...offer, delivery: 'export', currency: 'JPY', price: '10.5' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors.map((error) => error.path)).toEqual(['priceMinor']);
  });

  it('refuses an ending with no note before any request', async () => {
    const result = await actions.endLicenceAction(
      undefined,
      form({ licenceId: LICENCE_ID, move: 'terminate', note: ' ' }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'To terminate a licence, write the note the business reads.',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('declines with its note and lands on its outcome', async () => {
    await expect(
      actions.endLicenceAction(
        undefined,
        form({ licenceId: LICENCE_ID, move: 'decline', note: 'Not in your region yet.' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/licences/${LICENCE_ID}?done=declined`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/data-licences/${LICENCE_ID}/decline`,
        body: { note: 'Not in your region yet.' },
      }),
    );
  });

  it('refuses a move that is not an ending', async () => {
    const result = await actions.endLicenceAction(
      undefined,
      form({ licenceId: LICENCE_ID, move: 'accept', note: 'x' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words a reasonless 503 by its status: nothing was stored', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(503, { code: 'service_unavailable', message: '', fieldErrors: [] }),
    );
    const result = await actions.offerLicenceAction(
      undefined,
      form({ ...offer, currency: 'CAD', price: '10' }),
    );
    expect(result).toMatchObject({
      ok: false,
      message:
        'Those terms could not be offered. The API could not do it just now (503); nothing was stored.',
    });
  });
});

describe('the invoice table (TASK-106t)', () => {
  const invoice = {
    id: '44444444-4444-4444-8444-444444444444',
    licenceId: LICENCE_ID,
    businessId: '55555555-5555-4555-8555-555555555555',
    period: '2026-10',
    currency: 'GBP',
    amountMinor: 12500,
    status: 'failed' as const,
    attempts: 1,
    lastError: 'card_declined',
    createdAt: '2026-10-01T00:40:00.000Z',
    paidAt: null,
    payerUserId: '66666666-6666-4666-8666-666666666666',
    transactionId: null,
  };

  it('names the licence and business on the list, says why one failed, and links the payer', async () => {
    const { InvoiceTable } = await import('@/components/data-licensing/invoice-table');
    const { unmount } = render(<InvoiceTable invoices={[invoice]} showLicence />);
    expect(screen.getByRole('columnheader', { name: 'Licence' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: LICENCE_ID.slice(0, 8) })).toHaveAttribute(
      'href',
      `${BASE}/licences/${LICENCE_ID}`,
    );
    expect(screen.getByText('card_declined')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '66666666' })).toHaveAttribute(
      'href',
      `/users/${invoice.payerUserId}`,
    );
    expect(screen.getByText('£125.00')).toBeInTheDocument();
    unmount();

    render(
      <InvoiceTable
        invoices={[{ ...invoice, status: 'paid', lastError: null }]}
        showLicence={false}
      />,
    );
    expect(screen.queryByRole('columnheader', { name: 'Licence' })).toBeNull();
    expect(screen.queryByText('card_declined')).toBeNull();
  });
});
