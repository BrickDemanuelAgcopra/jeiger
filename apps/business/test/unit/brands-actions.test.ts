/**
 * The White-label brands section's writes (TASK-107f), with the guard and the
 * API stubbed: the permission each asks (`permission.brand.manage`, what every
 * operator route asks — PRD §12 q1174), what each sends and where, where it
 * lands, how a refusal keeps the module's reason as its code, and that a box
 * the contracts rule refuses — or an id that is not one — sends nothing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrandDomain, BrandFeatureSet, BrandSettings } from '@jeiger/contracts';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true, auth: { token: 'token' } }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const revalidatePath = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/brands.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const BRAND = '00000000-0000-4000-8000-000000000002';
const DOMAIN = '00000000-0000-4000-8000-000000000003';
const MANAGE = 'permission.brand.manage';
const API = `/businesses/${BUSINESS}/brands/${BRAND}`;
const LANDING = `/b/${BUSINESS}/brands/${BRAND}`;

const domain: BrandDomain = {
  id: DOMAIN,
  brandId: BRAND,
  hostname: 'shop.example.com',
  state: 'pending',
  challengeName: '_jeiger-brand.shop.example.com',
  challengeValue: 'jeiger-brand-verification=abc',
  verifiedAt: null,
  createdAt: '2026-10-08T10:00:00.000Z',
};
const settings: BrandSettings = { brandId: BRAND, items: [] };
const features: BrandFeatureSet = { brandId: BRAND, disabled: ['calls'] };

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

const at: readonly (readonly [string, string])[] = [
  ['businessId', BUSINESS],
  ['brandId', BRAND],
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
});

describe('domains', () => {
  it('claims a hostname lower-cased and lands with ?done=domain_claimed', async () => {
    apiFetch.mockResolvedValueOnce(domain);
    await expect(
      actions.claimBrandDomain(undefined, formOf([...at, ['hostname', ' Shop.Example.com ']])),
    ).rejects.toThrow(`NEXT_REDIRECT ${LANDING}?done=domain_claimed`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, MANAGE);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/domains`,
        body: { hostname: 'shop.example.com' },
        accessToken: 'token',
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(LANDING);
  });

  it('sends nothing for a hostname the schema refuses', async () => {
    expect(
      await actions.claimBrandDomain(
        undefined,
        formOf([...at, ['hostname', 'https://x.example/']]),
      ),
    ).toMatchObject({ ok: false, code: 'domain_invalid' });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the module’s reason — and the switch’s step — as the code', async () => {
    const form = formOf([...at, ['hostname', 'shop.example.com']]);
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'hostname_taken'));
    expect(await actions.claimBrandDomain(undefined, form)).toMatchObject({
      ok: false,
      code: 'hostname_taken',
    });
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'flag'));
    expect(await actions.claimBrandDomain(undefined, form)).toMatchObject({
      ok: false,
      code: 'flag',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('verifies, keeping not_verified, and removes with a DELETE', async () => {
    const form = formOf([...at, ['domainId', DOMAIN]]);
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'not_verified'));
    expect(await actions.verifyBrandDomain(undefined, form)).toMatchObject({
      ok: false,
      code: 'not_verified',
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/domains/${DOMAIN}/verify`,
        body: {},
      }),
    );
    apiFetch.mockResolvedValueOnce({ ...domain, state: 'verified' });
    await expect(actions.verifyBrandDomain(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT ${LANDING}?done=domain_verified`,
    );

    apiFetch.mockResolvedValueOnce(undefined);
    await expect(actions.removeBrandDomain(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT ${LANDING}?done=domain_removed`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `${API}/domains/${DOMAIN}` }),
    );
    expect(authorise).toHaveBeenCalledTimes(3);
  });
});

describe('the theme', () => {
  it('sends a box as its key’s schema reads it, and lands with ?done=setting_saved', async () => {
    apiFetch.mockResolvedValueOnce(settings);
    await expect(
      actions.saveBrandSetting(
        undefined,
        formOf([
          ...at,
          ['key', 'site.brand_colors'],
          ['value', 'brand = #FF5A1F\nsurface: #ffffff'],
        ]),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${LANDING}?done=setting_saved`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, MANAGE);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `${API}/settings/site.brand_colors`,
        body: { value: { brand: '#ff5a1f', surface: '#ffffff' } },
      }),
    );
  });

  it('sends nothing for a refused box or a key that is not a theme setting', async () => {
    expect(
      await actions.saveBrandSetting(
        undefined,
        formOf([...at, ['key', 'site.brand_colors'], ['value', 'brand = red']]),
      ),
    ).toMatchObject({ ok: false, code: 'theme_invalid' });
    expect(
      await actions.saveBrandSetting(
        undefined,
        formOf([...at, ['key', 'rps.best_of'], ['value', '5']]),
      ),
    ).toMatchObject({ ok: false, code: 'not_operator_setting' });
    expect(
      await actions.resetBrandSetting(
        undefined,
        formOf([...at, ['key', 'brand.disabled_features']]),
      ),
    ).toMatchObject({ ok: false, code: 'not_operator_setting' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('puts a setting back with a DELETE, keeping invalid_transition on a retired brand', async () => {
    const form = formOf([...at, ['key', 'site.name']]);
    apiFetch.mockResolvedValueOnce(settings);
    await expect(actions.resetBrandSetting(undefined, form)).rejects.toThrow(
      `NEXT_REDIRECT ${LANDING}?done=setting_reset`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `${API}/settings/site.name` }),
    );
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'invalid_transition'));
    expect(await actions.resetBrandSetting(undefined, form)).toMatchObject({
      ok: false,
      code: 'invalid_transition',
    });
  });
});

describe('the feature set', () => {
  it('replaces the set with the ticked boxes, and an empty one with none', async () => {
    apiFetch.mockResolvedValueOnce(features);
    await expect(
      actions.saveBrandFeatures(undefined, formOf([...at, ['disabled', 'calls']])),
    ).rejects.toThrow(`NEXT_REDIRECT ${LANDING}?done=features_saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `${API}/features`,
        body: { disabled: ['calls'] },
      }),
    );
    apiFetch.mockResolvedValueOnce({ ...features, disabled: [] });
    await expect(actions.saveBrandFeatures(undefined, formOf(at))).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(expect.objectContaining({ body: { disabled: [] } }));
  });

  it('sends nothing for a flag JEIGER does not have', async () => {
    expect(
      await actions.saveBrandFeatures(undefined, formOf([...at, ['disabled', 'no_such_flag']])),
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('every action', () => {
  it('refuses a form whose ids are not ids, before the guard', async () => {
    const bad = formOf([
      ['businessId', 'nope'],
      ['brandId', BRAND],
      ['domainId', DOMAIN],
      ['hostname', 'shop.example.com'],
      ['key', 'site.name'],
      ['value', 'Acme'],
    ]);
    for (const action of [
      actions.claimBrandDomain,
      actions.verifyBrandDomain,
      actions.removeBrandDomain,
      actions.saveBrandSetting,
      actions.resetBrandSetting,
      actions.saveBrandFeatures,
    ]) {
      expect(await action(undefined, bad)).toMatchObject({ ok: false, code: 'not_found' });
    }
    expect(await actions.verifyBrandDomain(undefined, formOf(at))).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('stops at the guard: nothing is sent without permission.brand.manage', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: `You do not hold ${MANAGE}, which this action requires.`,
      fieldErrors: [],
      code: 'forbidden',
    } as never);
    expect(
      await actions.saveBrandFeatures(undefined, formOf([...at, ['disabled', 'calls']])),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('exports exactly the six writes the section draws — no move of the brand', () => {
    expect(Object.keys(actions).toSorted()).toEqual([
      'claimBrandDomain',
      'removeBrandDomain',
      'resetBrandSetting',
      'saveBrandFeatures',
      'saveBrandSetting',
      'verifyBrandDomain',
    ]);
  });
});
