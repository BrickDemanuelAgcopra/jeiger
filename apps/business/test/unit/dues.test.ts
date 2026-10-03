/**
 * A group's Dues console (TASK-103d · `RSVP-5`): the writes' guards, an
 * amount read in the plan's own currency, the refusals worded by status, and
 * the nav node drawn for the one role that holds `permission.group.dues`.
 */

import { permissionsForGrants } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const requireGroupPermission = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
}));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({
  requireMembership: async () => ({ ok: false, reason: 'not_a_member' }),
  membership: async () => undefined,
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({
  requireGroupPermission: (...args: unknown[]) => requireGroupPermission(...args),
}));
vi.mock('@/lib/server/networks', () => ({ requireNetworkPermission: vi.fn() }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/dues.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { visibleGroupNodes } = await import('@/lib/group-nav');

const GROUP = '44444444-2222-4333-8444-666666666666';
const DUES_ID = '55555555-2222-4333-8444-666666666666';
const CHARGE = '66666666-2222-4333-8444-666666666666';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  form.set('csrf', 'x');
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

const fiveHundred = (status: number) =>
  new ApiError(status, {
    code: 'internal_error',
    message: 'An unexpected error occurred.',
    fieldErrors: [],
  } as never);

beforeEach(() => {
  apiFetch.mockReset();
  revalidatePath.mockReset();
  refresh.mockReset();
  requireGroupPermission.mockReset();
  requireGroupPermission.mockResolvedValue({ ok: true, token: 'token', group: {} });
});

describe('the plan', () => {
  it('sends the amount as minor units in the plan’s own currency, then refreshes this page', async () => {
    apiFetch.mockResolvedValueOnce({});
    const result = await actions.saveDuesPlanAction(
      undefined,
      formOf({ groupId: GROUP, amount: '500', currency: 'jpy', interval: 'month', trialDays: '' }),
    );
    expect(result.ok).toBe(true);
    expect(requireGroupPermission).toHaveBeenCalledWith(GROUP, 'permission.group.dues');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/groups/${GROUP}/dues/manage/plan`,
        body: { amountMinor: 500, currency: 'JPY', interval: 'month', trialDays: 0 },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GROUP}/dues`);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('reads 5.50 as 550 cents and refuses a yen amount with decimals before any call', async () => {
    apiFetch.mockResolvedValue({});
    await actions.saveDuesPlanAction(
      undefined,
      formOf({ groupId: GROUP, amount: '5.50', currency: 'GBP', interval: 'year', trialDays: '7' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { amountMinor: 550, currency: 'GBP', interval: 'year', trialDays: 7 },
    });
    apiFetch.mockClear();
    const refused = await actions.saveDuesPlanAction(
      undefined,
      formOf({ groupId: GROUP, amount: '5.50', currency: 'JPY', interval: 'month' }),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.fieldErrors[0]?.path).toBe('amountMinor');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('runs no guard and no call for a form that names no group', async () => {
    const result = await actions.retireDuesPlanAction(undefined, formOf({ groupId: 'nope' }));
    expect(result.ok).toBe(false);
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('writes nothing for somebody without permission.group.dues here', async () => {
    requireGroupPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const result = await actions.retireDuesPlanAction(undefined, formOf({ groupId: GROUP }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the API’s own sentence for a refusal that is a state', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'Set up payouts before charging dues — there is nowhere to send them yet.',
        fieldErrors: [],
      } as never),
    );
    const result = await actions.saveDuesPlanAction(
      undefined,
      formOf({ groupId: GROUP, amount: '5', currency: 'GBP', interval: 'month' }),
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('payouts') });
  });
});

describe('waive and refund', () => {
  it('waives with the note, and refuses an empty note before any call', async () => {
    apiFetch.mockResolvedValueOnce(undefined);
    expect(
      (
        await actions.waiveDuesAction(
          undefined,
          formOf({ groupId: GROUP, duesId: DUES_ID, note: 'Hardship' }),
        )
      ).ok,
    ).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/groups/${GROUP}/dues/manage/members/${DUES_ID}/waive`,
        body: { note: 'Hardship' },
      }),
    );
    apiFetch.mockClear();
    const empty = await actions.waiveDuesAction(
      undefined,
      formOf({ groupId: GROUP, duesId: DUES_ID, note: '  ' }),
    );
    expect(empty.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words a refund’s 503 as nothing refunded, and any other 5xx as "refresh to see"', async () => {
    apiFetch.mockRejectedValueOnce(fiveHundred(503));
    const unavailable = await actions.refundDuesChargeAction(
      undefined,
      formOf({ groupId: GROUP, chargeId: CHARGE, reason: 'Duplicate' }),
    );
    expect(unavailable).toMatchObject({ ok: false, code: 'unavailable' });
    if (!unavailable.ok) expect(unavailable.message).toContain('Nothing was refunded');

    apiFetch.mockRejectedValueOnce(fiveHundred(500));
    const broken = await actions.refundDuesChargeAction(
      undefined,
      formOf({ groupId: GROUP, chargeId: CHARGE, reason: 'Duplicate' }),
    );
    expect(broken).toMatchObject({ ok: false, code: 'server_error' });
    if (!broken.ok) {
      expect(broken.message).toContain('Refresh');
      expect(broken.message).not.toContain('Nothing was refunded');
    }
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('the organizer’s own payouts', () => {
  it('opens onboarding with the country, upper-cased, and refuses anything else', async () => {
    apiFetch.mockResolvedValueOnce({ onboardingUrl: 'https://connect.stripe.com/x' });
    const result = await actions.startMyPayoutsAction(
      undefined,
      formOf({ groupId: GROUP, country: 'gb' }),
    );
    expect(result).toEqual({ ok: true, data: { onboardingUrl: 'https://connect.stripe.com/x' } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/me/payouts/onboarding', body: { country: 'GB' } }),
    );
    apiFetch.mockClear();
    expect(
      (await actions.startMyPayoutsAction(undefined, formOf({ groupId: GROUP, country: 'GBR' })))
        .ok,
    ).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the nav node', () => {
  it('is drawn for exactly the roles that hold permission.group.dues (the Primary Organizer, q1027)', () => {
    for (const role of [
      'group.primary_organizer',
      'group.co_organizer',
      'group.assistant_organizer',
      'group.event_organizer',
      'group.event_host',
    ]) {
      const permissions = permissionsForGrants([{ role, scopeId: GROUP }]);
      const drawn = visibleGroupNodes(permissions).some((node) => node.segment === 'dues');
      expect(drawn, role).toBe(permissions.includes('permission.group.dues'));
      expect(drawn, role).toBe(role === 'group.primary_organizer');
    }
  });
});
