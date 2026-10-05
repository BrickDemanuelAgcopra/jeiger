/**
 * The Certified Partner section's rules (TASK-106g · `MON-3`).
 *
 * Every control is swept against the contracts table the service asks, in
 * both directions: Apply against `LIVE_CERTIFICATION_STATES` (the unique
 * index behind `conflict`), Withdraw against `certificationTransition`,
 * report/dispute against `referralJobTransition`, Pay against
 * `partnerStatementPayable`. The value reader converts in the **job's** own
 * currency once a first report fixed it, whatever the form sends. Every code,
 * state and outcome the section can draw is worded in both catalogues, and
 * the node is held to the routes' permission and to the seeded notice copy
 * that names it.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  CERTIFICATION_STATES,
  COMMISSION_ENTRY_CAUSES,
  LIVE_CERTIFICATION_STATES,
  PARTNER_REJECTIONS,
  PARTNER_STATEMENT_STATUSES,
  REFERRAL_JOB_STATES,
  certificationTransition,
  permissionsForGrants,
  referralJobTransition,
  type CertificationState,
  type CertifiedProgram,
} from '@jeiger/contracts';

vi.mock('@/actions/certified.actions', () => {
  const idle = vi.fn(async () => undefined);
  return {
    applyForCertification: idle,
    becomePartnerBillingMember: idle,
    disputeJob: idle,
    payPartnerStatement: idle,
    reportJobValue: idle,
    withdrawCertification: idle,
  };
});

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { ValueForm } from '@/components/certified/certified-forms';
import {
  CERTIFIED_PERMISSION,
  CERTIFIED_TABS,
  certifiedJobPath,
  certifiedStatementPath,
  certifiedTabPath,
  visibleCertifiedTabs,
} from '@/lib/certified-nav';
import {
  CERTIFICATION_TONES,
  CERTIFIED_OUTCOMES,
  CERTIFIED_REFUSALS,
  JOB_TONES,
  STATEMENT_TONES,
  certifiedOutcomeOf,
  certifiedRefusalKey,
  cursorOf,
  holdsPlace,
  jobMovesFor,
  parseDisputeForm,
  parseValueForm,
  programsToApply,
  statementErrorKey,
  statementPayable,
  valueControlOf,
  withdrawable,
} from '@/lib/certified-view';
import { NAV_NODES, visibleNodes } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const JOB = '55555555-2222-4333-8444-555555555555';
const API = resolve(import.meta.dirname, '../../../api/src/modules');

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

function program(id: string, state: CertifiedProgram['state'] = 'open'): CertifiedProgram {
  return {
    id,
    categoryId: '66666666-2222-4333-8444-555555555555',
    name: `Program ${id.slice(0, 4)}`,
    description: null,
    badgeLabel: 'Certified',
    criteria: [{ key: 'licensed', label: 'Licensed' }],
    estimates: [],
    state,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

describe('the Certified Partner node', () => {
  it('is drawn on the key every partner route asks, for Billing Only and not for Marketing', () => {
    const node = NAV_NODES.find((entry) => entry.segment === 'certified');
    expect(node?.permission).toBe(CERTIFIED_PERMISSION);
    expect(node?.built).toBe(true);
    for (const tab of CERTIFIED_TABS) expect(tab.permission).toBe(CERTIFIED_PERMISSION);

    const billingOnly = permissionsForGrants([{ role: 'business.billing_only', scopeId: null }]);
    const marketing = permissionsForGrants([{ role: 'business.marketing', scopeId: null }]);
    expect(visibleNodes(billingOnly).map((entry) => entry.segment)).toContain('certified');
    expect(visibleNodes(marketing).map((entry) => entry.segment)).not.toContain('certified');
    expect(visibleCertifiedTabs(billingOnly)).toHaveLength(CERTIFIED_TABS.length);
    expect(visibleCertifiedTabs(marketing)).toEqual([]);
  });

  it('names the permission the API controllers ask (PRD §12 q1100)', () => {
    const certifications = readFileSync(
      resolve(API, 'monetization/partners/business-certifications.controller.ts'),
      'utf8',
    );
    const billing = readFileSync(
      resolve(API, 'monetization/partners/billing/partner-billing-account.service.ts'),
      'utf8',
    );
    expect(certifications).toContain(`const PERMISSION = '${CERTIFIED_PERMISSION}'`);
    expect(billing).toMatch(new RegExp(`BILLING_PERMISSION\\b[^=]*= '${CERTIFIED_PERMISSION}'`));
  });

  it('is called what the seeded payment-failed notice tells the member to open', () => {
    const copy = readFileSync(resolve(API, 'notification/seed/partner-billing-copy.ts'), 'utf8');
    expect(copy).toContain(`the ${messages.nav.certified} section`);
    expect(messages.certified.title).toBe(messages.nav.certified);
  });

  it('builds its paths under /b/:id/certified', () => {
    expect(certifiedTabPath(BUSINESS, '')).toBe(`/b/${BUSINESS}/certified`);
    expect(certifiedTabPath(BUSINESS, 'statements')).toBe(`/b/${BUSINESS}/certified/statements`);
    expect(certifiedJobPath(BUSINESS, JOB)).toBe(`/b/${BUSINESS}/certified/jobs/${JOB}`);
    expect(certifiedStatementPath(BUSINESS, JOB)).toBe(
      `/b/${BUSINESS}/certified/statements/${JOB}`,
    );
  });
});

describe('Apply', () => {
  const ID = '77777777-2222-4333-8444-555555555555';

  it('is offered exactly where the business holds no live place (the service’s unique index)', () => {
    for (const state of CERTIFICATION_STATES) {
      const offered = programsToApply([program(ID)], [{ programId: ID, state }]);
      const live = (LIVE_CERTIFICATION_STATES as readonly CertificationState[]).includes(state);
      expect(offered.length === 1, state).toBe(!live);
      expect(holdsPlace(state), state).toBe(live);
    }
  });

  it('is never offered for a program that is not open', () => {
    expect(programsToApply([program(ID, 'draft'), program(ID, 'closed')], [])).toEqual([]);
    expect(programsToApply([program(ID)], [])).toHaveLength(1);
  });

  it('ignores a place held in another program', () => {
    const other = '88888888-2222-4333-8444-555555555555';
    expect(programsToApply([program(ID)], [{ programId: other, state: 'certified' }])).toHaveLength(
      1,
    );
  });
});

describe('Withdraw, report, dispute and pay', () => {
  it('draws Withdraw exactly where certificationTransition moves', () => {
    for (const state of CERTIFICATION_STATES) {
      expect(withdrawable(state), state).toBe(certificationTransition(state, 'withdraw') !== null);
    }
    expect(withdrawable('certified')).toBe(true);
    expect(withdrawable('revoked')).toBe(false);
  });

  it('draws report and dispute exactly where referralJobTransition moves', () => {
    for (const state of REFERRAL_JOB_STATES) {
      const moves = jobMovesFor(state);
      expect(moves.report, state).toBe(referralJobTransition(state, 'report') !== null);
      expect(moves.dispute, state).toBe(referralJobTransition(state, 'dispute') !== null);
    }
    expect(jobMovesFor('disputed')).toEqual({ report: false, dispute: false });
  });

  it('draws Pay on a failed statement only', () => {
    for (const status of PARTNER_STATEMENT_STATUSES) {
      expect(statementPayable(status), status).toBe(status === 'failed');
    }
  });

  it('words a failed statement’s error, and nothing for none', () => {
    expect(statementErrorKey(null)).toBeUndefined();
    expect(statementErrorKey('no_method')).toBe('certified.errors.no_method');
    expect(statementErrorKey('no_billing_member')).toBe('certified.errors.no_billing_member');
    expect(statementErrorKey('card_declined')).toBe('certified.errors.declined');
  });
});

describe('the value form', () => {
  it('reads a first report in the currency it names, by that currency’s exponent', () => {
    const job = { currency: null };
    expect(parseValueForm(formOf({ value: '1,250.50', currency: 'cad' }), job)).toEqual({
      ok: true,
      data: { valueMinor: 125_050, currency: 'CAD' },
    });
    expect(parseValueForm(formOf({ value: '1250', currency: 'JPY' }), job)).toEqual({
      ok: true,
      data: { valueMinor: 1250, currency: 'JPY' },
    });
    expect(parseValueForm(formOf({ value: '1.250', currency: 'KWD' }), job)).toEqual({
      ok: true,
      data: { valueMinor: 1250, currency: 'KWD' },
    });
  });

  it('holds a revision to the job’s own currency, whatever the form sends', () => {
    expect(parseValueForm(formOf({ value: '500', currency: 'USD' }), { currency: 'JPY' })).toEqual({
      ok: true,
      data: { valueMinor: 500, currency: 'JPY' },
    });
  });

  it('puts an unreadable value and a missing currency on their own boxes', () => {
    const bad = parseValueForm(formOf({ value: 'lots', currency: 'CAD' }), { currency: null });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.fieldErrors.map((error) => valueControlOf(error.path))).toEqual(['value']);
      expect(bad.fieldErrors[0]?.message).toBe(
        'Enter what the job was worth as a number, like 1250.50.',
      );
    }
    const noCurrency = parseValueForm(formOf({ value: '10', currency: '' }), { currency: null });
    expect(noCurrency.ok).toBe(false);
    if (!noCurrency.ok) {
      expect(noCurrency.fieldErrors.map((error) => valueControlOf(error.path))).toContain(
        'currency',
      );
    }
  });

  it('refuses a dispute with no reason', () => {
    expect(parseDisputeForm(formOf({ reason: '   ' }))).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'reason', message: 'Say why the commission is wrong.' }],
    });
    expect(parseDisputeForm(formOf({ reason: 'Smaller job.' }))).toEqual({
      ok: true,
      data: { reason: 'Smaller job.' },
    });
  });

  function renderValueForm(job: {
    readonly valueMinor: number | null;
    readonly currency: string | null;
  }): HTMLFormElement {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ValueForm
          businessId={BUSINESS}
          job={{ id: JOB, ...job }}
          csrfField={<input type="hidden" name="csrf" value="token" />}
        />
      </NextIntlClientProvider>,
    );
    return screen.getByTestId('value-form') as HTMLFormElement;
  }

  it('draws a revision with the stored value and the currency read-only, and reads it back', () => {
    const form = renderValueForm({ valueMinor: 250_000, currency: 'JPY' });
    const currency = screen.getByTestId('value-currency') as HTMLInputElement;
    expect(currency.readOnly).toBe(true);
    expect((screen.getByTestId('value-amount') as HTMLInputElement).value).toBe('250000');
    const sent = new FormData(form);
    expect(sent.get('businessId')).toBe(BUSINESS);
    expect(sent.get('jobId')).toBe(JOB);
    expect(parseValueForm(sent, { currency: 'JPY' })).toEqual({
      ok: true,
      data: { valueMinor: 250_000, currency: 'JPY' },
    });
    expect(screen.getByRole('button', { name: messages.certified.job.revise })).toBeTruthy();
  });

  it('draws a first report with an empty, editable currency', () => {
    renderValueForm({ valueMinor: null, currency: null });
    const currency = screen.getByTestId('value-currency') as HTMLInputElement;
    expect(currency.readOnly).toBe(false);
    expect(currency.value).toBe('');
    expect(screen.getByRole('button', { name: messages.certified.job.report })).toBeTruthy();
  });
});

describe('the words', () => {
  it('has a sentence for every refusal code in both languages, the partners module’s included', () => {
    for (const reason of PARTNER_REJECTIONS) expect(CERTIFIED_REFUSALS).toContain(reason);
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const code of CERTIFIED_REFUSALS) {
        const key = certifiedRefusalKey(code);
        expect(key, code).toBeDefined();
        expect(at(catalogue, key ?? ''), `${locale}:${code}`).toBeTypeOf('string');
      }
    }
    expect(certifiedRefusalKey('card_declined')).toBeUndefined();
    expect(certifiedRefusalKey(undefined)).toBeUndefined();
  });

  it('labels every state, status, cause and outcome in both languages, with a tone for each', () => {
    const groups: readonly (readonly [string, readonly string[]])[] = [
      ['states', CERTIFICATION_STATES],
      ['jobStates', REFERRAL_JOB_STATES],
      ['statementStatuses', PARTNER_STATEMENT_STATUSES],
      ['causes', COMMISSION_ENTRY_CAUSES],
      ['done', CERTIFIED_OUTCOMES],
      ['billingStatuses', ['current', 'past_due']],
      ['errors', ['no_method', 'no_billing_member', 'declined']],
    ];
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const [group, values] of groups) {
        for (const value of values) {
          expect(
            at(catalogue, `certified.${group}.${value}`),
            `${locale}:${group}.${value}`,
          ).toBeTypeOf('string');
        }
      }
      expect(at(catalogue, 'nav.certified'), locale).toBeTypeOf('string');
    }
    expect(Object.keys(CERTIFICATION_TONES).toSorted()).toEqual(
      [...CERTIFICATION_STATES].toSorted(),
    );
    expect(Object.keys(JOB_TONES).toSorted()).toEqual([...REFERRAL_JOB_STATES].toSorted());
    expect(Object.keys(STATEMENT_TONES).toSorted()).toEqual(
      [...PARTNER_STATEMENT_STATUSES].toSorted(),
    );
  });

  it('reads ?done= and ?after= through closed shapes only', () => {
    for (const outcome of CERTIFIED_OUTCOMES) expect(certifiedOutcomeOf(outcome)).toBe(outcome);
    expect(certifiedOutcomeOf('<script>')).toBeUndefined();
    expect(certifiedOutcomeOf(['applied'])).toBeUndefined();
    expect(cursorOf(JOB)).toBe(JOB);
    expect(cursorOf('1 OR 1=1')).toBeUndefined();
    expect(cursorOf(undefined)).toBeUndefined();
  });
});
