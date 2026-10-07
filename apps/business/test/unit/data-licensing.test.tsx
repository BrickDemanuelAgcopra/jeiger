/**
 * The Data licensing section's rules (TASK-106r · `MON-3`).
 *
 * The node is held to the permission every read route asks in the API
 * controller's own source, and each write to billing (PRD §12 q1121); the
 * roles that see it and the ones that may commit are read off the shipped
 * RBAC catalogue. Request, Accept/Withdraw and the release button are swept
 * against the licence machine and every status. The delivery choice is held
 * to the request schema both ways, a rendered request form is read back
 * through `new FormData(form)` into what the action sends, and every status,
 * role, basis, refusal and outcome is worded in both catalogues.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  DATA_LICENCE_BILLING_STATUSES,
  DATA_LICENCE_INVOICE_STATUSES,
  DATA_LICENCE_OPEN_STATUSES,
  DATA_LICENCE_STATUSES,
  DATA_LICENSING_CONSENT_BASES,
  DATA_LICENSING_REJECTIONS,
  DATA_RELEASE_COLUMN_ROLES,
  DataLicenceRequestSchema,
  DataReleasePeriodSchema,
  dataLicenceInvoicePayable,
  dataLicenceLicenseeMoves,
  dataLicenceTransition,
  dataReleasePeriodOf,
  permissionsForGrants,
  type DataLicence,
  type DataLicenceStatus,
} from '@jeiger/contracts';

vi.mock('@/actions/data-licensing.actions', () => {
  const idle = vi.fn(async () => undefined);
  return {
    requestDataLicence: idle,
    moveDataLicence: idle,
    askForDataRelease: idle,
    payDataLicenceInvoice: idle,
    takeOverDataLicenceBill: idle,
  };
});
vi.mock('@/components/ads/stripe-confirm', () => ({ StripeConfirm: () => null }));

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import {
  InvoicePay,
  LicenceMoveForm,
  LicenceRequestForm,
  TakeOverForm,
} from '@/components/data-licensing/licence-forms';
import {
  DATA_LICENSING_OUTCOMES,
  DATA_LICENSING_READ_PERMISSION,
  DATA_LICENSING_REFUSALS,
  DATA_LICENSING_WRITE_PERMISSION,
  DELIVERY_CHOICES,
  INVOICE_TONES,
  LICENCE_TONES,
  billingNoticeOf,
  dataLicensingOutcomeOf,
  dataLicensingPath,
  dataLicensingRefusalKey,
  datasetPath,
  deliveryChoiceOf,
  invoiceErrorKey,
  licenceMovesOf,
  licencePath,
  openLicenceOf,
  parseLicenceRequestForm,
  periodPartsOf,
  releaseCsvHref,
  releasePath,
  releaseWaitOf,
  requestWaitOf,
  takeOverOf,
} from '@/lib/data-licensing-view';
import { NAV_NODES, visibleNodes } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const DATASET = '66666666-2222-4333-8444-555555555555';
const OTHER_DATASET = '77777777-2222-4333-8444-555555555555';
const LICENCE = '88888888-2222-4333-8444-555555555555';
const RELEASE = '99999999-2222-4333-8444-555555555555';
const CONTROLLER = resolve(
  import.meta.dirname,
  '../../../api/src/modules/monetization/data-licensing/business-data-licensing.controller.ts',
);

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

function formOf(entries: Readonly<Record<string, string>>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) form.append(name, value);
  return form;
}

function licence(status: DataLicenceStatus, datasetId = DATASET): DataLicence {
  return {
    id: LICENCE,
    datasetId,
    datasetTitle: 'Reviews by month',
    businessId: BUSINESS,
    status,
    purpose: 'Sizing the market for a new venue.',
    delivery: 'export',
    cadence: null,
    startsAt: null,
    endsAt: null,
    priceMinor: null,
    currency: null,
    terms: null,
    decisionNote: null,
    requestedAt: '2026-10-06T10:00:00.000Z',
    offeredAt: null,
    acceptedAt: null,
    endedAt: null,
    inForce: status === 'active',
    billingStatus: 'current',
  };
}

/** Every route of the controller and the permission constant decorated after it. */
function routesOf(source: string): { method: string; path: string; permission: string }[] {
  const routes: { method: string; path: string; permission: string }[] = [];
  const pattern = /@(Get|Post|Put|Patch|Delete)\('([^']*)'\)[\s\S]*?@RequiresPermission\((\w+)/gu;
  for (const match of source.matchAll(pattern)) {
    routes.push({ method: match[1] ?? '', path: match[2] ?? '', permission: match[3] ?? '' });
  }
  return routes;
}

