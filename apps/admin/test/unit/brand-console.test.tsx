/**
 * White-label Brands' actions and controls (TASK-107e · `MON-4`): what each
 * action sends and where it lands, that a refusal names its box — in a
 * sentence, not zod's words — before any request, that an API refusal is
 * shown as the API words it, and that each control draws only what the
 * service would accept.
 */

import { render, screen } from '@testing-library/react';
import type { BrandDomain, BrandSetting } from '@jeiger/contracts';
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

const actions = await import('@/actions/brands.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { BrandControls, DomainControls, FeatureSetForm, ThemeSettingForm } =
  await import('@/components/brands/forms');

const BRAND_ID = '22222222-2222-4222-8222-222222222222';
const PARTNER_ID = '33333333-3333-4333-8333-333333333333';
const DOMAIN_ID = '44444444-4444-4444-8444-444444444444';
const PAYOUT_ID = '55555555-5555-4555-8555-555555555555';
const PAGE = `/monetization/white-label-brands/brands/${BRAND_ID}`;

const BRAND = {
  id: BRAND_ID,
  slug: 'acme',
  name: 'Acme Dating',
  state: 'draft',
  stateReason: null,
  operatorPartnerId: PARTNER_ID,
  defaultCountry: 'GB',
  createdAt: '2026-10-08T00:00:00.000Z',
  updatedAt: '2026-10-08T00:00:00.000Z',
};

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

function messages(result: Awaited<ReturnType<typeof actions.createBrandAction>>) {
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

describe('registering a brand', () => {
  it('sends the boxes as the write schema reads them, then opens the brand', async () => {
    apiFetch.mockResolvedValue(BRAND);
    await expect(
      actions.createBrandAction(
        undefined,
        form({
          slug: 'acme',
          name: ' Acme Dating ',
          operatorPartnerId: PARTNER_ID,
          defaultCountry: 'gb',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=registered`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.finance.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/brands',
        body: {
          slug: 'acme',
          name: 'Acme Dating',
          operatorPartnerId: PARTNER_ID,
          defaultCountry: 'GB',
        },
      }),
    );
  });

  it('names each bad box in a sentence and sends nothing', async () => {
    const result = await actions.createBrandAction(
      undefined,
      form({ slug: 'Acme Dating', name: '', operatorPartnerId: '', defaultCountry: 'Britain' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({
      slug: 'Lower-case letters, digits and hyphens, starting with a letter or digit; at most 64.',
      name: 'A name of 1 to 120 characters.',
      operatorPartnerId: 'Choose the brand partner that operates it.',
      defaultCountry: 'A two-letter country code, e.g. GB.',
    });
  });

  it('shows the API’s refusal as it words it, and does not move', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'A brand with that slug exists, or existed.',
        fieldErrors: [],
        details: { reason: 'slug_taken' },
      }),
    );
    const result = await actions.createBrandAction(
      undefined,
      form({ slug: 'acme', name: 'Acme', operatorPartnerId: PARTNER_ID, defaultCountry: 'GB' }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'A brand with that slug exists, or existed.',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('asks the finance key and sends nothing without it', async () => {
    authorise.mockResolvedValue({ ok: false, message: 'Not allowed.', fieldErrors: [] });
    const result = await actions.createBrandAction(undefined, form({ slug: 'acme' }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the standing', () => {
  it('refuses a suspension without a reason before any request', async () => {
    const result = await actions.transitionBrandAction(
      undefined,
      form({ brandId: BRAND_ID, action: 'suspend', reason: '  ' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, message: 'To suspend a brand, give a reason.' });
  });

  it('sends a retirement with its reason, and an activation with none', async () => {
    await expect(
      actions.transitionBrandAction(
        undefined,
        form({ brandId: BRAND_ID, action: 'retire', reason: ' Contract ended ' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=retired`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/brands/${BRAND_ID}/status`,
        body: { action: 'retire', reason: 'Contract ended' },
      }),
    );
    await expect(
      actions.transitionBrandAction(undefined, form({ brandId: BRAND_ID, action: 'activate' })),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=activated`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { action: 'activate', reason: null } }),
    );
  });

  it('edits the name and country, upper-casing the country', async () => {
    await expect(
      actions.updateBrandAction(
        undefined,
        form({ brandId: BRAND_ID, name: 'Acme', defaultCountry: 'ie' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=saved`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/brands/${BRAND_ID}`,
        body: { name: 'Acme', defaultCountry: 'IE' },
      }),
    );
  });

  it('draws the reason box exactly when a move needing one is offered', () => {
    const { unmount } = render(
      <BrandControls brandId={BRAND_ID} actions={['activate']} csrfField={null} />,
    );
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy();
    expect(screen.queryByLabelText('Reason')).toBeNull();
    unmount();
    render(<BrandControls brandId={BRAND_ID} actions={['suspend', 'retire']} csrfField={null} />);
    expect(screen.getByLabelText('Reason')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
  });
});

describe('domains', () => {
  it('claims a hostname in its stored form', async () => {
    await expect(
      actions.addBrandDomainAction(
        undefined,
        form({ brandId: BRAND_ID, hostname: ' Date.Acme.Example ' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=domain_claimed`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/brands/${BRAND_ID}/domains`,
        body: { hostname: 'date.acme.example' },
      }),
    );
  });

  it('refuses what is not a hostname on its box', async () => {
    const result = await actions.addBrandDomainAction(
      undefined,
      form({ brandId: BRAND_ID, hostname: 'https://acme.example/path' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({
      hostname: 'A hostname such as shop.example.com — no scheme, port or path.',
    });
  });

  it('verifies and removes by id, and shows a challenge not yet published as worded', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'No TXT record jeiger-verify=abc at _jeiger-verify.date.acme.example yet.',
        fieldErrors: [],
        details: { reason: 'not_verified' },
      }),
    );
    const refused = await actions.verifyBrandDomainAction(
      undefined,
      form({ brandId: BRAND_ID, domainId: DOMAIN_ID }),
    );
    expect(refused).toMatchObject({
      ok: false,
      message: 'No TXT record jeiger-verify=abc at _jeiger-verify.date.acme.example yet.',
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/brands/${BRAND_ID}/domains/${DOMAIN_ID}/verify`,
      }),
    );
    await expect(
      actions.removeBrandDomainAction(undefined, form({ brandId: BRAND_ID, domainId: DOMAIN_ID })),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=domain_removed`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/admin/brands/${BRAND_ID}/domains/${DOMAIN_ID}`,
      }),
    );
  });

  it('draws Verify only on a pending domain', () => {
    const domain: BrandDomain = {
      id: DOMAIN_ID,
      brandId: BRAND_ID,
      hostname: 'date.acme.example',
      state: 'pending',
      challengeName: '_jeiger-verify.date.acme.example',
      challengeValue: 'jeiger-verify=abc',
      verifiedAt: null,
      createdAt: '2026-10-08T00:00:00.000Z',
    };
    const { unmount } = render(<DomainControls domain={domain} csrfField={null} />);
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
    unmount();
    render(
      <DomainControls
        domain={{ ...domain, state: 'verified', verifiedAt: '2026-10-08T01:00:00.000Z' }}
        csrfField={null}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('the theme', () => {
  const settingPath = (key: string) => `/admin/brands/${BRAND_ID}/settings/${key}`;

  it('sends colours as the catalogue’s record, and an empty logo as null', async () => {
    await expect(
      actions.saveBrandSettingAction(
        undefined,
        form({
          brandId: BRAND_ID,
          key: 'site.brand_colors',
          intent: 'save',
          value: 'brand = #FF5A1F\nsurface = #ffffff',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=setting_saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: settingPath('site.brand_colors'),
        body: { value: { brand: '#ff5a1f', surface: '#ffffff' } },
      }),
    );
    await expect(
      actions.saveBrandSettingAction(
        undefined,
        form({ brandId: BRAND_ID, key: 'site.logo_url', intent: 'save', value: '' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: settingPath('site.logo_url'), body: { value: null } }),
    );
  });

  it('names a bad line on the box and sends nothing', async () => {
    const result = await actions.saveBrandSettingAction(
      undefined,
      form({ brandId: BRAND_ID, key: 'site.brand_colors', intent: 'save', value: 'brand = red' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({ value: 'Line 1: “red” is not a #rrggbb colour.' });
  });

  it('puts a setting back with a DELETE, and refuses a key that is not a theme setting', async () => {
    await expect(
      actions.saveBrandSettingAction(
        undefined,
        form({ brandId: BRAND_ID, key: 'site.name', intent: 'reset', value: 'ignored' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=setting_reset`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'DELETE', path: settingPath('site.name') }),
    );
    apiFetch.mockClear();
    const result = await actions.saveBrandSettingAction(
      undefined,
      form({ brandId: BRAND_ID, key: 'rps.best_of', intent: 'save', value: '5' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('puts the API’s schema refusal on the one box', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'That is not a value site.name accepts.',
        fieldErrors: [],
        details: { reason: 'invalid', fieldErrors: [{ path: '', message: 'Too big' }] },
      }),
    );
    const result = await actions.saveBrandSettingAction(
      undefined,
      form({ brandId: BRAND_ID, key: 'site.name', intent: 'save', value: 'Acme' }),
    );
    expect(messages(result)).toEqual({ value: 'Too big' });
  });

  it('offers JEIGER’s value back only for the brand’s own row', () => {
    const own: BrandSetting = { key: 'site.name', overridden: true, value: 'Acme' };
    const { unmount } = render(
      <ThemeSettingForm brandId={BRAND_ID} setting={own} csrfField={null} />,
    );
    expect(screen.getByLabelText('Site name')).toHaveProperty('value', 'Acme');
    expect(screen.getByRole('button', { name: 'Use JEIGER’s value' })).toBeTruthy();
    unmount();
    render(
      <ThemeSettingForm
        brandId={BRAND_ID}
        setting={{ key: 'site.brand_colors', overridden: false, value: { brand: '#000000' } }}
        csrfField={null}
      />,
    );
    expect(screen.getByLabelText('Colours')).toHaveProperty('value', 'brand = #000000');
    expect(screen.queryByRole('button', { name: 'Use JEIGER’s value' })).toBeNull();
  });
});

describe('the feature set', () => {
  it('sends the ticked flags and refuses one not catalogued', async () => {
    await expect(
      actions.saveBrandFeaturesAction(
        undefined,
        form({ brandId: BRAND_ID, disabled: ['calls', 'rps_challenge'] }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${PAGE}?done=features_saved`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/brands/${BRAND_ID}/features`,
        body: { disabled: ['calls', 'rps_challenge'] },
      }),
    );
    apiFetch.mockClear();
    const result = await actions.saveBrandFeaturesAction(
      undefined,
      form({ brandId: BRAND_ID, disabled: ['no_such_flag'] }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(messages(result)).toEqual({ disabled: 'Each flag once, from the list.' });
  });

  it('sends an empty set when nothing is ticked', async () => {
    await expect(
      actions.saveBrandFeaturesAction(undefined, form({ brandId: BRAND_ID })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenCalledWith(expect.objectContaining({ body: { disabled: [] } }));
  });

  it('ticks the stored set and says which flags are off for everyone', () => {
    render(
      <FeatureSetForm
        brandId={BRAND_ID}
        flags={[
          { key: 'calls', description: 'Calls.', offEverywhere: false },
          { key: 'rps_challenge', description: 'Challenges.', offEverywhere: true },
        ]}
        disabled={['calls']}
        csrfField={null}
      />,
    );
    expect(screen.getByRole('checkbox', { name: /^calls/u })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: /^rps_challenge/u })).toHaveProperty(
      'checked',
      false,
    );
    expect(screen.getByText(/Challenges\. Already off for everyone\./u)).toBeTruthy();
  });
});

describe('payouts', () => {
  it('retries by id and lands on the payout', async () => {
    apiFetch.mockResolvedValue({
      id: PAYOUT_ID,
      brandId: BRAND_ID,
      partnerId: PARTNER_ID,
      currency: 'GBP',
      amountMinor: 45,
      status: 'failed',
      attempts: 2,
      lastError: 'no_payout_account',
      createdAt: '2026-10-08T00:00:00.000Z',
      paidAt: null,
      lines: [],
    });
    await expect(
      actions.retryBrandPayoutAction(undefined, form({ payoutId: PAYOUT_ID })),
    ).rejects.toThrow(
      `NEXT_REDIRECT /monetization/white-label-brands/payouts/${PAYOUT_ID}?done=retried`,
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/brand-payouts/${PAYOUT_ID}/retry`,
      }),
    );
  });

  it('shows not_retryable as worded', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'Only a failed payout is tried again.',
        fieldErrors: [],
        details: { reason: 'not_retryable' },
      }),
    );
    const result = await actions.retryBrandPayoutAction(undefined, form({ payoutId: PAYOUT_ID }));
    expect(result).toMatchObject({ ok: false, message: 'Only a failed payout is tried again.' });
  });
});
