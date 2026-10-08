/**
 * The White-label brands section's rules (TASK-107f · `MON-4`).
 *
 * The node is held to the permission every operator route asks in the API
 * controller's own source (thirteen routes, no `@Requires`), and the roles
 * that see it are read off the shipped RBAC catalogue. What is writable is
 * held to the services' own `retired` refusals; the theme boxes to the
 * contracts list and their problems to both catalogues; the revenue window to
 * `BrandRevenueQuerySchema`; and every state, refusal, outcome and payout
 * failure is worded in both catalogues. Rendered forms say a refused box
 * before any request and send what `new FormData(form)` reads back.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BRAND_DOMAIN_STATES,
  BRAND_OPERATOR_SETTINGS,
  BRAND_PAYOUT_STATUSES,
  BRAND_REJECTIONS,
  BRAND_REVENUE_MAX_DAYS,
  BRAND_REV_SHARE_ENTRY_KINDS,
  BRAND_STATES,
  BrandRevenueQuerySchema,
  FLAG_KEYS,
  brandThemeValueOf,
  permissionsForGrants,
  type BrandSetting,
} from '@jeiger/contracts';

const actions = vi.hoisted(() => {
  const idle = () => vi.fn(async (_previous: unknown, _form: FormData) => undefined);
  return {
    claimBrandDomain: idle(),
    verifyBrandDomain: idle(),
    removeBrandDomain: idle(),
    saveBrandSetting: idle(),
    resetBrandSetting: idle(),
    saveBrandFeatures: idle(),
  };
});
vi.mock('@/actions/brands.actions', () => actions);

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import {
  DomainClaimForm,
  DomainControls,
  FeatureSetForm,
  ThemeSettingForm,
} from '@/components/brands/brand-forms';
import {
  BRANDS_PERMISSION,
  BRAND_OUTCOMES,
  BRAND_REFUSALS,
  BRAND_TONES,
  DEFAULT_WINDOW_DAYS,
  DOMAIN_TONES,
  PAYOUT_TONES,
  THEME_SEGMENTS,
  THEME_SETTINGS,
  brandOutcomeOf,
  brandPath,
  brandRefusalKey,
  brandReportsPath,
  brandWritable,
  brandsPath,
  domainVerifiable,
  parseDomainForm,
  parseFeatureForm,
  parseThemeForm,
  payoutAccountPath,
  payoutErrorKey,
  revenueWindowOf,
  themeProblemMessage,
} from '@/lib/brands-view';
import { NAV_NODES, visibleNodes } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const BRAND = '66666666-2222-4333-8444-555555555555';
const DOMAIN = '77777777-2222-4333-8444-555555555555';
const API = resolve(import.meta.dirname, '../../../api/src/modules/monetization/brands');
const CONTROLLER = resolve(API, 'business-brands.controller.ts');

type Catalogue = Record<string, unknown>;
const catalogues: Readonly<Record<string, Catalogue>> = {
  en: messages as unknown as Catalogue,
  es: esMessages as unknown as Catalogue,
};

function at(catalogue: Catalogue, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      catalogue,
    );
}

function worded(path: string): void {
  for (const [name, catalogue] of Object.entries(catalogues)) {
    expect(typeof at(catalogue, path), `${name}: ${path}`).toBe('string');
  }
}

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

/** Every route of the controller and the permission constant decorated after it. */
function routesOf(source: string): { method: string; path: string; permission: string }[] {
  const routes: { method: string; path: string; permission: string }[] = [];
  // A bare `@Get()` matches too (TASK-107e's rule), or the count fails rather than a route going unread.
  const pattern =
    /@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)[\s\S]*?@RequiresPermission\((\w+)/gu;
  for (const match of source.matchAll(pattern)) {
    routes.push({ method: match[1] ?? '', path: match[2] ?? '', permission: match[3] ?? '' });
  }
  return routes;
}

const segments = (role: string): readonly string[] =>
  visibleNodes(permissionsForGrants([{ role, scopeId: null }])).map((node) => node.segment);

beforeEach(() => {
  for (const action of Object.values(actions)) action.mockClear();
});

