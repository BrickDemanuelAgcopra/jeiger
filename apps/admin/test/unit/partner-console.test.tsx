/**
 * Partnerships/Affiliates' actions and controls (TASK-106l · `MON-4`): what
 * each action sends and where it lands, that a refusal names its box — in a
 * sentence, not zod's words — before any request, and that the standing
 * form draws a reason box exactly when a move needing one is offered.
 */

import { render, screen } from '@testing-library/react';
import type { Partner } from '@jeiger/contracts';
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

const actions = await import('@/actions/partners.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { PartnerControls } = await import('@/components/partners/forms');

const PARTNER_ID = '22222222-2222-4222-8222-222222222222';
const CONTRACT_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const TARGET_ID = '55555555-5555-4555-8555-555555555555';
const BASE = `/monetization/partnerships-affiliates/partners/${PARTNER_ID}`;

const PARTNER: Partner = {
  id: PARTNER_ID,
  kind: 'affiliate',
  name: 'Northern Deals',
  country: 'CA',
  businessId: null,
  userId: null,
  website: null,
  notes: null,
  state: 'active',
  stateReason: null,
  orderingProvider: null,
  contract: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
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

describe('registering a partner', () => {
  it('sends the boxes as the write schema reads them, then opens the partner', async () => {
    apiFetch.mockResolvedValue({ ...PARTNER, state: 'pending' });
    await expect(
      actions.createPartnerAction(
        undefined,
        form({
          kind: 'brand',
          name: ' Northern Deals ',
          country: 'ca',
          businessId: '',
          userId: '',
          website: 'https://deals.example.com',
          notes: '',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=registered`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.finance.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/partners',
        body: {
          kind: 'brand',
          name: 'Northern Deals',
          country: 'CA',
          businessId: null,
          userId: null,
          website: 'https://deals.example.com',
          notes: null,
        },
      }),
    );
  });

  it('names a bad box in a sentence and sends nothing', async () => {
    const result = await actions.createPartnerAction(
      undefined,
      form({ kind: 'affiliate', name: '', country: 'Canada', website: 'http://x.example.com' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
    if (result.ok) return;
    const byPath = Object.fromEntries(
      result.fieldErrors.map((error) => [error.path, error.message]),
    );
    expect(byPath).toMatchObject({
      name: 'A name of 1 to 120 characters.',
      country: 'A two-letter country code, e.g. CA.',
      website: 'An https:// address, or empty.',
    });
  });

  it('shows the API’s conflict as it words it', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'That business is already a partner.',
        fieldErrors: [],
        details: { reason: 'already_partner' },
      }),
    );
    const result = await actions.createPartnerAction(
      undefined,
      form({ kind: 'affiliate', name: 'X', country: 'CA', businessId: TARGET_ID }),
    );
    expect(result).toMatchObject({ ok: false, message: 'That business is already a partner.' });
  });
});

describe('a partner’s standing', () => {
  it('refuses a suspension with no reason before any request', async () => {
    const result = await actions.transitionPartnerAction(
      undefined,
      form({ partnerId: PARTNER_ID, action: 'suspend', reason: '  ' }),
    );
    expect(result).toMatchObject({ ok: false, message: 'To suspend a partner, give a reason.' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends a reasoned suspension and lands on its outcome', async () => {
    await expect(
      actions.transitionPartnerAction(
        undefined,
        form({ partnerId: PARTNER_ID, action: 'suspend', reason: 'Click fraud under review' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=suspended`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/partners/${PARTNER_ID}/status`,
        body: { action: 'suspend', reason: 'Click fraud under review' },
      }),
    );
  });

  it('activates with no reason', async () => {
    await expect(
      actions.transitionPartnerAction(
        undefined,
        form({ partnerId: PARTNER_ID, action: 'activate' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=activated`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ body: { action: 'activate', reason: null } }),
    );
  });

  it('draws a reason box only where a move needing one is offered', () => {
    const pending = render(
      <PartnerControls partner={{ ...PARTNER, state: 'pending' }} csrfField={null} />,
    );
    // pending → activate, terminate: terminate needs one.
    expect(screen.getByLabelText('Reason')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Terminate' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
    pending.unmount();

    render(<PartnerControls partner={{ ...PARTNER, state: 'terminated' }} csrfField={null} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(screen.getByText(/A terminated partner is a record/u)).toBeTruthy();
  });
});

describe('contracts', () => {
  it('reads the dates as UTC and the window as whole days', async () => {
    await expect(
      actions.createContractAction(
        undefined,
        form({
          partnerId: PARTNER_ID,
          startsAt: '2026-10-06T09:30',
          endsAt: '',
          cookieWindowDays: '45',
          attributionModel: 'last_click',
          terms: '',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=drafted`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/partners/${PARTNER_ID}/contracts`,
        body: {
          startsAt: '2026-10-06T09:30:00.000Z',
          endsAt: null,
          cookieWindowDays: 45,
          attributionModel: 'last_click',
          terms: null,
        },
      }),
    );
  });

  it('names a window out of bounds, an end before the start and an unreadable date', async () => {
    const result = await actions.createContractAction(
      undefined,
      form({
        partnerId: PARTNER_ID,
        startsAt: '2026-10-06T09:30',
        endsAt: '2026-10-01T00:00',
        cookieWindowDays: '91',
        attributionModel: 'last_click',
      }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.map((error) => error.path).toSorted()).toEqual([
      'cookieWindowDays',
      'endsAt',
    ]);

    const unreadable = await actions.createContractAction(
      undefined,
      form({ partnerId: PARTNER_ID, startsAt: 'tomorrow', cookieWindowDays: '30' }),
    );
    expect(unreadable.ok).toBe(false);
    if (!unreadable.ok) expect(unreadable.fieldErrors[0]?.path).toBe('startsAt');
  });

  it('activates one contract of this partner', async () => {
    await expect(
      actions.transitionContractAction(
        undefined,
        form({ partnerId: PARTNER_ID, contractId: CONTRACT_ID, action: 'activate' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=contract_activated`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/partners/${PARTNER_ID}/contracts/${CONTRACT_ID}/status`,
        body: { action: 'activate' },
      }),
    );
  });
});

describe('links', () => {
  it('makes a link to a product and lands on the partner', async () => {
    apiFetch.mockResolvedValue({
      id: LINK_ID,
      partnerId: PARTNER_ID,
      code: 'ABCDEFGH23',
      targetKind: 'product',
      targetId: TARGET_ID,
      businessId: TARGET_ID,
      label: null,
      url: 'https://jeiger.app/a/ABCDEFGH23',
      createdAt: '2026-10-06T00:00:00.000Z',
      disabledAt: null,
    });
    await expect(
      actions.createLinkAction(
        undefined,
        form({ partnerId: PARTNER_ID, targetKind: 'product', targetId: TARGET_ID, label: '' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=linked`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/partners/${PARTNER_ID}/links`,
        body: { targetKind: 'product', targetId: TARGET_ID, label: null },
      }),
    );
  });

  it('shows the flag’s refusal as the API words it', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(403, {
        code: 'forbidden',
        message: 'The affiliate program is not open here.',
        fieldErrors: [],
        details: { reason: 'flag' },
      }),
    );
    const result = await actions.createLinkAction(
      undefined,
      form({ partnerId: PARTNER_ID, targetKind: 'venue', targetId: TARGET_ID }),
    );
    expect(result).toMatchObject({ ok: false, message: 'The affiliate program is not open here.' });
  });

  it('disables a link of this partner', async () => {
    await expect(
      actions.disableLinkAction(undefined, form({ partnerId: PARTNER_ID, linkId: LINK_ID })),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}?done=disabled`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/partners/${PARTNER_ID}/links/${LINK_ID}/disable`,
      }),
    );
  });
});

describe('editing a partner', () => {
  it('replaces the three fields and stays on the page', async () => {
    const result = await actions.updatePartnerAction(
      undefined,
      form({ partnerId: PARTNER_ID, name: 'Renamed', website: '', notes: 'Watch closely' }),
    );
    expect(result).toEqual({ ok: true, data: { id: PARTNER_ID } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/partners/${PARTNER_ID}`,
        body: { name: 'Renamed', website: null, notes: 'Watch closely' },
      }),
    );
    expect(refresh).toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('refuses without the finance key, sending nothing', async () => {
    authorise.mockResolvedValue({ ok: false, message: 'Forbidden.', fieldErrors: [] });
    const result = await actions.updatePartnerAction(
      undefined,
      form({ partnerId: PARTNER_ID, name: 'Renamed' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
