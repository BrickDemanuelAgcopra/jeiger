/**
 * The affiliate sections' writes (TASK-106p), with the guard and the API
 * stubbed: the permission each asks (the one its route asks, PRD §12 q1114),
 * what each sends, where it lands, and how a refusal keeps its code.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const actions = await import('@/actions/affiliate.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const TARGET = '00000000-0000-4000-8000-000000000002';
const LINK = '00000000-0000-4000-8000-000000000003';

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

describe('applying', () => {
  const application = {
    businessId: BUSINESS,
    name: 'Corner Concierge',
    country: 'gb',
    website: '',
  };

  it('asks billing, posts the application and lands with ?done=applied', async () => {
    apiFetch.mockResolvedValueOnce({ partner: null });
    await expect(actions.applyForAffiliate(undefined, formOf(application))).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/affiliate?done=applied`,
    );
    expect(authorise).toHaveBeenCalledWith(
      expect.any(FormData),
      BUSINESS,
      'permission.billing.manage',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/affiliate`,
        body: { name: 'Corner Concierge', country: 'GB', website: null },
        accessToken: 'token',
      }),
    );
  });

  it('keeps the module’s reason and the switch’s step as the code', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'already_partner'));
    expect(await actions.applyForAffiliate(undefined, formOf(application))).toMatchObject({
      ok: false,
      code: 'already_partner',
    });
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'flag'));
    expect(await actions.applyForAffiliate(undefined, formOf(application))).toMatchObject({
      ok: false,
      code: 'flag',
    });
  });

  it('sends nothing for a refused box or a business that is not an id', async () => {
    expect(
      await actions.applyForAffiliate(undefined, formOf({ ...application, country: 'Britain' })),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(
      await actions.applyForAffiliate(undefined, formOf({ ...application, businessId: 'x' })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('making a link', () => {
  it('asks marketing, posts the target and the label, and lands with ?done=linked', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.createAffiliateLink(
        undefined,
        formOf({
          businessId: BUSINESS,
          targetKind: 'product',
          targetId: TARGET,
          label: ' Spring ',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/affiliate-links?done=linked`);
    expect(authorise).toHaveBeenCalledWith(
      expect.any(FormData),
      BUSINESS,
      'permission.marketing.manage',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/affiliate-links`,
        body: { targetKind: 'product', targetId: TARGET, label: 'Spring' },
      }),
    );
  });

  it('sends an empty label as null', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.createAffiliateLink(
        undefined,
        formOf({ businessId: BUSINESS, targetKind: 'venue', targetId: TARGET, label: '' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { targetKind: 'venue', targetId: TARGET, label: null },
    });
  });

  it('keeps own_target and not_active as the code', async () => {
    for (const reason of ['own_target', 'not_active']) {
      apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', reason));
      expect(
        await actions.createAffiliateLink(
          undefined,
          formOf({ businessId: BUSINESS, targetKind: 'venue', targetId: TARGET }),
        ),
      ).toMatchObject({ ok: false, code: reason });
    }
  });

  it('sends nothing for an unknown kind or a target that is not an id', async () => {
    for (const fields of [
      { businessId: BUSINESS, targetKind: 'event', targetId: TARGET },
      { businessId: BUSINESS, targetKind: 'product', targetId: 'cake' },
    ]) {
      expect(await actions.createAffiliateLink(undefined, formOf(fields))).toMatchObject({
        ok: false,
        code: 'not_found',
      });
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('disabling a link', () => {
  it('asks marketing, posts to the link and lands with ?done=disabled', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.disableAffiliateLink(undefined, formOf({ businessId: BUSINESS, linkId: LINK })),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/affiliate-links?done=disabled`);
    expect(authorise).toHaveBeenCalledWith(
      expect.any(FormData),
      BUSINESS,
      'permission.marketing.manage',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/affiliate-links/${LINK}/disable`,
        body: {},
      }),
    );
  });

  it('sends nothing for a link that is not an id', async () => {
    expect(
      await actions.disableAffiliateLink(undefined, formOf({ businessId: BUSINESS, linkId: '1' })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
