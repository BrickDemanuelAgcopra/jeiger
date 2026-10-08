/**
 * SDK licences' actions and controls (TASK-107j · `MON-4`): what each action
 * sends and where it lands, that a refusal names its box — in a sentence, not
 * zod's words — before any request, that an API refusal is shown as the API
 * words it, and that each control draws only what the service would accept.
 */

import { render, screen } from '@testing-library/react';
import type { SdkKey, SdkLicence } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => undefined,
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/sdk.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { RevokeSdkKeyButton, SdkLicenceControls, SdkLicenceForm } =
  await import('@/components/sdk/forms');

const LICENCE_ID = '22222222-2222-4222-8222-222222222222';
const PARTNER_ID = '33333333-3333-4333-8333-333333333333';
const KEY_ID = '44444444-4444-4444-8444-444444444444';
const PAGE = `/monetization/api-plans-metering/sdk-licences/licences/${LICENCE_ID}`;

const LICENCE: SdkLicence = {
  id: LICENCE_ID,
  partnerId: PARTNER_ID,
  name: 'Acme engines',
  engines: ['rps', 'reviews'],
  rateLimitPerMinute: 600,
  startsOn: '2026-10-01',
  endsOn: null,
  state: 'draft',
  stateReason: null,
  inForce: false,
  billingStatus: 'current',
  payerUserId: null,
  createdAt: '2026-10-08T00:00:00.000Z',
  updatedAt: '2026-10-08T00:00:00.000Z',
};

const TERMS = {
  name: ' Acme engines ',
  engines: ['reviews', 'rps'],
  rateLimitPerMinute: '600',
  startsOn: '2026-10-01',
  endsOn: '',
} as const;

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

function messages(result: Awaited<ReturnType<typeof actions.createSdkLicenceAction>>) {
  if (result.ok) throw new Error('expected a refusal');
  return Object.fromEntries(result.fieldErrors.map((error) => [error.path, error.message]));
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
});