const segments = (role: string): readonly string[] =>
  visibleNodes(permissionsForGrants([{ role, scopeId: null }])).map((node) => node.segment);

describe('the node', () => {
  it('reads on what every GET asks, and every write asks billing (PRD §12 q1121)', () => {
    const source = readFileSync(CONTROLLER, 'utf8');
    expect(source).toContain(`const ANALYTICS = '${DATA_LICENSING_READ_PERMISSION}'`);
    expect(source).toContain(`const BILLING = '${DATA_LICENSING_WRITE_PERMISSION}'`);
    // No `@Requires`: the switch is asked in the services, so nothing is gated by plan here.
    expect(source).not.toMatch(/^\s*@Requires\(/mu);

    const routes = routesOf(source);
    expect(routes.length).toBe(15);
    // TASK-106j: a licence's invoices are money, so even their reads ask billing.
    const money = (path: string): boolean => path.includes('/invoices') || path.endsWith('/payer');
    for (const route of routes) {
      expect(route.permission, `${route.method} ${route.path}`).toBe(
        route.method === 'Get' && !money(route.path) ? 'ANALYTICS' : 'BILLING',
      );
    }
    // The four writes this section draws, and TASK-106j's two money writes.
    expect(routes.filter((route) => route.method !== 'Get').map((route) => route.path)).toEqual([
      'data-licences',
      'data-licences/:licenceId/accept',
      'data-licences/:licenceId/withdraw',
      'data-licences/:licenceId/releases',
      'data-licences/:licenceId/invoices/:invoiceId/pay',
      'data-licences/:licenceId/payer',
    ]);

    const node = NAV_NODES.find((entry) => entry.segment === 'data-licensing');
    expect(node).toMatchObject({
      permission: DATA_LICENSING_READ_PERMISSION,
      task: 'TASK-106r',
      built: true,
    });
  });

  it('is drawn for every role that reads analytics, and Billing Only reads nothing here', () => {
    for (const role of [
      'business.owner',
      'business.administrator',
      'business.manager',
      'business.marketing',
      'business.analyst',
    ]) {
      expect(segments(role), role).toContain('data-licensing');
    }
    for (const role of [
      'business.billing_only',
      'business.customer_service',
      'business.restaurant_host',
    ]) {
      expect(segments(role), role).not.toContain('data-licensing');
    }
  });

  it('lets only a role holding both keys read and commit — the owner, today (q1145)', () => {
    const both = (role: string): boolean => {
      const held = permissionsForGrants([{ role, scopeId: null }]);
      return (
        held.includes(DATA_LICENSING_READ_PERMISSION) &&
        held.includes(DATA_LICENSING_WRITE_PERMISSION)
      );
    };
    expect(both('business.owner')).toBe(true);
    expect(both('business.administrator')).toBe(false);
    expect(both('business.billing_only')).toBe(false);
  });

  it('builds its paths under /b/:id and its CSV under the dashboard’s own route', () => {
    expect(dataLicensingPath(BUSINESS)).toBe(`/b/${BUSINESS}/data-licensing`);
    expect(datasetPath(BUSINESS, DATASET)).toBe(
      `/b/${BUSINESS}/data-licensing/datasets/${DATASET}`,
    );
    expect(licencePath(BUSINESS, LICENCE)).toBe(
      `/b/${BUSINESS}/data-licensing/licences/${LICENCE}`,
    );
    expect(releasePath(BUSINESS, LICENCE, RELEASE)).toBe(
      `/b/${BUSINESS}/data-licensing/licences/${LICENCE}/releases/${RELEASE}`,
    );
    const csv = new URL(releaseCsvHref(BUSINESS, LICENCE, RELEASE), 'https://x.invalid');
    expect(csv.pathname).toBe('/api/data-licensing/release-csv');
    expect(Object.fromEntries(csv.searchParams)).toEqual({
      business: BUSINESS,
      licence: LICENCE,
      release: RELEASE,
    });
  });
});

describe('the controls', () => {
  it('offers Request only where no open licence to the dataset is held, and only to billing', () => {
    for (const status of DATA_LICENCE_STATUSES) {
      const open = openLicenceOf(DATASET, [licence(status)]);
      const isOpen = (DATA_LICENCE_OPEN_STATUSES as readonly string[]).includes(status);
      expect(open === undefined, status).toBe(!isOpen);
      expect(requestWaitOf(open, true), status).toBe(isOpen ? 'open_licence' : null);
      expect(requestWaitOf(open, false), status).toBe(isOpen ? 'open_licence' : 'needs_billing');
    }
    // Another dataset's open licence does not hold this one.
    expect(openLicenceOf(DATASET, [licence('active', OTHER_DATASET)])).toBeUndefined();
  });

  it('draws Accept and Withdraw exactly where the machine lets a licensee move', () => {
    for (const status of DATA_LICENCE_STATUSES) {
      expect(licenceMovesOf(status, false)).toEqual([]);
      const moves = licenceMovesOf(status, true);
      expect(moves).toEqual(dataLicenceLicenseeMoves(status));
      for (const move of ['accept', 'withdraw'] as const) {
        expect(moves.includes(move), `${status} ${move}`).toBe(
          dataLicenceTransition(status, move) !== null,
        );
      }
    }
    expect(licenceMovesOf('offered', true)).toEqual(['accept', 'withdraw']);
    expect(licenceMovesOf('active', true)).toEqual([]);
  });

  it('draws the release button only for a licence in force, and only to billing', () => {
    for (const inForce of [true, false]) {
      for (const mayCommit of [true, false]) {
        const wait = releaseWaitOf({ inForce }, mayCommit);
        expect(wait === null).toBe(inForce && mayCommit);
        if (!inForce) expect(wait).toBe('not_in_force');
      }
    }
    expect(releaseWaitOf({ inForce: true }, false)).toBe('needs_billing');
  });
});

describe('the request form', () => {
  it('offers exactly the three pairs the request schema accepts, both ways', () => {
    for (const choice of DELIVERY_CHOICES) {
      const parsed = parseLicenceRequestForm(
        formOf({ datasetId: DATASET, purpose: 'Sizing the market.', delivery: choice }),
      );
      expect(parsed.ok, choice).toBe(true);
      if (!parsed.ok) continue;
      expect(DataLicenceRequestSchema.safeParse(parsed.data).success).toBe(true);
      expect(deliveryChoiceOf(parsed.data.delivery, parsed.data.cadence)).toBe(choice);
    }
    for (const delivery of ['export', 'feed'] as const) {
      for (const cadence of [null, 'weekly', 'monthly'] as const) {
        const valid = DataLicenceRequestSchema.safeParse({
          datasetId: DATASET,
          purpose: 'Sizing the market.',
          delivery,
          cadence,
        }).success;
        if (valid) expect(DELIVERY_CHOICES).toContain(deliveryChoiceOf(delivery, cadence));
      }
    }
  });

  it('puts a sentence, not zod’s words, on each refused box', () => {
    const refused = parseLicenceRequestForm(
      formOf({ datasetId: DATASET, purpose: 'short', delivery: 'export' }),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.fieldErrors).toEqual([
      expect.objectContaining({ path: 'purpose', message: expect.stringMatching(/^Say what/u) }),
    ]);
    const noDelivery = parseLicenceRequestForm(
      formOf({ datasetId: DATASET, purpose: 'Sizing the market.', delivery: 'feed' }),
    );
    expect(noDelivery).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'delivery', message: expect.stringMatching(/^Choose how/u) }],
    });
  });

  it('draws a form whose fields are what the action reads', async () => {
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <LicenceRequestForm
          businessId={BUSINESS}
          datasetId={DATASET}
          csrfField={<input type="hidden" name="csrf" value="token" />}
        />
      </NextIntlClientProvider>,
    );
    const form = screen.getByRole('form', { name: messages.dataLicensing.request.label });
    await userEvent.type(
      screen.getByLabelText(messages.dataLicensing.request.purpose),
      'Sizing the market for a new venue.',
    );
    await userEvent.selectOptions(
      screen.getByLabelText(messages.dataLicensing.request.delivery),
      'feed_weekly',
    );
    const sent = new FormData(form as HTMLFormElement);
    expect(sent.get('businessId')).toBe(BUSINESS);
    expect(sent.get('csrf')).toBe('token');
    expect(parseLicenceRequestForm(sent)).toEqual({
      ok: true,
      data: {
        datasetId: DATASET,
        purpose: 'Sizing the market for a new venue.',
        delivery: 'feed',
        cadence: 'weekly',
      },
    });
    unmount();
  });

  it('draws each move as its own form, ticked before it sends', () => {
    for (const move of ['accept', 'withdraw'] as const) {
      const { unmount } = render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <LicenceMoveForm
            businessId={BUSINESS}
            licenceId={LICENCE}
            move={move}
            csrfField={<input type="hidden" name="csrf" value="token" />}
          />
        </NextIntlClientProvider>,
      );
      const form = screen.getByRole('form', { name: messages.dataLicensing.moves[move].label });
      const sent = new FormData(form as HTMLFormElement);
      expect(Object.fromEntries(sent)).toEqual({
        csrf: 'token',
        businessId: BUSINESS,
        licenceId: LICENCE,
        move,
      });
      expect(screen.getByLabelText(messages.dataLicensing.moves[move].confirm)).toBeRequired();
      unmount();
    }
  });
});

