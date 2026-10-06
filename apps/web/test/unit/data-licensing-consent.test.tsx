/**
 * The data licensing consent switch (TASK-106r · `MON-3`; PRD §12 q1117).
 *
 * The switch draws whether a release made now would count the person — the
 * API's `included`, which is `dataLicensingIncludes(basis, granted)` — and
 * its sentence says whether that is their own answer or the rule for
 * silence, for every basis × answer. The action stores exactly what the
 * switch shows (on = yes, off = no), sends nothing without CSRF or a session,
 * and words a 5xx as "nothing changed". Every sentence is in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DATA_LICENSING_CONSENT_BASES,
  dataLicensingIncludes,
  type DataLicensingConsent,
} from '@jeiger/contracts';

const state = vi.hoisted(() => ({
  csrf: true,
  token: 'token' as string | undefined,
  calls: [] as Record<string, unknown>[],
  answer: undefined as unknown,
  failure: undefined as unknown,
}));

vi.mock('@/lib/server/csrf', () => {
  class CsrfError extends Error {}
  return {
    CsrfError,
    CSRF_FIELD: 'csrf',
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => {
      if (!state.csrf) throw new CsrfError('That form has expired. Reload the page.');
    },
  };
});
vi.mock('@/lib/server/session', () => ({ accessToken: async () => state.token }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    apiFetch: async (request: Record<string, unknown>) => {
      state.calls.push(request);
      if (state.failure !== undefined) throw state.failure;
      return state.answer;
    },
  };
});

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const { setDataLicensingConsentAction } = await import('@/actions/data-licensing.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { DataLicensingConsentSwitch, consentStateOf } =
  await import('@/components/settings/data-licensing-consent');

// Radix's switch measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

afterEach(cleanup);

beforeEach(() => {
  state.csrf = true;
  state.token = 'token';
  state.calls = [];
  state.answer = undefined;
  state.failure = undefined;
});

const ANSWERS = [true, false, null] as const;

function consent(
  basis: DataLicensingConsent['basis'],
  granted: boolean | null,
): DataLicensingConsent {
  return {
    granted,
    decidedAt: granted === null ? null : '2026-10-06T10:00:00.000Z',
    basis,
    included: dataLicensingIncludes(basis, granted),
  };
}

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

describe('the switch', () => {
  it('shows whether a release would count you, and says why, for every basis and answer', () => {
    for (const basis of DATA_LICENSING_CONSENT_BASES) {
      for (const granted of ANSWERS) {
        const initial = consent(basis, granted);
        render(
          <NextIntlClientProvider locale="en" messages={en}>
            <DataLicensingConsentSwitch csrf="token" initial={initial} />
          </NextIntlClientProvider>,
        );
        const control = screen.getByRole('switch', { name: en.settings.dataLicensing.label });
        expect(control.getAttribute('aria-checked'), `${basis} ${granted}`).toBe(
          String(initial.included),
        );
        const sentence = screen.getByTestId('data-licensing-consent-state');
        const expected =
          granted === true
            ? 'said_yes'
            : granted === false
              ? 'said_no'
              : basis === 'opt_in'
                ? 'silent_opt_in'
                : 'silent_opt_out';
        expect(sentence.getAttribute('data-state')).toBe(expected);
        expect(sentence.textContent).toBe(en.settings.dataLicensing.states[expected]);
        cleanup();
      }
    }
  });

  it('never says somebody answered when they did not', () => {
    for (const basis of DATA_LICENSING_CONSENT_BASES) {
      expect(consentStateOf({ basis, granted: null })).toMatch(/^silent_/u);
      expect(consentStateOf({ basis, granted: true })).toBe('said_yes');
      expect(consentStateOf({ basis, granted: false })).toBe('said_no');
    }
  });
});

describe('the action', () => {
  it('stores yes when the switch is on and no when it is off', async () => {
    state.answer = consent('opt_in', true);
    expect(
      await setDataLicensingConsentAction(undefined, formOf({ csrf: 'x', granted: 'on' })),
    ).toMatchObject({ ok: true, data: { granted: true, included: true } });
    state.answer = consent('opt_in', false);
    expect(await setDataLicensingConsentAction(undefined, formOf({ csrf: 'x' }))).toMatchObject({
      ok: true,
      data: { granted: false },
    });
    expect(state.calls).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/me/data-licensing/consent',
        body: { granted: true },
        accessToken: 'token',
      }),
      expect.objectContaining({ method: 'PUT', body: { granted: false } }),
    ]);
  });

  it('sends nothing without the form’s token or a session', async () => {
    state.csrf = false;
    expect(await setDataLicensingConsentAction(undefined, formOf({ granted: 'on' }))).toMatchObject(
      { ok: false, code: 'forbidden' },
    );
    state.csrf = true;
    state.token = undefined;
    expect(await setDataLicensingConsentAction(undefined, formOf({ granted: 'on' }))).toMatchObject(
      { ok: false, code: 'unauthenticated' },
    );
    expect(state.calls).toEqual([]);
  });

  it('words a 5xx as nothing changed, and an answer it cannot read the same way', async () => {
    state.failure = new ApiError(503, {
      code: 'service_unavailable',
      message: 'An unexpected error occurred.',
      fieldErrors: [],
    } as never);
    expect(await setDataLicensingConsentAction(undefined, formOf({ granted: 'on' }))).toMatchObject(
      { ok: false, code: 'unavailable', message: expect.stringMatching(/Nothing changed/u) },
    );
    state.failure = undefined;
    state.answer = { granted: 'yes' };
    expect(await setDataLicensingConsentAction(undefined, formOf({ granted: 'on' }))).toMatchObject(
      { ok: false, code: 'unavailable' },
    );
  });
});

describe('the words', () => {
  it('has every sentence in both languages', () => {
    for (const messages of [en, es]) {
      const block = messages.settings.dataLicensing;
      for (const key of [
        'title',
        'description',
        'label',
        'save',
        'unread',
        'afterwards',
      ] as const) {
        expect(block[key]).toBeTruthy();
      }
      for (const key of ['said_yes', 'said_no', 'silent_opt_in', 'silent_opt_out'] as const) {
        expect(block.states[key]).toBeTruthy();
      }
    }
  });
});
