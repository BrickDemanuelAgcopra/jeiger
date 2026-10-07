/**
 * The Data licensing section's writes (TASK-106r), with the guard and the API
 * stubbed: the permission each asks (billing, what its route asks — PRD §12
 * q1121), what each sends, where it lands, and how a refusal keeps its code.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataLicence, DataRelease } from '@jeiger/contracts';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true, auth: { token: 'token' } }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/data-licensing.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const DATASET = '00000000-0000-4000-8000-000000000002';
const LICENCE = '00000000-0000-4000-8000-000000000003';
const RELEASE = '00000000-0000-4000-8000-000000000004';
const INVOICE = '00000000-0000-4000-8000-000000000005';
const KEY = '7f0c2a5e-1b9d-4c3e-8a6f-2d4b5c6e7f80';
const BILLING = 'permission.billing.manage';

const licence: DataLicence = {
  id: LICENCE,
  datasetId: DATASET,
  datasetTitle: 'Reviews by month',
  businessId: BUSINESS,
  status: 'requested',
  purpose: 'Sizing the market for a new venue.',
  delivery: 'feed',
  cadence: 'monthly',
  startsAt: null,
  endsAt: null,
  priceMinor: null,
  currency: null,
  terms: null,
  decisionNote: null,
  requestedAt: '2026-10-06T10:00:00.000Z',
  offeredAt: null,
  acceptedAt: null,
  endedAt: null,
  inForce: false,
  billingStatus: 'current',
};

const release: DataRelease = {
  id: RELEASE,
  licenceId: LICENCE,
  datasetId: DATASET,
  period: '2026-10',
  k: 5,
  basis: 'opt_in',
  rowCount: 3,
  suppressedCells: 1,
  checksum: 'a'.repeat(64),
  createdAt: '2026-10-06T10:00:00.000Z',
};

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

function refusal(status: number, code: string, reason?: string): InstanceType<typeof ApiError> {
  return new ApiError(status, {
    code,
    message: 'The API’s own sentence.',
    fieldErrors: [],
    ...(reason === undefined ? {} : { details: { reason } }),
  } as never);
}

beforeEach(() => {
  apiFetch.mockReset();
  authorise.mockClear();
  redirect.mockClear();
});

describe('requesting', () => {
  const request = {
    businessId: BUSINESS,
    datasetId: DATASET,
    purpose: ' Sizing the market for a new venue. ',
    delivery: 'feed_monthly',
  };

  it('asks billing, posts the request and lands on the licence with ?done=requested', async () => {
    apiFetch.mockResolvedValueOnce(licence);
    await expect(actions.requestDataLicence(undefined, formOf(request))).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/data-licensing/licences/${LICENCE}?done=requested`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/data-licences`,
        body: {
          datasetId: DATASET,
          purpose: 'Sizing the market for a new venue.',
          delivery: 'feed',
          cadence: 'monthly',
        },
        accessToken: 'token',
      }),
    );
  });

  it('keeps the module’s reason and the switch’s step as the code', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'already_licensed'));
    expect(await actions.requestDataLicence(undefined, formOf(request))).toMatchObject({
      ok: false,
      code: 'already_licensed',
    });
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'flag'));
    expect(await actions.requestDataLicence(undefined, formOf(request))).toMatchObject({
      ok: false,
      code: 'flag',
    });
  });

  it('sends nothing for a refused box or a business that is not an id', async () => {
    expect(
      await actions.requestDataLicence(undefined, formOf({ ...request, purpose: 'too short' })),
    ).toMatchObject({ ok: false, code: 'validation_failed', fieldErrors: [{ path: 'purpose' }] });
    expect(
      await actions.requestDataLicence(undefined, formOf({ ...request, delivery: 'feed' })),
    ).toMatchObject({ ok: false, fieldErrors: [{ path: 'delivery' }] });
    expect(
      await actions.requestDataLicence(undefined, formOf({ ...request, businessId: 'x' })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('accepting and withdrawing', () => {
  const move = (name: string): FormData =>
    formOf({ businessId: BUSINESS, licenceId: LICENCE, move: name });

  it('posts to the move’s own route on billing and lands with its outcome', async () => {
    for (const [name, outcome] of [
      ['accept', 'accepted'],
      ['withdraw', 'withdrawn'],
    ] as const) {
      apiFetch.mockResolvedValueOnce({
        ...licence,
        status: name === 'accept' ? 'active' : 'withdrawn',
      });
      // oxlint-disable-next-line no-await-in-loop -- two moves, in order.
      await expect(actions.moveDataLicence(undefined, move(name))).rejects.toThrow(
        `NEXT_REDIRECT /b/${BUSINESS}/data-licensing/licences/${LICENCE}?done=${outcome}`,
      );
      expect(apiFetch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          method: 'POST',
          path: `/businesses/${BUSINESS}/data-licences/${LICENCE}/${name}`,
        }),
      );
    }
    expect(authorise).toHaveBeenCalledTimes(2);
    for (const call of authorise.mock.calls as unknown as unknown[][]) {
      expect(call[2]).toBe(BILLING);
    }
  });

  it('refuses a move that is not one before it asks anything', async () => {
    expect(await actions.moveDataLicence(undefined, move('offer'))).toMatchObject({
      ok: false,
      code: 'invalid_transition',
    });
    expect(
      await actions.moveDataLicence(
        undefined,
        formOf({ businessId: BUSINESS, licenceId: 'x', move: 'accept' }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps invalid_transition when the licence moved on', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'invalid_transition'));
    expect(await actions.moveDataLicence(undefined, move('accept'))).toMatchObject({
      ok: false,
      code: 'invalid_transition',
    });
  });
});

describe('asking for a release', () => {
  const form = formOf({ businessId: BUSINESS, licenceId: LICENCE });

  it('posts on billing and lands on the licence — never on the table, which is a download', async () => {
    apiFetch.mockResolvedValueOnce(release);
    await expect(actions.askForDataRelease(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/data-licensing/licences/${LICENCE}?done=released`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/data-licences/${LICENCE}/releases`,
        body: {},
      }),
    );
  });

  it('keeps not_in_force and too_large as codes', async () => {
    for (const [status, reason] of [
      [409, 'not_in_force'],
      [409, 'too_large'],
    ] as const) {
      apiFetch.mockRejectedValueOnce(refusal(status, 'conflict', reason));
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      expect(await actions.askForDataRelease(undefined, form)).toMatchObject({
        ok: false,
        code: reason,
      });
    }
  });

  it('answers a 503 by its status: the filter strips not_configured’s reason (q680)', async () => {
    apiFetch.mockRejectedValueOnce(refusal(503, 'service_unavailable'));
    expect(await actions.askForDataRelease(undefined, form)).toMatchObject({
      ok: false,
      code: 'service_unavailable',
    });
  });
});

describe('paying a failed invoice (TASK-106t)', () => {
  const form = (key = KEY): FormData =>
    formOf({ businessId: BUSINESS, licenceId: LICENCE, invoiceId: INVOICE, idempotencyKey: key });
  const path = `/businesses/${BUSINESS}/data-licences/${LICENCE}/invoices/${INVOICE}/pay`;

  it('posts on billing with the browser’s key and answers the client secret to confirm', async () => {
    const payment = {
      invoiceId: INVOICE,
      transactionId: RELEASE,
      status: 'requires_action',
      clientSecret: 'pi_secret',
    };
    apiFetch.mockResolvedValueOnce(payment);
    expect(await actions.payDataLicenceInvoice(undefined, form())).toEqual({
      ok: true,
      data: payment,
    });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'POST', path, body: {}, idempotencyKey: KEY }),
    );
  });

  it('lands with ?done=paid when the payment settled without a confirmation', async () => {
    apiFetch.mockResolvedValueOnce({
      invoiceId: INVOICE,
      transactionId: RELEASE,
      status: 'succeeded',
      clientSecret: null,
    });
    await expect(actions.payDataLicenceInvoice(undefined, form())).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/data-licensing/licences/${LICENCE}?done=paid`,
    );
  });

  it('sends nothing without a key the API would take', async () => {
    expect(await actions.payDataLicenceInvoice(undefined, form('short'))).toMatchObject({
      ok: false,
      code: 'validation_failed',
    });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(authorise).not.toHaveBeenCalled();
  });

  it('keeps not_payable and payments_frozen as codes', async () => {
    for (const reason of ['not_payable', 'payments_frozen'] as const) {
      apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', reason));
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      expect(await actions.payDataLicenceInvoice(undefined, form())).toMatchObject({
        ok: false,
        code: reason,
      });
    }
  });
});

describe('taking over the bill (TASK-106t)', () => {
  const form = formOf({ businessId: BUSINESS, licenceId: LICENCE });

  it('puts on billing and lands with ?done=payer', async () => {
    apiFetch.mockResolvedValueOnce({ ...licence, status: 'active' });
    await expect(actions.takeOverDataLicenceBill(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/data-licensing/licences/${LICENCE}?done=payer`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/businesses/${BUSINESS}/data-licences/${LICENCE}/payer`,
        body: {},
      }),
    );
  });

  it('keeps no_payment_method as the code', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'no_payment_method'));
    expect(await actions.takeOverDataLicenceBill(undefined, form)).toMatchObject({
      ok: false,
      code: 'no_payment_method',
    });
  });
});