describe('the node', () => {
  it('is drawn on what every operator route asks, and nothing is gated by plan', () => {
    const source = readFileSync(CONTROLLER, 'utf8');
    expect(source).toContain(`const MANAGE = '${BRANDS_PERMISSION}' as const;`);
    expect(source).not.toMatch(/^\s*@Requires\(/mu);
    const routes = routesOf(source);
    expect(routes.length).toBe(13);
    for (const route of routes) {
      expect(route.permission, `${route.method} ${route.path}`).toBe('MANAGE');
    }
    // The six writes this section draws, and nothing that moves a brand (JEIGER's, /admin/brands).
    expect(routes.filter((route) => route.method !== 'Get').map((route) => route.path)).toEqual([
      ':brandId/settings/:key',
      ':brandId/settings/:key',
      ':brandId/features',
      ':brandId/domains',
      ':brandId/domains/:domainId/verify',
      ':brandId/domains/:domainId',
    ]);
    expect(source).not.toMatch(/'[^']*status'/u);

    expect(NAV_NODES.find((node) => node.segment === 'brands')).toMatchObject({
      permission: BRANDS_PERMISSION,
      messageKey: 'nav.brands',
      task: 'TASK-107f',
      built: true,
    });
    worded('nav.brands');
  });

  it('is drawn for the Owner and Administrator alone (PRD §12 q1174)', () => {
    for (const role of ['business.owner', 'business.administrator']) {
      expect(segments(role), role).toContain('brands');
    }
    for (const role of [
      'business.manager',
      'business.marketing',
      'business.analyst',
      'business.billing_only',
      'business.customer_service',
      'business.restaurant_host',
    ]) {
      expect(segments(role), role).not.toContain('brands');
    }
  });

  it('has its paths under the business, and the payout account on Billing', () => {
    expect(brandsPath(BUSINESS)).toBe(`/b/${BUSINESS}/brands`);
    expect(brandPath(BUSINESS, BRAND)).toBe(`/b/${BUSINESS}/brands/${BRAND}`);
    expect(brandReportsPath(BUSINESS, BRAND)).toBe(`/b/${BUSINESS}/brands/${BRAND}/reports`);
    expect(payoutAccountPath(BUSINESS)).toBe(`/b/${BUSINESS}/billing`);
  });
});

describe('what is drawn', () => {
  it('writes nothing on a retired brand — what both services refuse', () => {
    for (const state of BRAND_STATES) expect(brandWritable(state), state).toBe(state !== 'retired');
    for (const file of ['brand-domains.service.ts', 'brand-settings.service.ts']) {
      expect(readFileSync(resolve(API, file), 'utf8'), file).toMatch(
        /brand\.state === 'retired'\) \{\s*throw new BrandRejectedError\('invalid_transition'/u,
      );
    }
  });

  it('verifies only a pending domain', () => {
    for (const state of BRAND_DOMAIN_STATES) {
      expect(domainVerifiable(state), state).toBe(state === 'pending');
    }
  });

  it('words every state, domain state, payout status and entry kind in both catalogues', () => {
    for (const state of BRAND_STATES) {
      expect(BRAND_TONES[state]).toBeDefined();
      worded(`brands.states.${state}`);
      worded(`brands.stateText.${state}`);
    }
    for (const state of BRAND_DOMAIN_STATES) {
      expect(DOMAIN_TONES[state]).toBeDefined();
      worded(`brands.domains.states.${state}`);
    }
    for (const status of BRAND_PAYOUT_STATUSES) {
      expect(PAYOUT_TONES[status]).toBeDefined();
      worded(`brands.payouts.statuses.${status}`);
    }
    for (const kind of BRAND_REV_SHARE_ENTRY_KINDS) worded(`brands.payouts.kinds.${kind}`);
  });

  it('words a payout failure the service names, and any other as the refusal', () => {
    expect(payoutErrorKey(null)).toBeUndefined();
    expect(payoutErrorKey('no_payout_account')).toBe('payouts.errors.no_payout_account');
    expect(payoutErrorKey('operator_not_active')).toBe('payouts.errors.operator_not_active');
    expect(payoutErrorKey('Your card was declined.')).toBe('payouts.errors.other');
    for (const reason of ['no_payout_account', 'operator_not_active', 'other']) {
      worded(`brands.payouts.errors.${reason}`);
    }
  });
});

describe('the theme', () => {
  it('draws a box per operator setting, each worded in both catalogues', () => {
    expect(THEME_SETTINGS).toEqual(BRAND_OPERATOR_SETTINGS);
    for (const key of BRAND_OPERATOR_SETTINGS) {
      const segment = THEME_SEGMENTS[key];
      worded(`brands.theme.settings.${segment}.label`);
      worded(`brands.theme.settings.${segment}.hint`);
      worded(`brands.theme.problems.refused.${segment}`);
    }
  });

  it('words every problem the contracts reader can return', () => {
    const problems = [
      brandThemeValueOf('site.brand_colors', 'Brand Name = #000000'),
      brandThemeValueOf('site.brand_colors', 'brand = red'),
      brandThemeValueOf('site.brand_colors', 'brand=#ffffff\nbrand=#000000'),
      brandThemeValueOf('site.name', ''),
    ];
    const kinds = new Set<string>();
    for (const read of problems) {
      expect(read.ok).toBe(false);
      if (read.ok) continue;
      kinds.add(read.problem.kind);
      worded(`brands.theme.problems.${themeProblemMessage('site.name', read.problem).key}`);
    }
    expect([...kinds]).toEqual(['line_shape', 'not_a_colour', 'token_twice', 'refused']);
    expect(themeProblemMessage('site.logo_url', { kind: 'uncatalogued' })).toEqual({
      key: 'uncatalogued',
      values: { key: 'site.logo_url' },
    });
    worded('brands.theme.problems.uncatalogued');
  });

  it('reads a box as the action sends it, and refuses what the schema refuses', () => {
    expect(
      parseThemeForm(
        formOf([
          ['key', 'site.brand_colors'],
          ['value', 'brand = #FF5A1F'],
        ]),
      ),
    ).toEqual({ ok: true, data: { key: 'site.brand_colors', value: { brand: '#ff5a1f' } } });
    expect(
      parseThemeForm(
        formOf([
          ['key', 'site.logo_url'],
          ['value', ''],
        ]),
      ),
    ).toEqual({ ok: true, data: { key: 'site.logo_url', value: null } });
    expect(
      parseThemeForm(
        formOf([
          ['key', 'site.logo_url'],
          ['value', 'not an address'],
        ]),
      ),
    ).toMatchObject({ ok: false, code: 'theme_invalid' });
    expect(
      parseThemeForm(
        formOf([
          ['key', 'rps.best_of'],
          ['value', '5'],
        ]),
      ),
    ).toMatchObject({ ok: false, code: 'not_operator_setting' });
  });
});

describe('domains and the feature set', () => {
  it('reads a hostname lower-cased and refuses a scheme or a path', () => {
    expect(parseDomainForm(formOf([['hostname', ' Shop.Example.COM ']]))).toEqual({
      ok: true,
      data: { hostname: 'shop.example.com' },
    });
    for (const bad of ['https://shop.example.com', 'shop.example.com/path', '', 'localhost']) {
      expect(parseDomainForm(formOf([['hostname', bad]])), bad).toMatchObject({
        ok: false,
        code: 'domain_invalid',
      });
    }
  });

  it('sends the ticked flags whole, and refuses one JEIGER does not have', () => {
    expect(
      parseFeatureForm(
        formOf([
          ['disabled', 'calls'],
          ['disabled', 'date_events'],
        ]),
      ),
    ).toEqual({ ok: true, data: { disabled: ['calls', 'date_events'] } });
    expect(parseFeatureForm(new FormData())).toEqual({ ok: true, data: { disabled: [] } });
    expect(parseFeatureForm(formOf([['disabled', 'no_such_flag']]))).toMatchObject({
      ok: false,
      code: 'invalid',
    });
  });
});

describe('the revenue window', () => {
  const today = new Date('2026-10-08T15:30:00.000Z');

  it('is the last thirty days to today when none is asked for', () => {
    expect(revenueWindowOf({}, today)).toEqual({
      ok: true,
      fromDay: '2026-09-09',
      toDay: '2026-10-08',
      from: '2026-09-09T00:00:00.000Z',
      to: '2026-10-09T00:00:00.000Z',
    });
    expect(DEFAULT_WINDOW_DAYS).toBe(30);
  });

  it('includes both days asked for, and is what the API accepts', () => {
    const window = revenueWindowOf({ from: '2026-01-01', to: '2026-01-01' }, today);
    expect(window).toMatchObject({
      ok: true,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
    });
    if (window.ok) expect(BrandRevenueQuerySchema.safeParse(window).success).toBe(false);
    if (window.ok) {
      expect(BrandRevenueQuerySchema.safeParse({ from: window.from, to: window.to }).success).toBe(
        true,
      );
    }
  });

  it('says a window the API would refuse, and sends nothing', () => {
    expect(revenueWindowOf({ from: '2026-02-01', to: '2026-01-01' }, today)).toMatchObject({
      ok: false,
      problem: 'reversed',
    });
    const longest = revenueWindowOf({ from: '2025-01-01', to: '2026-01-01' }, today);
    expect(longest.ok).toBe(true);
    expect(revenueWindowOf({ from: '2025-01-01', to: '2026-01-02' }, today)).toMatchObject({
      ok: false,
      problem: 'too_long',
    });
    for (const query of [
      { from: '2026-02-30', to: '2026-03-01' },
      { from: 'yesterday' },
      { to: '2026-01-01' },
    ]) {
      expect(revenueWindowOf(query, today), JSON.stringify(query)).toMatchObject({
        ok: false,
        problem: 'unreadable',
      });
    }
    for (const problem of ['unreadable', 'reversed', 'too_long']) {
      worded(`brands.revenue.problems.${problem}`);
    }
    expect(BRAND_REVENUE_MAX_DAYS).toBe(366);
  });
});

describe('refusals and outcomes', () => {
  it('words every refusal a form here can meet, in both catalogues', () => {
    for (const code of BRAND_REFUSALS) {
      expect(brandRefusalKey(code)).toBe(`brands.refusals.${code}`);
      worded(`brands.refusals.${code}`);
    }
    // The module's reasons a form here can meet; `switched_off` reaches the wire as `flag`.
    for (const reason of [
      'not_found',
      'invalid',
      'invalid_transition',
      'hostname_taken',
      'not_verified',
      'not_operator_setting',
    ]) {
      expect(BRAND_REJECTIONS).toContain(reason);
      expect(BRAND_REFUSALS).toContain(reason);
    }
    expect(brandRefusalKey('slug_taken')).toBeUndefined();
    expect(brandRefusalKey(undefined)).toBeUndefined();
  });

  it('lands only on a closed outcome, each worded', () => {
    for (const outcome of BRAND_OUTCOMES) {
      expect(brandOutcomeOf(outcome)).toBe(outcome);
      worded(`brands.done.${outcome}`);
    }
    expect(brandOutcomeOf('<script>')).toBeUndefined();
    expect(brandOutcomeOf(['domain_claimed'])).toBeUndefined();
  });
});

describe('the forms', () => {
  function wrap(node: React.ReactNode): React.JSX.Element {
    return (
      <NextIntlClientProvider locale="en" messages={messages}>
        {node}
      </NextIntlClientProvider>
    );
  }

  const setting = (
    key: BrandSetting['key'],
    value: unknown,
    overridden: boolean,
  ): BrandSetting => ({
    key,
    value,
    overridden,
  });

  it('refuses a hostname on its box before any request, and sends a good one', async () => {
    const user = userEvent.setup();
    render(wrap(<DomainClaimForm businessId={BUSINESS} brandId={BRAND} csrfField={null} />));
    const box = screen.getByLabelText('Domain');
    await user.type(box, 'https://shop.example.com/');
    await user.click(screen.getByRole('button', { name: 'Claim domain' }));
    expect(screen.getByText(messages.brands.domains.invalid)).toBeTruthy();
    expect(actions.claimBrandDomain).not.toHaveBeenCalled();

    await user.clear(box);
    await user.type(box, 'shop.example.com');
    await user.click(screen.getByRole('button', { name: 'Claim domain' }));
    await vi.waitFor(() => expect(actions.claimBrandDomain).toHaveBeenCalledTimes(1));
    const sent = actions.claimBrandDomain.mock.calls[0]![1];
    expect(Object.fromEntries(sent.entries())).toEqual({
      businessId: BUSINESS,
      brandId: BRAND,
      hostname: 'shop.example.com',
    });
  });

  it('draws Verify only on a pending domain, and Remove on both', () => {
    const { rerender } = render(
      wrap(
        <DomainControls
          businessId={BUSINESS}
          brandId={BRAND}
          domainId={DOMAIN}
          hostname="shop.example.com"
          verifiable
          csrfField={null}
        />,
      ),
    );
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    rerender(
      wrap(
        <DomainControls
          businessId={BUSINESS}
          brandId={BRAND}
          domainId={DOMAIN}
          hostname="shop.example.com"
          verifiable={false}
          csrfField={null}
        />,
      ),
    );
    expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it('says a bad colour line on its box before any request, and sends a good one', async () => {
    const user = userEvent.setup();
    render(
      wrap(
        <ThemeSettingForm
          businessId={BUSINESS}
          brandId={BRAND}
          setting={setting('site.brand_colors', {}, false)}
          csrfField={null}
        />,
      ),
    );
    const box = screen.getByLabelText('Colours');
    await user.type(box, 'brand = red');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Line 1: “red” is not a #rrggbb colour.');
    expect(actions.saveBrandSetting).not.toHaveBeenCalled();
    // Not overridden: no Put back.
    expect(screen.queryByRole('button', { name: 'Put back JEIGER’s' })).toBeNull();

    await user.clear(box);
    await user.type(box, 'brand = #ff5a1f');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(actions.saveBrandSetting).toHaveBeenCalledTimes(1));
    const sent = actions.saveBrandSetting.mock.calls[0]![1];
    expect(Object.fromEntries(sent.entries())).toEqual({
      businessId: BUSINESS,
      brandId: BRAND,
      key: 'site.brand_colors',
      value: 'brand = #ff5a1f',
    });
    expect(parseThemeForm(sent)).toEqual({
      ok: true,
      data: { key: 'site.brand_colors', value: { brand: '#ff5a1f' } },
    });
  });

  it('shows the brand’s own value and offers to put it back', async () => {
    const user = userEvent.setup();
    render(
      wrap(
        <ThemeSettingForm
          businessId={BUSINESS}
          brandId={BRAND}
          setting={setting('site.name', 'Acme Dating', true)}
          csrfField={null}
        />,
      ),
    );
    expect((screen.getByLabelText('Site name') as HTMLInputElement).value).toBe('Acme Dating');
    expect(screen.getByText(/This brand has its own value\./u)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Put back JEIGER’s' }));
    await vi.waitFor(() => expect(actions.resetBrandSetting).toHaveBeenCalledTimes(1));
    const sent = actions.resetBrandSetting.mock.calls[0]![1];
    expect(sent.get('key')).toBe('site.name');
  });

  it('draws a box per catalogued flag, ticked when off, and sends the ticked set whole', async () => {
    const user = userEvent.setup();
    const flags = FLAG_KEYS.map((flag) => ({ key: flag.key, description: flag.description }));
    render(
      wrap(
        <FeatureSetForm
          businessId={BUSINESS}
          brandId={BRAND}
          flags={flags}
          disabled={['calls']}
          csrfField={null}
        />,
      ),
    );
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBe(FLAG_KEYS.length);
    expect((screen.getByRole('checkbox', { name: 'calls' }) as HTMLInputElement).checked).toBe(
      true,
    );
    await user.click(screen.getByRole('checkbox', { name: 'date_events' }));
    await user.click(screen.getByRole('button', { name: 'Save feature set' }));
    await vi.waitFor(() => expect(actions.saveBrandFeatures).toHaveBeenCalledTimes(1));
    const sent = actions.saveBrandFeatures.mock.calls[0]![1];
    expect(parseFeatureForm(sent)).toEqual({
      ok: true,
      data: {
        disabled: FLAG_KEYS.map((flag) => flag.key).filter(
          (key) => key === 'calls' || key === 'date_events',
        ),
      },
    });
  });
});
