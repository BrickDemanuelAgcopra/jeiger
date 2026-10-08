/**
 * The SDK licences section's rules (TASK-107k · `MON-4`).
 *
 * The node and the two halves are held to the permission each route asks in
 * the API controller's own source (eleven routes, no `@Requires`), and the
 * roles that see the node are read off the shipped RBAC catalogue. What is
 * drawn is held to the services' own refusals (`licence_ended`, the gateway's
 * order) by string tests; the engine routes to the engines controller; the
 * declarable months to contracts' `sdkBillingMonths`; and every state, status,
 * refusal and outcome is worded in both catalogues. Rendered forms send what
 * `new FormData(form)` reads back, and a minted secret is drawn from the
 * action's own answer.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SDK_BILLING_STATUSES,
  SDK_ENGINES,
  SDK_GATEWAY_REFUSALS,
  SDK_INVOICE_KINDS,
  SDK_INVOICE_STATUSES,
  SDK_KEY_STATUSES,
  SDK_LICENCE_STATES,
  SDK_REJECTIONS,
  SDK_USAGE_MONTH_STATUSES,
  SdkRevShareDeclarationSchema,
  permissionsForGrants,
  sdkBillingMonths,
  sdkUsageRollup,
} from '@jeiger/contracts';

const actions = vi.hoisted(() => {
  const idle = () =>
    vi.fn(async (_previous: unknown, _form: FormData): Promise<unknown> => undefined);
  return {
    mintSdkKey: idle(),
    revokeSdkKey: idle(),
    declareSdkRevShare: idle(),
    paySdkInvoice: idle(),
    takeOverSdkBills: idle(),
  };
});
vi.mock('@/actions/sdk.actions', () => actions);

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { DeclarationForm, MintKeyForm, RevokeKeyForm } from '@/components/sdk/sdk-forms';
import { NAV_NODES, visibleNodes } from '@/lib/nav';
import {
  BILLING_TONES,
  DECLARABLE_MONTHS,
  ENGINE_ROUTES,
  INVOICE_ERRORS,
  INVOICE_TONES,
  KEY_TONES,
  LICENCE_TONES,
  SDK_BILLING_PERMISSION,
  SDK_OUTCOMES,
  SDK_PERMISSION,
  SDK_REFUSALS,
  cidrsOf,
  declarableMonths,
  invoiceErrorKey,
  laterMonth,
  mintable,
  parseDeclarationForm,
  parseKeyForm,
  payerOf,
  previousMonth,
  revocable,
  sdkBillsPath,
  sdkCardPath,
  sdkLicencePath,
  sdkOutcomeOf,
  sdkPath,
  sdkRefusalKey,
  servingOf,
  takeOverOf,
  usageEngines,
  usageGrid,
  usageMonthOf,
} from '@/lib/sdk-view';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const LICENCE = '66666666-2222-4333-8444-555555555555';
const KEY = '77777777-2222-4333-8444-555555555555';
const API = resolve(import.meta.dirname, '../../../api/src/modules/monetization/sdk');
const read = (file: string): string => readFileSync(resolve(API, file), 'utf8');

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
  for (const action of Object.values(actions)) action.mockReset();
});

describe('the node', () => {
  it('is drawn on what the licences ask, with the bills on billing, and nothing gated by plan', () => {
    const source = read('business-sdk.controller.ts');
    expect(source).not.toMatch(/^\s*@Requires\(/mu);
    expect(read('sdk.constants.ts')).toContain(
      `export const SDK_LICENSEE_PERMISSION = '${SDK_PERMISSION}' satisfies PermissionKey;`,
    );
    expect(read('billing/sdk-invoices.service.ts')).toContain(
      `export const SDK_BILLING_PERMISSION = '${SDK_BILLING_PERMISSION}' as const;`,
    );
    const routes = routesOf(source);
    expect(routes.length).toBe(11);
    expect(routes.length).toBe(source.match(/^\s*@(Get|Post|Put|Patch|Delete)\(/gmu)?.length);
    const billing = routes.filter((route) => route.permission === 'SDK_BILLING_PERMISSION');
    const licensee = routes.filter((route) => route.permission === 'SDK_LICENSEE_PERMISSION');
    expect(licensee.map((route) => `${route.method} ${route.path}`)).toEqual([
      'Get ',
      'Get :licenceId',
      'Get :licenceId/keys',
      'Post :licenceId/keys',
      'Delete :licenceId/keys/:keyId',
      'Get :licenceId/usage',
    ]);
    expect(billing.map((route) => `${route.method} ${route.path}`)).toEqual([
      'Get :licenceId/invoices',
      'Get :licenceId/invoices/:invoiceId',
      'Post :licenceId/rev-share',
      'Post :licenceId/invoices/:invoiceId/pay',
      'Put :licenceId/payer',
    ]);

    expect(NAV_NODES.find((node) => node.segment === 'sdk')).toMatchObject({
      permission: SDK_PERMISSION,
      messageKey: 'nav.sdk',
      task: 'TASK-107k',
      built: true,
    });
    worded('nav.sdk');
  });

  it('is drawn for the Owner and Administrator alone — Billing Only reads nothing here (q1201)', () => {
    for (const role of ['business.owner', 'business.administrator']) {
      expect(segments(role), role).toContain('sdk');
    }
    for (const role of [
      'business.manager',
      'business.marketing',
      'business.analyst',
      'business.billing_only',
      'business.customer_service',
      'business.restaurant_host',
    ]) {
      expect(segments(role), role).not.toContain('sdk');
    }
  });

  it('has its paths under the business, and the card on Billing', () => {
    expect(sdkPath(BUSINESS)).toBe(`/b/${BUSINESS}/sdk`);
    expect(sdkLicencePath(BUSINESS, LICENCE)).toBe(`/b/${BUSINESS}/sdk/licences/${LICENCE}`);
    expect(sdkBillsPath(BUSINESS, LICENCE)).toBe(`/b/${BUSINESS}/sdk/licences/${LICENCE}/bills`);
    expect(sdkCardPath(BUSINESS)).toBe(`/b/${BUSINESS}/billing`);
  });

  it('names each engine’s route as the engines controller declares it', () => {
    const source = read('sdk-engines.controller.ts');
    expect(source).toContain(`@Controller({ path: 'public/engines', version: '1' })`);
    for (const engine of SDK_ENGINES) {
      const route = ENGINE_ROUTES[engine];
      expect(route.startsWith('/api/v1/public/engines/'), engine).toBe(true);
      expect(source, engine).toContain(`@Post('${route.slice('/api/v1/public/engines/'.length)}')`);
      worded(`sdk.engines.${engine}`);
    }
  });
});

describe('what is drawn', () => {
  it('says whether the keys are served in the gateway’s order', () => {
    // The order the gateway asks: the licence in force (state, then term), then a failed bill.
    expect(SDK_GATEWAY_REFUSALS.indexOf('licence_not_in_force')).toBeLessThan(
      SDK_GATEWAY_REFUSALS.indexOf('past_due'),
    );
    for (const state of SDK_LICENCE_STATES) {
      for (const inForce of [true, false]) {
        for (const billingStatus of SDK_BILLING_STATUSES) {
          const serving = servingOf({ state, inForce, billingStatus });
          const expected =
            state !== 'active'
              ? state
              : !inForce
                ? 'outside_term'
                : billingStatus === 'past_due'
                  ? 'past_due'
                  : 'served';
          expect(serving, `${state} ${String(inForce)} ${billingStatus}`).toBe(expected);
          worded(`sdk.serving.${serving}`);
        }
      }
    }
  });

  it('mints on every licence but an ended one — what the keys service refuses', () => {
    for (const state of SDK_LICENCE_STATES) expect(mintable(state), state).toBe(state !== 'ended');
    expect(read('sdk-keys.service.ts')).toMatch(
      /licence\.state === 'ended'\) \{\s*throw new SdkRejectedError\('licence_ended'/u,
    );
  });

  it('revokes a live key only, whatever the licence', () => {
    for (const status of SDK_KEY_STATUSES) {
      expect(revocable(status), status).toBe(status === 'active');
      expect(KEY_TONES[status]).toBeDefined();
      worded(`sdk.keys.statuses.${status}`);
    }
  });

  it('words every state, billing standing, bill kind and bill status in both catalogues', () => {
    for (const state of SDK_LICENCE_STATES) {
      expect(LICENCE_TONES[state]).toBeDefined();
      worded(`sdk.states.${state}`);
    }
    for (const status of SDK_BILLING_STATUSES) {
      expect(BILLING_TONES[status]).toBeDefined();
      worded(`sdk.billing.${status}`);
    }
    for (const kind of SDK_INVOICE_KINDS) worded(`sdk.bills.kinds.${kind}`);
    for (const status of SDK_INVOICE_STATUSES) {
      expect(INVOICE_TONES[status]).toBeDefined();
      worded(`sdk.bills.statuses.${status}`);
    }
    for (const status of SDK_USAGE_MONTH_STATUSES) worded(`sdk.usage.statuses.${status}`);
  });

  it('words a bill’s failure the service names, and any other as a decline', () => {
    const service = read('billing/sdk-invoices.service.ts');
    for (const reason of INVOICE_ERRORS) {
      expect(invoiceErrorKey(reason)).toBe(`sdk.bills.errors.${reason}`);
      worded(`sdk.bills.errors.${reason}`);
    }
    // The two the service writes itself, before any charge.
    for (const reason of ['no_billing_member', 'no_method']) {
      expect(service, reason).toContain(`'${reason}'`);
    }
    expect(invoiceErrorKey('card_declined')).toBe('sdk.bills.errors.declined');
    expect(invoiceErrorKey(null)).toBeUndefined();
    worded('sdk.bills.errors.declined');
  });

  it('says who pays, and offers the bills to anybody else with a card', () => {
    expect(payerOf(null, KEY)).toBe('nobody');
    expect(payerOf(KEY, KEY)).toBe('you');
    expect(payerOf(KEY, LICENCE)).toBe('someone');
    expect(payerOf(KEY, undefined)).toBe('someone');
    for (const payer of ['nobody', 'you', 'someone'] as const) {
      worded(`sdk.bills.payers.${payer}`);
      expect(takeOverOf(payer, true)).toBe(payer === 'you' ? null : 'offer');
      expect(takeOverOf(payer, false)).toBe(payer === 'you' ? null : 'needs_card');
    }
  });
});

describe('minting a key', () => {
  it('reads the name and the ranges as the action sends them', () => {
    expect(cidrsOf(' 203.0.113.0/24\n\n2001:db8::/32, 203.0.113.0/24 ')).toEqual([
      '203.0.113.0/24',
      '2001:db8::/32',
    ]);
    expect(
      parseKeyForm(
        formOf([
          ['name', ' Production '],
          ['allowedCidrs', '203.0.113.0/24'],
        ]),
      ),
    ).toEqual({ ok: true, data: { name: 'Production', allowedCidrs: ['203.0.113.0/24'] } });
    expect(parseKeyForm(formOf([['name', 'Any address']]))).toEqual({
      ok: true,
      data: { name: 'Any address', allowedCidrs: [] },
    });
  });

  it('names the box a refused key is refused on, in a sentence', () => {
    const bad = parseKeyForm(
      formOf([
        ['name', ''],
        ['allowedCidrs', '203.0.113.0/24\nnot a range'],
      ]),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.code).toBe('validation_failed');
    expect(bad.fieldErrors.map((error) => error.path).toSorted()).toEqual(['allowedCidrs', 'name']);
    for (const error of bad.fieldErrors) expect(error.message).not.toMatch(/expected|Invalid/u);
  });
});

describe('usage', () => {
  const now = new Date('2026-10-08T15:30:00.000Z');

  it('shows the month asked for, or this one — said when the ask was unreadable', () => {
    expect(usageMonthOf(undefined, now)).toEqual({ month: '2026-10', adjusted: false });
    expect(usageMonthOf('2026-09', now)).toEqual({ month: '2026-09', adjusted: false });
    for (const bad of ['2026-13', 'September', ['2026-09']]) {
      expect(usageMonthOf(bad, now), JSON.stringify(bad)).toEqual({
        month: '2026-10',
        adjusted: true,
      });
    }
  });

  it('steps a month back across a year, and never forward past this month', () => {
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-10')).toBe('2026-09');
    expect(laterMonth('2025-12', now)).toBe('2026-01');
    expect(laterMonth('2026-09', now)).toBe('2026-10');
    expect(laterMonth('2026-10', now)).toBeNull();
  });

  it('draws a cell per day and engine whose columns add up to the month’s rollup', () => {
    // Every split of a few rows over three days and three engines, by a fixed walk.
    const daysOf = ['2026-09-30', '2026-09-01', '2026-09-02'];
    for (let seed = 1; seed <= 200; seed += 1) {
      let state = seed;
      const next = (): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state;
      };
      const days = Array.from({ length: next() % 12 }, () => ({
        day: daysOf[next() % daysOf.length]!,
        engine: SDK_ENGINES[next() % SDK_ENGINES.length]!,
        calls: next() % 10_000,
      }));
      const grid = usageGrid(days);
      const order = grid.map((row) => row.day);
      expect(order, String(seed)).toEqual([...order].toSorted());
      expect(new Set(order).size).toBe(order.length);
      for (const total of sdkUsageRollup(days)) {
        expect(
          grid.reduce((sum, row) => sum + row.calls[total.engine], 0),
          String(seed),
        ).toBe(total.calls);
      }
    }
  });

  it('has a column for every licensed engine and every one metered, in catalogue order', () => {
    expect(usageEngines(['reviews'], [])).toEqual(['reviews']);
    expect(usageEngines(['reviews'], [{ engine: 'rps' }])).toEqual(['rps', 'reviews']);
  });
});

describe('the rev-share declaration', () => {
  const now = new Date('2026-10-08T15:30:00.000Z');
  const licence = { state: 'active' as const, startsOn: '2026-07-15', endsOn: null };

  it('offers the ended months of the term without a statement, newest first', () => {
    expect(declarableMonths(licence, [], now)).toEqual(['2026-09', '2026-08', '2026-07']);
    expect(
      declarableMonths(
        licence,
        [
          { kind: 'rev_share', month: '2026-08' },
          { kind: 'licence', month: '2026-09' },
        ],
        now,
      ),
    ).toEqual(['2026-09', '2026-07']);
    expect(declarableMonths({ ...licence, endsOn: '2026-08-01' }, [], now)).toEqual([
      '2026-08',
      '2026-07',
    ]);
    expect(declarableMonths({ ...licence, startsOn: '2026-10-01' }, [], now)).toEqual([]);
    expect(declarableMonths({ ...licence, state: 'draft' }, [], now)).toEqual([]);
    expect(declarableMonths({ ...licence, startsOn: '2020-01-01' }, [], now)).toHaveLength(
      DECLARABLE_MONTHS,
    );
  });

  it('offers only months the service bills, for a licence active from its first day', () => {
    // Every first and fifteenth of every month 2024–2026, open-ended or ending on one of them.
    const days: string[] = [];
    for (let year = 2024; year <= 2026; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        for (const day of ['01', '15']) {
          days.push(`${String(year)}-${String(month).padStart(2, '0')}-${day}`);
        }
      }
    }
    for (const startsOn of days) {
      for (const endsOn of [null, ...days.filter((day) => day >= startsOn)]) {
        const billed = sdkBillingMonths(
          { startsOn, endsOn, activatedAt: new Date(`${startsOn}T00:00:00Z`), endedAt: null },
          now,
        );
        const offered = declarableMonths({ state: 'active', startsOn, endsOn }, [], now);
        expect(offered, `${startsOn}..${String(endsOn)}`).toEqual(
          billed.toReversed().slice(0, DECLARABLE_MONTHS),
        );
      }
    }
    for (const month of declarableMonths(
      { state: 'active', startsOn: '2024-01-01', endsOn: null },
      [],
      now,
    )) {
      expect(
        SdkRevShareDeclarationSchema.safeParse({ month, grossMinor: 0, currency: 'USD' }).success,
      ).toBe(true);
    }
  });

  it('reads the gross in the currency’s own decimals', () => {
    const declared = (gross: string, currency: string): unknown =>
      parseDeclarationForm(
        formOf([
          ['month', '2026-09'],
          ['gross', gross],
          ['currency', currency],
        ]),
      );
    expect(declared('12,500.50', 'usd')).toEqual({
      ok: true,
      data: { month: '2026-09', grossMinor: 1_250_050, currency: 'USD' },
    });
    expect(declared('1000', 'JPY')).toEqual({
      ok: true,
      data: { month: '2026-09', grossMinor: 1000, currency: 'JPY' },
    });
    expect(declared('0', 'GBP')).toMatchObject({ ok: true, data: { grossMinor: 0 } });
  });

  it('names the box a statement is refused on, in a sentence', () => {
    const bad = parseDeclarationForm(
      formOf([
        ['month', 'September'],
        ['gross', 'lots'],
        ['currency', 'dollars'],
      ]),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.fieldErrors.map((error) => error.path).toSorted()).toEqual([
      'currency',
      'gross',
      'month',
    ]);
    for (const error of bad.fieldErrors) expect(error.message).not.toMatch(/expected|Invalid/u);
    expect(
      parseDeclarationForm(
        formOf([
          ['month', '2026-09'],
          ['gross', ''],
          ['currency', 'USD'],
        ]),
      ),
    ).toMatchObject({ ok: false, fieldErrors: [{ path: 'gross' }] });
  });
});

describe('refusals and outcomes', () => {
  it('words every refusal the module raises, the switch as `flag`, in both catalogues', () => {
    for (const code of SDK_REFUSALS) {
      expect(sdkRefusalKey(code)).toBe(`sdk.refusals.${code}`);
      worded(`sdk.refusals.${code}`);
    }
    for (const reason of SDK_REJECTIONS) {
      if (reason === 'switched_off') continue;
      expect(SDK_REFUSALS, reason).toContain(reason);
    }
    // `switched_off` reaches the wire as `can()`'s `flag` (`sdk.http.ts`).
    expect(read('sdk.http.ts')).toContain(`case 'switched_off':`);
    expect(sdkRefusalKey('switched_off')).toBeUndefined();
    expect(sdkRefusalKey('flag')).toBe('sdk.refusals.flag');
    expect(sdkRefusalKey(undefined)).toBeUndefined();
  });

  it('lands only on a closed outcome, each worded', () => {
    for (const outcome of SDK_OUTCOMES) {
      expect(sdkOutcomeOf(outcome)).toBe(outcome);
      worded(`sdk.done.${outcome}`);
    }
    expect(sdkOutcomeOf('<script>')).toBeUndefined();
    expect(sdkOutcomeOf(['paid'])).toBeUndefined();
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

  it('sends the key as typed, and draws the secret from the answer, once', async () => {
    const user = userEvent.setup();
    actions.mintSdkKey.mockResolvedValueOnce({
      ok: true,
      data: { name: 'Production', secret: 'jsk_only-shown-here' },
    });
    render(wrap(<MintKeyForm businessId={BUSINESS} licenceId={LICENCE} csrfField={null} />));
    await user.type(screen.getByLabelText('Key name'), 'Production');
    await user.type(screen.getByLabelText('Address ranges (optional)'), '203.0.113.0/24');
    await user.click(screen.getByRole('button', { name: 'Mint a key' }));
    await vi.waitFor(() => expect(actions.mintSdkKey).toHaveBeenCalledTimes(1));
    const sent = actions.mintSdkKey.mock.calls[0]![1];
    expect(Object.fromEntries(sent.entries())).toEqual({
      businessId: BUSINESS,
      licenceId: LICENCE,
      name: 'Production',
      allowedCidrs: '203.0.113.0/24',
    });
    expect(parseKeyForm(sent)).toEqual({
      ok: true,
      data: { name: 'Production', allowedCidrs: ['203.0.113.0/24'] },
    });
    const secret = await screen.findByTestId('sdk-key-secret-value');
    expect((secret as HTMLInputElement).value).toBe('jsk_only-shown-here');
  });

  it('draws a refused key’s sentence on its box, and keeps what was typed', async () => {
    const user = userEvent.setup();
    actions.mintSdkKey.mockResolvedValueOnce({
      ok: false,
      message: 'Check the highlighted field.',
      code: 'validation_failed',
      fieldErrors: [
        { path: 'allowedCidrs', code: 'invalid', message: 'Write each range as CIDR.' },
      ],
    });
    render(wrap(<MintKeyForm businessId={BUSINESS} licenceId={LICENCE} csrfField={null} />));
    await user.type(screen.getByLabelText('Key name'), 'Kept');
    await user.click(screen.getByRole('button', { name: 'Mint a key' }));
    expect(await screen.findByText('Write each range as CIDR.')).toBeTruthy();
    expect((screen.getByLabelText('Key name') as HTMLInputElement).value).toBe('Kept');
    expect(screen.queryByTestId('sdk-key-secret')).toBeNull();
  });

  it('words a refused mint by the module’s reason', async () => {
    const user = userEvent.setup();
    actions.mintSdkKey.mockResolvedValueOnce({
      ok: false,
      message: 'The API’s own sentence.',
      code: 'flag',
      fieldErrors: [],
    });
    render(wrap(<MintKeyForm businessId={BUSINESS} licenceId={LICENCE} csrfField={null} />));
    await user.type(screen.getByLabelText('Key name'), 'Production');
    await user.click(screen.getByRole('button', { name: 'Mint a key' }));
    expect((await screen.findByTestId('sdk-key-mint-refusal')).textContent).toBe(
      messages.sdk.refusals.flag,
    );
  });

  it('revokes the key it names', async () => {
    const user = userEvent.setup();
    render(
      wrap(
        <RevokeKeyForm
          businessId={BUSINESS}
          licenceId={LICENCE}
          keyId={KEY}
          keyName="Production"
          csrfField={null}
        />,
      ),
    );
    await user.click(screen.getByTestId(`sdk-key-revoke-confirm-${KEY}`));
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await vi.waitFor(() => expect(actions.revokeSdkKey).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(actions.revokeSdkKey.mock.calls[0]![1].entries())).toEqual({
      businessId: BUSINESS,
      licenceId: LICENCE,
      keyId: KEY,
    });
  });

  it('sends the month offered and the gross as typed', async () => {
    const user = userEvent.setup();
    render(
      wrap(
        <DeclarationForm
          businessId={BUSINESS}
          licenceId={LICENCE}
          months={[
            { value: '2026-09', label: 'September 2026' },
            { value: '2026-08', label: 'August 2026' },
          ]}
          csrfField={null}
        />,
      ),
    );
    await user.selectOptions(screen.getByLabelText('Month'), '2026-08');
    await user.type(screen.getByLabelText('Gross revenue'), '12,500.50');
    await user.type(screen.getByLabelText('Currency'), 'usd');
    await user.click(screen.getByTestId('sdk-declare-confirm'));
    await user.click(screen.getByRole('button', { name: 'Declare' }));
    await vi.waitFor(() => expect(actions.declareSdkRevShare).toHaveBeenCalledTimes(1));
    const sent = actions.declareSdkRevShare.mock.calls[0]![1];
    expect(parseDeclarationForm(sent)).toEqual({
      ok: true,
      data: { month: '2026-08', grossMinor: 1_250_050, currency: 'USD' },
    });
  });
});
