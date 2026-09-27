/**
 * The Quotes console's rules, held to the catalogues they restate (P93b).
 *
 * Each block is a sweep rather than a few examples, because the failure it
 * guards against is drift: a transition added to the lead or appointment
 * table, a reason added to `SERVICES_REJECT_REASONS`, a route directory nobody
 * put in the tab catalogue, a role granted the inbox.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPOINTMENT_DECISIONS,
  APPOINTMENT_DECISION_STATUS,
  APPOINTMENT_MODES,
  APPOINTMENT_STATUSES,
  DENY_REASONS,
  ROLES,
  SERVICES_REJECT_REASONS,
  SERVICE_GUARANTEE_STATUSES,
  SERVICE_GUARANTEE_UNMET,
  SERVICE_LEAD_SOURCES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  SERVICE_QUOTE_PRICE_TYPES,
  ServiceQuoteWriteSchema,
  ServiceRulesViewSchema,
  ServiceSettingsWriteSchema,
  canTransitionAppointment,
  canTransitionServiceLead,
  permissionsForGrants,
  type ServiceQuestion,
} from '@jeiger/contracts';

import { NAV_NODES } from '@/lib/nav';
import {
  QUOTE_FIELDS as Q,
  SETTINGS_FIELDS as S,
  WINDOW_PREFIX,
  controlOf,
  fromMinor,
  parseQuoteForm,
  parseSettingsForm,
  toMinor,
} from '@/lib/quotes-form';
import {
  QUOTES_PERMISSION,
  QUOTES_TABS,
  quotesLeadPath,
  quotesTabPath,
  visibleQuotesTabs,
} from '@/lib/quotes-nav';
import {
  LEAD_ACTIONS,
  LEAD_ACTION_TARGET,
  QUOTES_OUTCOMES,
  QUOTE_SURFACE_REFUSALS,
  answerText,
  appointmentDecisionsFor,
  durationParts,
  leadActionsFor,
  leadStatusOf,
  pageOffsetOf,
  percentOf,
  quoteRefusalKey,
  quotesOutcomeOf,
  QUOTES_PAGE_SIZE,
} from '@/lib/quotes-view';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const LEAD = '55555555-2222-4333-8444-666666666666';

type Catalogue = Record<string, Record<string, unknown>>;
const read = (locale: string): { quotes: Catalogue } =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as { quotes: Catalogue };
const catalogues = { en: read('en'), es: read('es') };

describe('the lead moves', () => {
  it('are the transition table, plus the service’s "project still open" rule for a quote', () => {
    for (const status of SERVICE_LEAD_STATUSES) {
      for (const projectStatus of SERVICE_PROJECT_STATUSES) {
        const offered = leadActionsFor({ status, project: { status: projectStatus } });
        for (const action of LEAD_ACTIONS) {
          const table = canTransitionServiceLead(status, LEAD_ACTION_TARGET[action]);
          const expected = action === 'quote' ? table && projectStatus === 'open' : table;
          expect(offered.includes(action), `${status}/${projectStatus}/${action}`).toBe(expected);
        }
      }
    }
  });

  it('offers nothing on a settled lead and all three on a fresh one in an open project', () => {
    for (const status of ['declined', 'won', 'lost', 'cancelled'] as const) {
      expect(leadActionsFor({ status, project: { status: 'open' } })).toEqual([]);
    }
    expect(leadActionsFor({ status: 'new', project: { status: 'open' } })).toEqual([
      'quote',
      'decline',
      'won',
    ]);
    // Hired elsewhere a minute ago: no quote, but a business may still say no or mark won.
    expect(leadActionsFor({ status: 'viewed', project: { status: 'hired' } })).toEqual([
      'decline',
      'won',
    ]);
  });
});

describe('the appointment decisions', () => {
  it('are the transition table read through APPOINTMENT_DECISION_STATUS', () => {
    for (const status of APPOINTMENT_STATUSES) {
      const offered = appointmentDecisionsFor(status);
      for (const decision of APPOINTMENT_DECISIONS) {
        expect(offered.includes(decision), `${status}/${decision}`).toBe(
          canTransitionAppointment(status, APPOINTMENT_DECISION_STATUS[decision]),
        );
      }
    }
    expect(appointmentDecisionsFor('requested')).toEqual(['confirm', 'decline', 'cancel']);
    expect(appointmentDecisionsFor('confirmed')).toEqual(['cancel', 'complete']);
    expect(appointmentDecisionsFor('completed')).toEqual([]);
  });
});

describe('the wording', () => {
  it('has a sentence for every refusal the API or can() can give, in both languages', () => {
    expect(QUOTE_SURFACE_REFUSALS).toEqual([
      ...SERVICES_REJECT_REASONS,
      ...DENY_REASONS,
      'service_unavailable',
    ]);
    for (const [locale, messages] of Object.entries(catalogues)) {
      for (const code of QUOTE_SURFACE_REFUSALS) {
        expect(messages.quotes['refusals']?.[code], `${locale}:${code}`).toBeTypeOf('string');
        expect(quoteRefusalKey(code)).toBe(`quotes.refusals.${code}`);
      }
    }
    // An unknown code keeps the API's own sentence.
    expect(quoteRefusalKey('something_new')).toBeUndefined();
    expect(quoteRefusalKey(undefined)).toBeUndefined();
  });

  it('labels every value of every catalogue it draws, in both languages', () => {
    const sweeps: [string, readonly string[]][] = [
      ['statuses', SERVICE_LEAD_STATUSES],
      ['appointmentStatuses', APPOINTMENT_STATUSES],
      ['sources', SERVICE_LEAD_SOURCES],
      ['timings', SERVICE_PROJECT_TIMINGS],
      ['priceTypes', SERVICE_QUOTE_PRICE_TYPES],
      ['modes', APPOINTMENT_MODES],
      ['decisions', APPOINTMENT_DECISIONS],
      ['guarantee', SERVICE_GUARANTEE_STATUSES],
      ['unmet', SERVICE_GUARANTEE_UNMET],
      ['done', QUOTES_OUTCOMES],
    ];
    for (const [locale, messages] of Object.entries(catalogues)) {
      for (const [group, values] of sweeps) {
        for (const value of values) {
          expect(messages.quotes[group]?.[value], `${locale}:${group}.${value}`).toBeTypeOf(
            'string',
          );
        }
      }
    }
  });

  it('reads only closed-list outcomes from the URL', () => {
    for (const outcome of QUOTES_OUTCOMES) expect(quotesOutcomeOf(outcome)).toBe(outcome);
    expect(quotesOutcomeOf('<script>')).toBeUndefined();
    expect(quotesOutcomeOf(['quoted'])).toBeUndefined();
  });
});

describe('the tabs', () => {
  const dir = resolve(import.meta.dirname, '../../src/app/(dashboard)/b/[businessId]/quotes');

  it('each has a page, and every page under quotes/ is a tab or a lead', () => {
    for (const tab of QUOTES_TABS) {
      expect(existsSync(join(dir, tab.segment, 'page.tsx')), tab.segment).toBe(true);
    }
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    expect(dirs).toEqual(
      ['[leadId]', ...QUOTES_TABS.map((tab) => tab.segment).filter((s) => s !== '')].toSorted(),
    );
  });

  it('asks the permission every services route asks, as the API states it', () => {
    const lead = ServiceRulesViewSchema.shape.leadPermission.value;
    expect(QUOTES_PERMISSION).toBe(lead);
    for (const tab of QUOTES_TABS) expect(tab.permission, tab.segment).toBe(lead);
    const node = NAV_NODES.find((entry) => entry.segment === 'quotes');
    expect(node?.permission).toBe(lead);
    expect(node?.built).toBe(true);
  });

  it('splits by permission and never by role, as the shipped catalogue grants them', () => {
    const tabsOf = (role: string): string[] =>
      visibleQuotesTabs(permissionsForGrants([{ role, scopeId: BUSINESS }])).map(
        (tab) => tab.segment,
      );
    const all = QUOTES_TABS.map((tab) => tab.segment);
    for (const role of ROLES.filter((entry) => entry.scope === 'business')) {
      const held = permissionsForGrants([{ role: role.key, scopeId: BUSINESS }]);
      expect(tabsOf(role.key), role.key).toEqual(held.includes(QUOTES_PERMISSION) ? all : []);
    }
    // The shapes the e2e walks, named so a catalogue change is seen here first.
    expect(tabsOf('business.customer_service')).toEqual(all);
    expect(tabsOf('business.marketing')).toEqual([]);
  });

  it('builds paths under the listing', () => {
    expect(quotesTabPath(BUSINESS, '')).toBe(`/b/${BUSINESS}/quotes`);
    expect(quotesTabPath(BUSINESS, 'nearby')).toBe(`/b/${BUSINESS}/quotes/nearby`);
    expect(quotesLeadPath(BUSINESS, LEAD)).toBe(`/b/${BUSINESS}/quotes/${LEAD}`);
  });
});

describe('the query readers', () => {
  it('reads a status from the catalogue alone', () => {
    for (const status of SERVICE_LEAD_STATUSES) expect(leadStatusOf(status)).toBe(status);
    expect(leadStatusOf('open')).toBeUndefined();
    expect(leadStatusOf(['new'])).toBeUndefined();
  });

  it('reads an offset only on a page boundary', () => {
    expect(pageOffsetOf(undefined)).toBe(0);
    expect(pageOffsetOf(String(QUOTES_PAGE_SIZE * 2))).toBe(QUOTES_PAGE_SIZE * 2);
    expect(pageOffsetOf('7')).toBe(0);
    expect(pageOffsetOf('-25')).toBe(0);
    expect(pageOffsetOf('1e3')).toBe(0);
  });
});

describe('the figures', () => {
  it('words only units that are not zero', () => {
    expect(durationParts(0)).toEqual({ days: 0, hours: 0, minutes: 0 });
    expect(durationParts(125)).toEqual({ days: 0, hours: 2, minutes: 5 });
    expect(durationParts(24 * 60)).toEqual({ days: 1, hours: 0, minutes: 0 });
    expect(durationParts(-3)).toEqual({ days: 0, hours: 0, minutes: 0 });
  });

  it('keeps an unmeasured rate unmeasured, never 0 %', () => {
    expect(percentOf(null)).toBeNull();
    expect(percentOf(0)).toBe(0);
    expect(percentOf(0.666)).toBe(67);
  });

  it('labels an answer by the question as it was asked', () => {
    const question: ServiceQuestion = {
      key: 'rooms',
      type: 'multi_choice',
      label: 'Which rooms?',
      help: null,
      required: true,
      options: [
        { key: 'kitchen', label: 'Kitchen' },
        { key: 'bath', label: 'Bathroom' },
      ],
      min: null,
      max: null,
      maxLength: null,
    };
    const words = { yes: 'Yes', no: 'No', none: '—' };
    expect(answerText(question, ['bath', 'kitchen'], words)).toBe('Bathroom, Kitchen');
    expect(answerText({ ...question, type: 'single_choice' }, 'kitchen', words)).toBe('Kitchen');
    expect(answerText({ ...question, type: 'yes_no', options: null }, false, words)).toBe('No');
    expect(answerText({ ...question, type: 'number', options: null }, 3, words)).toBe('3');
    expect(answerText(question, undefined, words)).toBe('—');
  });
});

describe('the quote reader', () => {
  function quoteForm(values: Record<string, string>): FormData {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return form;
  }

  it('reads a fixed price in the currency’s own minor units', () => {
    const gbp = parseQuoteForm(
      quoteForm({
        [Q.priceType]: 'fixed',
        [Q.amount]: '1,250.50',
        [Q.currency]: 'gbp',
        [Q.message]: 'Hi',
      }),
    );
    expect(gbp.ok && gbp.data).toMatchObject({ amountMinor: 125_050, currency: 'GBP' });
    const jpy = parseQuoteForm(
      quoteForm({
        [Q.priceType]: 'fixed',
        [Q.amount]: '5000',
        [Q.currency]: 'JPY',
        [Q.message]: 'Hi',
      }),
    );
    expect(jpy.ok && jpy.data.amountMinor).toBe(5000);
    expect(toMinor('', 'GBP')).toBeNull();
    expect(Number.isNaN(toMinor('12,5.x', 'GBP'))).toBe(true);
    expect(fromMinor(125_050, 'GBP')).toBe('1250.50');
    expect(fromMinor(5000, 'JPY')).toBe('5000');
  });

  it('sends what the schema accepts for each price type, and nothing it would refuse', () => {
    const base = {
      [Q.amount]: '100',
      [Q.maxAmount]: '200',
      [Q.currency]: 'GBP',
      [Q.message]: 'Hi',
    };
    for (const priceType of SERVICE_QUOTE_PRICE_TYPES) {
      const parsed = parseQuoteForm(quoteForm({ ...base, [Q.priceType]: priceType }));
      expect(parsed.ok, priceType).toBe(true);
      if (parsed.ok) expect(ServiceQuoteWriteSchema.safeParse(parsed.data).success).toBe(true);
    }
    const onSite = parseQuoteForm(quoteForm({ ...base, [Q.priceType]: 'on_site' }));
    expect(onSite.ok && onSite.data).toMatchObject({ amountMinor: null, currency: null });
  });

  it('binds a refusal to the box somebody typed into', () => {
    const noAmount = parseQuoteForm(
      quoteForm({ [Q.priceType]: 'fixed', [Q.currency]: 'GBP', [Q.message]: 'Hi' }),
    );
    expect(noAmount.ok).toBe(false);
    if (!noAmount.ok) {
      expect(noAmount.failure.fieldErrors.map((error) => controlOf(error.path))).toContain(
        Q.amount,
      );
    }
    const badAmount = parseQuoteForm(
      quoteForm({
        [Q.priceType]: 'fixed',
        [Q.amount]: 'lots',
        [Q.currency]: 'GBP',
        [Q.message]: 'Hi',
      }),
    );
    expect(badAmount.ok).toBe(false);
    const inverted = parseQuoteForm(
      quoteForm({
        [Q.priceType]: 'range',
        [Q.amount]: '300',
        [Q.maxAmount]: '200',
        [Q.currency]: 'GBP',
        [Q.message]: 'Hi',
      }),
    );
    expect(!inverted.ok && inverted.failure.fieldErrors.map((e) => controlOf(e.path))).toContain(
      Q.maxAmount,
    );
    expect(controlOf('appointments.windows.1.0.opens')).toBe('windows');
  });
});

describe('the settings reader', () => {
  function settingsForm(values: Record<string, string>): FormData {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return form;
  }

  it('reads switches, the mode and the Hours grid, as the API parses them', () => {
    const parsed = parseSettingsForm(
      settingsForm({
        [S.acceptingLeads]: 'on',
        [S.mode]: 'jeiger',
        [S.slotMinutes]: '30',
        [`${WINDOW_PREFIX}day-1-opens-0`]: '09:00',
        [`${WINDOW_PREFIX}day-1-closes-0`]: '12:00',
        [`${WINDOW_PREFIX}day-1-opens-1`]: '13:00',
        [`${WINDOW_PREFIX}day-1-closes-1`]: '17:00',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data).toEqual({
      acceptingLeads: true,
      nearbyJobs: false,
      appointments: {
        mode: 'jeiger',
        bookingUrl: null,
        slotMinutes: 30,
        windows: {
          '1': [
            { opens: '09:00', closes: '12:00' },
            { opens: '13:00', closes: '17:00' },
          ],
        },
      },
    });
    expect(ServiceSettingsWriteSchema.safeParse(parsed.data).success).toBe(true);
  });

  it('sends only the value the chosen mode uses, and keeps the grid whatever the mode', () => {
    const parsed = parseSettingsForm(
      settingsForm({
        [S.mode]: 'booking_url',
        [S.bookingUrl]: 'https://example.com/book',
        [S.slotMinutes]: '30',
        [`${WINDOW_PREFIX}day-2-opens-0`]: '10:00',
        [`${WINDOW_PREFIX}day-2-closes-0`]: '11:00',
      }),
    );
    expect(parsed.ok && parsed.data.appointments).toEqual({
      mode: 'booking_url',
      bookingUrl: 'https://example.com/book',
      slotMinutes: null,
      windows: { '2': [{ opens: '10:00', closes: '11:00' }] },
    });
  });

  it('refuses what the API refuses, on the control that holds it', () => {
    const noLink = parseSettingsForm(settingsForm({ [S.mode]: 'booking_url' }));
    expect(!noLink.ok && noLink.failure.fieldErrors.map((e) => controlOf(e.path))).toContain(
      S.bookingUrl,
    );
    const noSlot = parseSettingsForm(settingsForm({ [S.mode]: 'jeiger' }));
    expect(!noSlot.ok && noSlot.failure.fieldErrors.map((e) => controlOf(e.path))).toContain(
      S.slotMinutes,
    );
    const halfWindow = parseSettingsForm(
      settingsForm({
        [S.mode]: 'jeiger',
        [S.slotMinutes]: '30',
        [`${WINDOW_PREFIX}day-3-opens-0`]: '09:00',
      }),
    );
    expect(halfWindow.ok).toBe(false);
  });
});
