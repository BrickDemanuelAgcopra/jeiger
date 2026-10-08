/**
 * The SDK licences section's writes (TASK-107k), with the guard and the API
 * stubbed: the permission each asks (keys on `permission.developer.manage`,
 * q1189; money on `permission.billing.manage`, ADR-173), what each sends and
 * where, where it lands, that a mint answers its secret and refreshes rather
 * than redirecting, how a refusal keeps the module's reason as its code, and
 * that a box the contracts rule refuses — or an id that is not one — sends
 * nothing.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SdkInvoice, SdkKey, SdkLicence } from '@jeiger/contracts';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true, auth: { token: 'token' } }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const revalidatePath = vi.fn();
const refresh = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath, refresh }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/sdk.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const LICENCE = '00000000-0000-4000-8000-000000000002';
const KEY = '00000000-0000-4000-8000-000000000003';
const INVOICE = '00000000-0000-4000-8000-000000000004';
const TX = '00000000-0000-4000-8000-000000000005';
const DEVELOPER = 'permission.developer.manage';
const BILLING = 'permission.billing.manage';
const API = `/businesses/${BUSINESS}/sdk/licences/${LICENCE}`;
const LICENCE_PAGE = `/b/${BUSINESS}/sdk/licences/${LICENCE}`;
const BILLS_PAGE = `${LICENCE_PAGE}/bills`;
const STAMP = '2026-10-08T10:00:00.000Z';

const key: SdkKey = {
  id: KEY,
  licenceId: LICENCE,
  name: 'Production',
  prefix: 'jsk_abcdefgh',
  allowedCidrs: ['203.0.113.0/24'],
  status: 'active',
  lastUsedAt: null,
  createdAt: STAMP,
  revokedAt: null,
};
const licence: SdkLicence = {
  id: LICENCE,
  partnerId: '00000000-0000-4000-8000-000000000006',
  name: 'Arcade Co — RPS engine',
  engines: ['rps'],
  rateLimitPerMinute: 600,
  startsOn: '2026-01-01',
  endsOn: null,
  state: 'active',
  stateReason: null,
  inForce: true,
  billingStatus: 'current',
  payerUserId: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};
const statement: SdkInvoice = {
  id: INVOICE,
  licenceId: LICENCE,
  kind: 'rev_share',
  month: '2026-09',
  calls: null,
  grossMinor: 1_250_050,
  currency: 'USD',
  amountMinor: 125_005,
  status: 'pending',
  attempts: 0,
  lastError: null,
  createdAt: STAMP,
  paidAt: null,
};

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

const at: readonly (readonly [string, string])[] = [
  ['businessId', BUSINESS],
  ['licenceId', LICENCE],
];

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
  revalidatePath.mockClear();
  refresh.mockClear();
});

describe('keys', () => {
  it('mints on the developer’s key, answers the secret and refreshes in place', async () => {
    apiFetch.mockResolvedValueOnce({ key, secret: 'jsk_secret' });
    const answer = await actions.mintSdkKey(
      undefined,
      formOf([...at, ['name', ' Production '], ['allowedCidrs', '203.0.113.0/24\n']]),
    );
    expect(answer).toEqual({ ok: true, data: { name: 'Production', secret: 'jsk_secret' } });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, DEVELOPER);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/keys`,
        body: { name: 'Production', allowedCidrs: ['203.0.113.0/24'] },
        accessToken: 'token',
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(LICENCE_PAGE);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends nothing for a key the schema refuses, or an id that is not one', async () => {
    expect(
      await actions.mintSdkKey(undefined, formOf([...at, ['name', ''], ['allowedCidrs', 'x']])),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(
      await actions.mintSdkKey(
        undefined,
        formOf([
          ['businessId', BUSINESS],
          ['licenceId', 'nope'],
          ['name', 'Production'],
        ]),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the module’s reason — and the switch’s step — as the code', async () => {
    const form = formOf([...at, ['name', 'Production']]);
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'flag'));
    expect(await actions.mintSdkKey(undefined, form)).toMatchObject({ ok: false, code: 'flag' });
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'too_many_keys'));
    expect(await actions.mintSdkKey(undefined, form)).toMatchObject({
      ok: false,
      code: 'too_many_keys',
    });
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'licence_ended'));
    expect(await actions.mintSdkKey(undefined, form)).toMatchObject({
      ok: false,
      code: 'licence_ended',
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('revokes on the developer’s key and lands on the licence', async () => {
    apiFetch.mockResolvedValueOnce(undefined);
    await expect(actions.revokeSdkKey(undefined, formOf([...at, ['keyId', KEY]]))).rejects.toThrow(
      `NEXT_REDIRECT ${LICENCE_PAGE}?done=revoked&key=${KEY}`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, DEVELOPER);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `${API}/keys/${KEY}` }),
    );
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'already_revoked'));
    expect(await actions.revokeSdkKey(undefined, formOf([...at, ['keyId', KEY]]))).toMatchObject({
      ok: false,
      code: 'already_revoked',
    });
    expect(await actions.revokeSdkKey(undefined, formOf([...at, ['keyId', 'x']]))).toMatchObject({
      ok: false,
      code: 'not_found',
    });
  });
});

describe('the bills', () => {
  const declaration = formOf([
    ...at,
    ['month', '2026-09'],
    ['gross', '12,500.50'],
    ['currency', 'usd'],
  ]);

  it('declares on billing’s key, in minor units, and lands on the bills', async () => {
    apiFetch.mockResolvedValueOnce(statement);
    await expect(actions.declareSdkRevShare(undefined, declaration)).rejects.toThrow(
      `NEXT_REDIRECT ${BILLS_PAGE}?done=declared`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/rev-share`,
        body: { month: '2026-09', grossMinor: 1_250_050, currency: 'USD' },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(BILLS_PAGE);
  });

  it('keeps a declaration’s refusal, and sends nothing the schema refuses', async () => {
    for (const reason of ['month_not_billable', 'already_declared']) {
      apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', reason));
      expect(await actions.declareSdkRevShare(undefined, declaration), reason).toMatchObject({
        ok: false,
        code: reason,
      });
    }
    apiFetch.mockReset();
    authorise.mockClear();
    expect(
      await actions.declareSdkRevShare(
        undefined,
        formOf([...at, ['month', '2026-09'], ['gross', 'lots'], ['currency', 'USD']]),
      ),
    ).toMatchObject({ ok: false, fieldErrors: [{ path: 'gross' }] });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('pays under the browser’s key and answers the client secret to confirm', async () => {
    const payment = {
      invoiceId: INVOICE,
      transactionId: TX,
      status: 'requires_action',
      clientSecret: 'pi_secret',
    };
    apiFetch.mockResolvedValueOnce(payment);
    const form = formOf([...at, ['invoiceId', INVOICE], ['idempotencyKey', 'key-12345678']]);
    expect(await actions.paySdkInvoice(undefined, form)).toEqual({ ok: true, data: payment });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/invoices/${INVOICE}/pay`,
        body: {},
        idempotencyKey: 'key-12345678',
      }),
    );

    apiFetch.mockResolvedValueOnce({ ...payment, status: 'succeeded', clientSecret: null });
    await expect(actions.paySdkInvoice(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT ${BILLS_PAGE}?done=paid`,
    );

    // A deliberate 503 arrives reasonless (q680): the envelope's code is what is kept.
    apiFetch.mockRejectedValueOnce(refusal(503, 'service_unavailable'));
    expect(await actions.paySdkInvoice(undefined, form)).toMatchObject({
      ok: false,
      code: 'service_unavailable',
    });
  });

  it('pays nothing without a key the interceptor accepts', async () => {
    expect(
      await actions.paySdkInvoice(undefined, formOf([...at, ['invoiceId', INVOICE]])),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('makes the member the payer on billing’s key, and keeps a missing card as the code', async () => {
    apiFetch.mockResolvedValueOnce(licence);
    await expect(actions.takeOverSdkBills(undefined, formOf(at))).rejects.toThrow(
      `NEXT_REDIRECT ${BILLS_PAGE}?done=payer`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, BILLING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'PUT', path: `${API}/payer`, body: {} }),
    );
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'no_payment_method'));
    expect(await actions.takeOverSdkBills(undefined, formOf(at))).toMatchObject({
      ok: false,
      code: 'no_payment_method',
    });
  });
});

describe('the guard and the file', () => {
  it('stops a member without the key before anything is sent', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'You do not hold that permission here.',
      code: 'forbidden',
      fieldErrors: [],
    } as never);
    expect(await actions.takeOverSdkBills(undefined, formOf(at))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('exports exactly the five writes the section draws, and nothing that moves a licence', () => {
    expect(Object.keys(actions).toSorted()).toEqual([
      'declareSdkRevShare',
      'mintSdkKey',
      'paySdkInvoice',
      'revokeSdkKey',
      'takeOverSdkBills',
    ]);
    const source = readFileSync(
      resolve(import.meta.dirname, '../../src/actions/sdk.actions.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/\/(activate|suspend|reinstate|end|transitions?)\b/u);
  });
});