describe('issuing a licence', () => {
  it('sends the boxes as the write schema reads them, then opens the licence', async () => {
    apiFetch.mockResolvedValue(LICENCE);
    await expect(
      actions.createSdkLicenceAction(undefined, form({ partnerId: PARTNER_ID, ...TERMS })),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=issued`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.api.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/sdk/licences',
        body: {
          partnerId: PARTNER_ID,
          name: 'Acme engines',
          engines: ['rps', 'reviews'],
          rateLimitPerMinute: 600,
          startsOn: '2026-10-01',
          endsOn: null,
        },
      }),
    );
  });

  it('names each bad box in a sentence and sends nothing', async () => {
    const result = await actions.createSdkLicenceAction(
      undefined,
      form({
        partnerId: '',
        name: '',
        rateLimitPerMinute: '1.5',
        startsOn: '2026-10-05',
        endsOn: '2026-10-04',
      }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({
      partnerId: 'Choose the integration partner that holds the licence.',
      name: 'A name of 1 to 120 characters.',
      engines: 'Tick at least one engine.',
      rateLimitPerMinute: 'A whole number of calls a minute, from 1 to 100 000.',
    });
  });

  it('refuses a term that ends before it starts on the last day', async () => {
    const result = await actions.createSdkLicenceAction(
      undefined,
      form({ partnerId: PARTNER_ID, ...TERMS, startsOn: '2026-10-05', endsOn: '2026-10-04' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({
      endsOn: 'The last day it is in force, not before the first — or empty for no end.',
    });
  });

  it('refuses a rate limit over the ceiling', async () => {
    const result = await actions.createSdkLicenceAction(
      undefined,
      form({ partnerId: PARTNER_ID, ...TERMS, rateLimitPerMinute: '100001' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(Object.keys(messages(result))).toEqual(['rateLimitPerMinute']);
  });

  it('shows the API’s refusal as it words it, and does not move', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'A licence is held by a live business integration partner.',
        fieldErrors: [],
        details: { reason: 'not_licensee' },
      }),
    );
    const result = await actions.createSdkLicenceAction(
      undefined,
      form({ partnerId: PARTNER_ID, ...TERMS }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'A licence is held by a live business integration partner.',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('asks the API Plans write key and sends nothing without it', async () => {
    authorise.mockResolvedValue({ ok: false, message: 'Not allowed.', fieldErrors: [] });
    const result = await actions.createSdkLicenceAction(undefined, form({ partnerId: PARTNER_ID }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('terms', () => {
  it('replaces every term, with no licensee in the body', async () => {
    await expect(
      actions.updateSdkLicenceAction(
        undefined,
        form({ licenceId: LICENCE_ID, ...TERMS, endsOn: '2027-09-30' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=saved`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/sdk/licences/${LICENCE_ID}`,
        body: {
          name: 'Acme engines',
          engines: ['rps', 'reviews'],
          rateLimitPerMinute: 600,
          startsOn: '2026-10-01',
          endsOn: '2027-09-30',
        },
      }),
    );
  });

  it('draws the stored terms, the engines ticked, and no licensee box', () => {
    render(<SdkLicenceForm licence={LICENCE} csrfField={null} />);
    const form = screen.getByRole('form', { name: 'Terms of Acme engines' });
    const sent = new FormData(form as HTMLFormElement);
    expect(sent.get('licenceId')).toBe(LICENCE_ID);
    expect(sent.get('name')).toBe('Acme engines');
    expect(sent.getAll('engines')).toEqual(['rps', 'reviews']);
    expect(sent.get('rateLimitPerMinute')).toBe('600');
    expect(sent.get('endsOn')).toBe('');
    expect(sent.has('partnerId')).toBe(false);
  });
});

describe('the standing', () => {
  it('refuses a suspension or an end without a reason before any request', async () => {
    for (const action of ['suspend', 'end'] as const) {
      const result = await actions.transitionSdkLicenceAction(
        undefined,
        form({ licenceId: LICENCE_ID, action, reason: '  ' }),
      );
      expect(result).toMatchObject({
        ok: false,
        message: `To ${action} a licence, give a reason.`,
      });
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends an end with its reason, and an activation with none', async () => {
    await expect(
      actions.transitionSdkLicenceAction(
        undefined,
        form({ licenceId: LICENCE_ID, action: 'end', reason: ' Contract over ' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=ended`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/sdk/licences/${LICENCE_ID}/status`,
        body: { action: 'end', reason: 'Contract over' },
      }),
    );
    await expect(
      actions.transitionSdkLicenceAction(
        undefined,
        form({ licenceId: LICENCE_ID, action: 'activate' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=activated`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { action: 'activate', reason: null } }),
    );
  });

  it('refuses a move the page never offers', async () => {
    const result = await actions.transitionSdkLicenceAction(
      undefined,
      form({ licenceId: LICENCE_ID, action: 'retire' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('draws the reason box exactly when a move needing one is offered', () => {
    const { unmount } = render(
      <SdkLicenceControls licenceId={LICENCE_ID} actions={['activate']} csrfField={null} />,
    );
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy();
    expect(screen.queryByLabelText('Reason')).toBeNull();
    unmount();
    render(
      <SdkLicenceControls licenceId={LICENCE_ID} actions={['suspend', 'end']} csrfField={null} />,
    );
    expect(screen.getByLabelText('Reason')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
  });

  it('draws nothing when nothing is offered', () => {
    const { container } = render(
      <SdkLicenceControls licenceId={LICENCE_ID} actions={[]} csrfField={null} />,
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('keys', () => {
  const KEY: SdkKey = {
    id: KEY_ID,
    licenceId: LICENCE_ID,
    name: 'production',
    prefix: 'jsk_AbCd',
    allowedCidrs: [],
    status: 'active',
    lastUsedAt: null,
    createdAt: '2026-10-08T00:00:00.000Z',
    revokedAt: null,
  };

  it('revokes the key on its licence and lands on the licence', async () => {
    await expect(
      actions.revokeSdkKeyAction(undefined, form({ licenceId: LICENCE_ID, keyId: KEY_ID })),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=key_revoked`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.api.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/sdk/licences/${LICENCE_ID}/keys/${KEY_ID}/revoke`,
      }),
    );
  });

  it('shows already_revoked as the API words it', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'That key is already revoked.',
        fieldErrors: [],
        details: { reason: 'already_revoked' },
      }),
    );
    const result = await actions.revokeSdkKeyAction(
      undefined,
      form({ licenceId: LICENCE_ID, keyId: KEY_ID }),
    );
    expect(result).toMatchObject({ ok: false, message: 'That key is already revoked.' });
  });

  it('refuses an unidentifiable key before any request', async () => {
    const result = await actions.revokeSdkKeyAction(
      undefined,
      form({ licenceId: LICENCE_ID, keyId: 'jsk_secret' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends the key and its licence from the button', () => {
    render(<RevokeSdkKeyButton sdkKey={KEY} csrfField={null} />);
    const sent = new FormData(
      screen.getByRole('form', { name: 'Revoke production' }) as HTMLFormElement,
    );
    expect(sent.get('licenceId')).toBe(LICENCE_ID);
    expect(sent.get('keyId')).toBe(KEY_ID);
  });
});

describe('what the actions file offers', () => {
  it('has no action that mints a key or writes a bill', () => {
    expect(Object.keys(actions).sort()).toEqual([
      'createSdkLicenceAction',
      'revokeSdkKeyAction',
      'transitionSdkLicenceAction',
      'updateSdkLicenceAction',
    ]);
  });
});