describe('the bill (TASK-106t)', () => {
  it('says past_due beside the release button before anything else, then a charge in flight', () => {
    for (const billingStatus of DATA_LICENCE_BILLING_STATUSES) {
      for (const status of DATA_LICENCE_INVOICE_STATUSES) {
        const notice = billingNoticeOf({ billingStatus }, [{ status: 'paid' }, { status }]);
        expect(notice, `${billingStatus} × ${status}`).toBe(
          billingStatus === 'past_due'
            ? 'past_due'
            : status === 'pending'
              ? 'payment_pending'
              : null,
        );
      }
    }
    expect(billingNoticeOf({ billingStatus: 'current' }, [])).toBeNull();
  });

  it('offers Take over only on an active, priced licence, to billing, and with a saved card', () => {
    for (const status of DATA_LICENCE_STATUSES) {
      for (const priceMinor of [null, 0, 5000]) {
        for (const mayCommit of [true, false]) {
          for (const hasCard of [true, false]) {
            const drawn = takeOverOf({ status, priceMinor }, mayCommit, hasCard);
            const eligible = status === 'active' && priceMinor === 5000 && mayCommit;
            expect(drawn, `${status} ${String(priceMinor)} ${mayCommit} ${hasCard}`).toBe(
              eligible ? (hasCard ? 'offer' : 'needs_card') : null,
            );
          }
        }
      }
    }
  });

  it('words why an invoice failed: no payer, no card, or the card’s own decline code', () => {
    expect(invoiceErrorKey(null)).toBeUndefined();
    expect(invoiceErrorKey('no_billing_member')).toBe(
      'dataLicensing.invoices.errors.no_billing_member',
    );
    expect(invoiceErrorKey('no_method')).toBe('dataLicensing.invoices.errors.no_method');
    expect(invoiceErrorKey('card_declined')).toBe('dataLicensing.invoices.errors.declined');
    for (const catalogue of Object.values(catalogues)) {
      for (const code of ['no_billing_member', 'no_method', 'card_declined']) {
        expect(typeof at(catalogue, invoiceErrorKey(code) ?? '')).toBe('string');
      }
    }
  });

  it('draws Pay for a failed invoice, sending what the action reads, and disables it without Stripe', () => {
    const invoice = { id: RELEASE, amountMinor: 12500, currency: 'GBP' };
    expect(dataLicenceInvoicePayable('failed')).toBe(true);
    const { container, unmount } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InvoicePay
          businessId={BUSINESS}
          licenceId={LICENCE}
          invoice={invoice}
          csrfField={<input type="hidden" name="csrf" value="token" />}
          publishableKey="pk_test_unit"
          donePath="/done"
          locale="en-GB"
        />
      </NextIntlClientProvider>,
    );
    const pay = screen.getByRole('button', { name: 'Pay £125.00 now' });
    expect(pay).toBeEnabled();
    const form = container.querySelector('form');
    expect(Object.fromEntries(new FormData(form ?? undefined))).toEqual({
      csrf: 'token',
      businessId: BUSINESS,
      licenceId: LICENCE,
      invoiceId: RELEASE,
    });
    unmount();

    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InvoicePay
          businessId={BUSINESS}
          licenceId={LICENCE}
          invoice={invoice}
          csrfField={null}
          publishableKey={undefined}
          donePath="/done"
          locale="en-GB"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Pay £125.00 now' })).toBeDisabled();
    expect(screen.getByText(messages.dataLicensing.invoices.noStripe)).toBeInTheDocument();
  });

  it('draws Take over as its own named form', () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TakeOverForm businessId={BUSINESS} licenceId={LICENCE} csrfField={null} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('form', { name: 'Take over the bill' })).toBeInTheDocument();
    expect(Object.fromEntries(new FormData(container.querySelector('form') ?? undefined))).toEqual({
      businessId: BUSINESS,
      licenceId: LICENCE,
    });
  });

  it('labels every invoice status and both standings in both languages, with a tone each', () => {
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const status of DATA_LICENCE_INVOICE_STATUSES) {
        expect(typeof at(catalogue, `dataLicensing.invoices.statuses.${status}`), locale).toBe(
          'string',
        );
      }
      for (const standing of DATA_LICENCE_BILLING_STATUSES) {
        expect(typeof at(catalogue, `dataLicensing.invoices.standings.${standing}`), locale).toBe(
          'string',
        );
      }
      for (const key of ['pastDue', 'paymentPending']) {
        expect(typeof at(catalogue, `dataLicensing.releases.${key}`), locale).toBe('string');
      }
    }
    for (const status of DATA_LICENCE_INVOICE_STATUSES) expect(INVOICE_TONES[status]).toBeDefined();
  });
});

