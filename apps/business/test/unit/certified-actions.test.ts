/**
 * The Certified Partner section's writes (TASK-106g), with the guard and the
 * API stubbed: what each sends, where it lands, and how a refusal keeps its
 * code. Paying is pinned here because the e2e machine has no Stripe key, so
 * the browser can only see the Pay button disabled.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const referralJob = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/certified', () => ({ referralJob }));
vi.mock('@/actions/guard', () => ({
  authorise: async () => ({ ok: true, auth: { token: 'token' } }),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/certified.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const JOB = '00000000-0000-4000-8000-000000000002';
const STATEMENT = '00000000-0000-4000-8000-000000000003';
const PROGRAM = '00000000-0000-4000-8000-000000000004';
const TX = '00000000-0000-4000-8000-000000000005';
const KEY = 'pay-0123456789abcdef';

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
  redirect.mockClear();
  referralJob.mockReset();
});

describe('applying', () => {
  it('posts the program and lands on the programs with ?done=applied', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.applyForCertification(
        undefined,
        formOf({ businessId: BUSINESS, programId: PROGRAM }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/certified?done=applied`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/certifications`,
        body: { programId: PROGRAM },
      }),
    );
  });

  it('keeps the module’s reason, and can()’s step, as the code', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'not_eligible'));
    expect(
      await actions.applyForCertification(
        undefined,
        formOf({ businessId: BUSINESS, programId: PROGRAM }),
      ),
    ).toMatchObject({ ok: false, code: 'not_eligible' });
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'plan'));
    expect(
      await actions.applyForCertification(
        undefined,
        formOf({ businessId: BUSINESS, programId: PROGRAM }),
      ),
    ).toMatchObject({ ok: false, code: 'plan' });
  });

  it('sends nothing for an id that is not one', async () => {
    expect(
      await actions.applyForCertification(
        undefined,
        formOf({ businessId: BUSINESS, programId: 'x' }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('reporting a value', () => {
  it('re-reads the job and reads the box in the job’s own currency', async () => {
    referralJob.mockResolvedValueOnce({ ok: true, data: { currency: 'JPY' } });
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.reportJobValue(
        undefined,
        formOf({ businessId: BUSINESS, jobId: JOB, value: '12,000', currency: 'USD' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/certified/jobs/${JOB}?done=reported`);
    expect(referralJob).toHaveBeenCalledWith(BUSINESS, JOB);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/businesses/${BUSINESS}/referral-jobs/${JOB}/value`,
        body: { valueMinor: 12_000, currency: 'JPY' },
      }),
    );
  });

  it('refuses an unreadable value before any write', async () => {
    referralJob.mockResolvedValueOnce({ ok: true, data: { currency: null } });
    const result = await actions.reportJobValue(
      undefined,
      formOf({ businessId: BUSINESS, jobId: JOB, value: 'lots', currency: 'GBP' }),
    );
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('disputes with the reason and lands on the job', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.disputeJob(
        undefined,
        formOf({ businessId: BUSINESS, jobId: JOB, reason: ' Smaller than reported. ' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/certified/jobs/${JOB}?done=disputed`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/referral-jobs/${JOB}/dispute`,
        body: { reason: 'Smaller than reported.' },
      }),
    );
  });
});

describe('paying a statement', () => {
  const form = (): FormData =>
    formOf({ businessId: BUSINESS, statementId: STATEMENT, idempotencyKey: KEY });

  it('posts with the key and an empty body, and hands back the client secret', async () => {
    const payment = { transactionId: TX, status: 'requires_action', clientSecret: 'pi_secret' };
    apiFetch.mockResolvedValueOnce(payment);
    expect(await actions.payPartnerStatement(undefined, form())).toEqual({
      ok: true,
      data: payment,
    });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/partner-statements/${STATEMENT}/pay`,
        body: {},
        idempotencyKey: KEY,
      }),
    );
  });

  it('lands on the statement saying so when the charge settled at once', async () => {
    apiFetch.mockResolvedValueOnce({ transactionId: TX, status: 'succeeded', clientSecret: null });
    await expect(actions.payPartnerStatement(undefined, form())).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/certified/statements/${STATEMENT}?done=paid`,
    );
  });

  it('keeps a reasonless 503 as service_unavailable, and refuses a missing key unsent', async () => {
    apiFetch.mockRejectedValueOnce(refusal(503, 'service_unavailable'));
    expect(await actions.payPartnerStatement(undefined, form())).toMatchObject({
      ok: false,
      code: 'service_unavailable',
    });
    apiFetch.mockReset();
    expect(
      await actions.payPartnerStatement(
        undefined,
        formOf({ businessId: BUSINESS, statementId: STATEMENT }),
      ),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('makes the caller the billing member with an empty PUT', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.becomePartnerBillingMember(undefined, formOf({ businessId: BUSINESS })),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/certified/statements?done=payer`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'PUT', path: `/businesses/${BUSINESS}/partner-billing` }),
    );
  });
});