describe('periods', () => {
  it('reads back every period a release can be made for', () => {
    // Every 37 hours across four years (two ISO 53-week years among them), in each delivery.
    const kinds = [
      ['export', null],
      ['feed', 'weekly'],
      ['feed', 'monthly'],
    ] as const;
    const start = Date.UTC(2025, 11, 20);
    for (let when = start; when < Date.UTC(2030, 0, 10); when += 37 * 3_600_000) {
      const at = new Date(when);
      for (const [delivery, cadence] of kinds) {
        const period = dataReleasePeriodOf(delivery, cadence, at);
        expect(DataReleasePeriodSchema.safeParse(period).success, period).toBe(true);
        const parts = periodPartsOf(period);
        expect(parts.kind).toBe(
          delivery === 'export' ? 'export' : cadence === 'weekly' ? 'week' : 'month',
        );
        if (parts.kind === 'month') {
          expect(parts.year).toBe(at.getUTCFullYear());
          expect(parts.month).toBe(at.getUTCMonth() + 1);
        }
        if (parts.kind === 'week')
          expect(`${parts.year}-W${String(parts.week).padStart(2, '0')}`).toBe(period);
      }
    }
    expect(periodPartsOf('2026-W01')).toEqual({ kind: 'week', year: 2026, week: 1 });
  });
});

describe('the words', () => {
  it('has a sentence for every refusal code in both languages, the module’s own included', () => {
    for (const reason of DATA_LICENSING_REJECTIONS)
      expect(DATA_LICENSING_REFUSALS).toContain(reason);
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const code of DATA_LICENSING_REFUSALS) {
        const key = dataLicensingRefusalKey(code);
        expect(key, code).toBeDefined();
        expect(typeof at(catalogue, key ?? ''), `${locale} ${code}`).toBe('string');
      }
    }
    expect(dataLicensingRefusalKey('something_new')).toBeUndefined();
    expect(dataLicensingRefusalKey(undefined)).toBeUndefined();
  });

  it('labels every status, role, basis, choice and outcome in both languages, with a tone each', () => {
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      const has = (path: string): void => {
        expect(typeof at(catalogue, path), `${locale} ${path}`).toBe('string');
      };
      for (const status of DATA_LICENCE_STATUSES) {
        has(`dataLicensing.statuses.${status}`);
        has(`dataLicensing.settled.${status}`);
      }
      for (const role of DATA_RELEASE_COLUMN_ROLES) has(`dataLicensing.roles.${role}`);
      for (const basis of DATA_LICENSING_CONSENT_BASES) has(`dataLicensing.bases.${basis}`);
      for (const choice of DELIVERY_CHOICES) has(`dataLicensing.request.choices.${choice}`);
      for (const outcome of DATA_LICENSING_OUTCOMES) has(`dataLicensing.done.${outcome}`);
      for (const move of ['accept', 'withdraw']) {
        for (const part of ['label', 'hint', 'confirm', 'submit']) {
          has(`dataLicensing.moves.${move}.${part}`);
        }
      }
      has('nav.dataLicensing');
      expect(at(catalogue, 'dataLicensing.title')).toBe(at(catalogue, 'nav.dataLicensing'));
    }
    for (const status of DATA_LICENCE_STATUSES) expect(LICENCE_TONES[status]).toBeDefined();
  });

  it('says accepting charges the price to the saved card, in both languages (TASK-106j)', () => {
    expect(messages.dataLicensing.terms.notCharged).toMatch(
      /charges this price to your saved card/u,
    );
    expect(esMessages.dataLicensing.terms.notCharged).toMatch(/se cobra a tu tarjeta guardada/u);
  });

  it('reads ?done= through the closed list only', () => {
    for (const outcome of DATA_LICENSING_OUTCOMES) {
      expect(dataLicensingOutcomeOf(outcome)).toBe(outcome);
    }
    expect(dataLicensingOutcomeOf('<b>hi</b>')).toBeUndefined();
    expect(dataLicensingOutcomeOf(['accepted'])).toBeUndefined();
  });
});
