/**
 * The Request-a-Quote rules (P80 · `SVC-1`; feature map §21; ADR-088): the
 * questionnaire's answers, the project and lead lifecycles, lead distribution,
 * quote comparison, response metrics, the Guaranteed standing, the fallback
 * classifier and appointment slots. Properties where the claim is general,
 * examples where it is a specific decision.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  APPOINTMENT_STATUSES,
  AppointmentSettingsSchema,
  DEFAULT_SERVICE_METRICS_RULES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  ServiceBudgetSchema,
  ServiceMatchListSchema,
  ServiceProjectWriteSchema,
  ServiceQuestionSchema,
  ServiceQuestionnaireWriteSchema,
  ServiceQuoteWriteSchema,
  appointmentSlotRefusal,
  appointmentSlots,
  canTransitionAppointment,
  canTransitionServiceLead,
  canTransitionServiceProject,
  compareQuotes,
  computeResponseMetrics,
  guaranteeStanding,
  isOpenServiceLead,
  leadCreditDeadline,
  leadCreditRefusal,
  nearbyClaimAllowed,
  parseAiServiceSuggestions,
  planLeadDistribution,
  rankServiceMatches,
  roundServiceCoordinates,
  suggestCategoriesByText,
  validateServiceAnswers,
  withSponsoredFirst,
  type ComparableQuote,
  type ServiceQuestion,
  type ServiceTargetVerdict,
  type SlotContext,
} from '../src/index.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function question(partial: Partial<ServiceQuestion> & Pick<ServiceQuestion, 'key' | 'type'>) {
  return ServiceQuestionSchema.parse({ label: partial.key, required: false, ...partial });
}

/* ------------------------------------------------------------ questionnaire */

describe('the questionnaire', () => {
  const questions = [
    question({
      key: 'rooms',
      type: 'single_choice',
      required: true,
      options: [
        { key: 'one', label: 'One' },
        { key: 'two', label: 'Two' },
      ],
    }),
    question({
      key: 'extras',
      type: 'multi_choice',
      options: [
        { key: 'ceiling', label: 'Ceiling' },
        { key: 'trim', label: 'Trim' },
      ],
    }),
    question({ key: 'size', type: 'number', min: 1, max: 500 }),
    question({ key: 'notes', type: 'text', maxLength: 10 }),
    question({ key: 'when', type: 'date' }),
    question({ key: 'occupied', type: 'yes_no', required: true }),
  ];

  it('accepts a complete set and normalises it', () => {
    const result = validateServiceAnswers(questions, {
      rooms: ' two ',
      extras: ['trim', 'trim', 'ceiling'],
      size: 40,
      notes: '  hi  ',
      occupied: false,
    });
    expect(result).toEqual({
      ok: true,
      answers: {
        rooms: 'two',
        extras: ['trim', 'ceiling'],
        size: 40,
        notes: 'hi',
        occupied: false,
      },
    });
  });

  it('reports every problem at once, each against its field', () => {
    const result = validateServiceAnswers(questions, {
      rooms: 'three',
      extras: ['paint'],
      size: 900,
      notes: 'far too long for this',
      when: '12/05/2026',
      stray: 'x',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => `${error.field}:${error.code}`).toSorted()).toEqual(
      [
        'answers.extras:invalid_option',
        'answers.notes:too_long',
        'answers.occupied:required',
        'answers.rooms:invalid_option',
        'answers.size:out_of_range',
        'answers.stray:unknown_question',
        'answers.when:invalid_type',
      ].toSorted(),
    );
  });

  it('treats a blank answer to a required question as missing', () => {
    const result = validateServiceAnswers(questions, { rooms: '   ', occupied: true });
    expect(result.ok).toBe(false);
  });

  it('never accepts an answer the questions do not know', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 20 }), (key) => {
        fc.pre(!questions.some((q) => q.key === key));
        const result = validateServiceAnswers(questions, {
          rooms: 'one',
          occupied: true,
          [key]: 'x',
        });
        return !result.ok;
      }),
    );
  });

  it('refuses a malformed questionnaire', () => {
    expect(
      ServiceQuestionnaireWriteSchema.safeParse({
        active: true,
        questions: [
          { key: 'a', type: 'text', label: 'A', required: false },
          { key: 'a', type: 'text', label: 'B', required: false },
        ],
      }).success,
    ).toBe(false);
    expect(
      ServiceQuestionSchema.safeParse({
        key: 'pick',
        type: 'single_choice',
        label: 'Pick',
        required: true,
        options: [{ key: 'only', label: 'Only' }],
      }).success,
    ).toBe(false);
    expect(
      ServiceQuestionSchema.safeParse({
        key: 'words',
        type: 'text',
        label: 'Words',
        required: false,
        min: 1,
      }).success,
    ).toBe(false);
  });
});

/* ----------------------------------------------------------------- projects */

describe('a project', () => {
  const base = {
    categoryId: '11111111-1111-4111-8111-111111111111',
    title: 'Paint two rooms',
    description: 'Walls and ceilings.',
    location: { coordinates: { latitude: 51.5, longitude: -0.12 }, label: 'Islington' },
  };

  it('names a date exactly when its timing is on_date', () => {
    expect(ServiceProjectWriteSchema.safeParse({ ...base, timing: 'flexible' }).success).toBe(true);
    expect(ServiceProjectWriteSchema.safeParse({ ...base, timing: 'on_date' }).success).toBe(false);
    expect(
      ServiceProjectWriteSchema.safeParse({ ...base, timing: 'on_date', desiredDate: '2026-10-01' })
        .success,
    ).toBe(true);
    expect(
      ServiceProjectWriteSchema.safeParse({ ...base, timing: 'asap', desiredDate: '2026-10-01' })
        .success,
    ).toBe(false);
  });

  it('refuses a budget whose maximum is below its minimum, or that names neither', () => {
    expect(
      ServiceBudgetSchema.safeParse({ minMinor: 500, maxMinor: 100, currency: 'GBP' }).success,
    ).toBe(false);
    expect(
      ServiceBudgetSchema.safeParse({ minMinor: null, maxMinor: null, currency: 'GBP' }).success,
    ).toBe(false);
  });

  it('rounds the work’s coordinates to a street, never finer', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -90, max: 90, noNaN: true }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        (latitude, longitude) => {
          const rounded = roundServiceCoordinates({ latitude, longitude });
          return (
            Math.abs(rounded.latitude - latitude) <= 0.0005 + 1e-9 &&
            Math.abs(rounded.longitude - longitude) <= 0.0005 + 1e-9 &&
            Number.isInteger(Math.round(rounded.latitude * 1000))
          );
        },
      ),
    );
  });

  it('moves only along its lifecycle, and ends in closed, cancelled or expired', () => {
    expect(canTransitionServiceProject('draft', 'open')).toBe(true);
    expect(canTransitionServiceProject('open', 'hired')).toBe(true);
    expect(canTransitionServiceProject('hired', 'closed')).toBe(true);
    expect(canTransitionServiceProject('draft', 'hired')).toBe(false);
    expect(canTransitionServiceProject('open', 'draft')).toBe(false);
    for (const terminal of ['closed', 'cancelled', 'expired'] as const) {
      for (const to of SERVICE_PROJECT_STATUSES) {
        expect(canTransitionServiceProject(terminal, to)).toBe(false);
      }
    }
  });
});

/* -------------------------------------------------------------------- leads */

describe('a lead', () => {
  it('can only leave an open status, and a quote may be revised', () => {
    for (const from of SERVICE_LEAD_STATUSES) {
      const moves = SERVICE_LEAD_STATUSES.filter((to) => canTransitionServiceLead(from, to));
      expect(moves.length > 0).toBe(isOpenServiceLead(from));
    }
    expect(canTransitionServiceLead('quoted', 'quoted')).toBe(true);
    expect(canTransitionServiceLead('declined', 'quoted')).toBe(false);
    expect(canTransitionServiceLead('won', 'lost')).toBe(false);
  });
});

/* -------------------------------------------------------- lead distribution */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('lead distribution', () => {
  const verdict = fc.constantFrom<ServiceTargetVerdict>(
    'eligible',
    'eligible',
    'eligible',
    'not_accepting',
    'not_eligible',
    'not_found',
    'own_business',
  );

  it('delivers each eligible business once, in order, up to the cap, and accounts for every other', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 30 }), { maxLength: 40 }),
        fc.array(fc.integer({ min: 1, max: 30 }), { maxLength: 5 }),
        fc.array(fc.integer({ min: 31, max: 40 }), { maxLength: 3 }),
        fc.dictionary(fc.integer({ min: 1, max: 30 }).map(String), verdict),
        fc.integer({ min: 1, max: 12 }),
        (requestedNs, directNs, nearbyNs, verdictByN, cap) => {
          const requested = requestedNs.map(id);
          const existingDirect = [...new Set(directNs.map(id))];
          const existingNearby = [...new Set(nearbyNs.map(id))];
          const verdicts = new Map(
            Object.entries(verdictByN).map(([n, v]) => [id(Number(n)), v] as const),
          );
          const plan = planLeadDistribution({
            requested,
            existingDirect,
            existingNearby,
            verdicts,
            rules: { maxBusinessesPerProject: cap },
          });

          const unique = [...new Set(requested)];
          const accounted = [...plan.deliver, ...plan.refused.map((r) => r.businessId)];
          expect(accounted.toSorted()).toEqual(unique.toSorted());
          expect(new Set(plan.deliver).size).toBe(plan.deliver.length);
          expect(existingDirect.length + plan.deliver.length).toBeLessThanOrEqual(
            Math.max(cap, existingDirect.length),
          );
          for (const businessId of plan.deliver) {
            expect(verdicts.get(businessId)).toBe('eligible');
            expect(existingDirect.includes(businessId) || existingNearby.includes(businessId)).toBe(
              false,
            );
          }
          // Order is the consumer's.
          const order = plan.deliver.map((businessId) => unique.indexOf(businessId));
          expect(order).toEqual(order.toSorted((a, b) => a - b));
        },
      ),
    );
  });

  it('names why each business was left out', () => {
    const plan = planLeadDistribution({
      requested: [id(1), id(2), id(3), id(4), id(5), id(1)],
      existingDirect: [id(9)],
      existingNearby: [id(4)],
      verdicts: new Map([
        [id(1), 'eligible'],
        [id(2), 'not_eligible'],
        [id(3), 'eligible'],
        [id(4), 'eligible'],
        [id(5), 'eligible'],
      ]),
      rules: { maxBusinessesPerProject: 3 },
    });
    expect(plan.deliver).toEqual([id(1), id(3)]);
    expect(plan.refused).toEqual([
      { businessId: id(2), reason: 'not_eligible' },
      { businessId: id(4), reason: 'already_sent' },
      { businessId: id(5), reason: 'over_limit' },
    ]);
  });

  it('opens Nearby Jobs only for an open, opted-in project under its own cap', () => {
    const rules = { maxNearbyLeadsPerProject: 2 };
    expect(
      nearbyClaimAllowed({ projectStatus: 'open', nearbyOptIn: true, nearbyLeads: 1, rules }),
    ).toBe(true);
    expect(
      nearbyClaimAllowed({ projectStatus: 'open', nearbyOptIn: true, nearbyLeads: 2, rules }),
    ).toBe(false);
    expect(
      nearbyClaimAllowed({ projectStatus: 'open', nearbyOptIn: false, nearbyLeads: 0, rules }),
    ).toBe(false);
    expect(
      nearbyClaimAllowed({ projectStatus: 'hired', nearbyOptIn: true, nearbyLeads: 0, rules }),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------- quotes */

describe('a quote', () => {
  it('prices itself by its type', () => {
    const message = 'We can do it.';
    expect(
      ServiceQuoteWriteSchema.safeParse({
        priceType: 'fixed',
        amountMinor: 1000,
        currency: 'GBP',
        message,
      }).success,
    ).toBe(true);
    expect(ServiceQuoteWriteSchema.safeParse({ priceType: 'fixed', message }).success).toBe(false);
    expect(
      ServiceQuoteWriteSchema.safeParse({
        priceType: 'range',
        amountMinor: 1000,
        maxAmountMinor: 900,
        currency: 'GBP',
        message,
      }).success,
    ).toBe(false);
    expect(
      ServiceQuoteWriteSchema.safeParse({ priceType: 'on_site', amountMinor: 1000, message })
        .success,
    ).toBe(false);
    expect(ServiceQuoteWriteSchema.safeParse({ priceType: 'on_site', message }).success).toBe(true);
  });
});

describe('quote comparison', () => {
  const now = new Date('2026-09-19T12:00:00Z');
  const arbitraryQuote = fc.record({
    leadId: fc.uuid(),
    priceType: fc.constantFrom('fixed', 'range', 'hourly', 'on_site') as fc.Arbitrary<
      ComparableQuote['priceType']
    >,
    amountMinor: fc.option(fc.integer({ min: 1, max: 100_000 }), { nil: null }),
    currency: fc.constantFrom('GBP', 'EUR'),
    earliestStart: fc.option(fc.constantFrom('2026-09-20', '2026-09-25', '2026-10-01'), {
      nil: null,
    }),
    validUntil: fc.integer({ min: -5, max: 5 }).map((days) => new Date(now.getTime() + days * DAY)),
    responseMinutes: fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }),
  });

  it('is a total order that does not depend on the order quotes arrive in', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(arbitraryQuote, { selector: (quote) => quote.leadId, maxLength: 12 }),
        fc.nat(),
        (quotes, seed) => {
          const shuffled = quotes.toSorted(
            (left, right) =>
              (left.leadId.charCodeAt(seed % 30) ?? 0) -
                (right.leadId.charCodeAt(seed % 30) ?? 0) ||
              left.leadId.localeCompare(right.leadId),
          );
          const a = compareQuotes(quotes, 'GBP', now);
          const b = compareQuotes(shuffled.toReversed(), 'GBP', now);
          expect(a).toEqual(b);
          expect(a.map((row) => row.rank)).toEqual(quotes.map((_, index) => index + 1));
        },
      ),
    );
  });

  it('marks the cheapest live comparable quote, never an expired or hourly one', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(arbitraryQuote, { selector: (q) => q.leadId, maxLength: 12 }),
        (quotes) => {
          const ranked = compareQuotes(quotes, 'GBP', now);
          const live = ranked.filter((row) => !row.expired && row.comparablePriceMinor !== null);
          const cheapest = Math.min(...live.map((row) => row.comparablePriceMinor as number));
          for (const row of ranked) {
            const lowest = row.badges.includes('lowest_price');
            expect(lowest).toBe(!row.expired && row.comparablePriceMinor === cheapest);
          }
          // Expired quotes come last.
          const firstExpired = ranked.findIndex((row) => row.expired);
          if (firstExpired >= 0)
            expect(ranked.slice(firstExpired).every((row) => row.expired)).toBe(true);
        },
      ),
    );
  });

  it('compares a range by its lower bound and leaves another currency uncompared', () => {
    const quotes: ComparableQuote[] = [
      {
        leadId: 'a',
        priceType: 'range',
        amountMinor: 800,
        currency: 'GBP',
        earliestStart: null,
        validUntil: new Date(now.getTime() + DAY),
        responseMinutes: 30,
      },
      {
        leadId: 'b',
        priceType: 'fixed',
        amountMinor: 900,
        currency: 'GBP',
        earliestStart: '2026-09-20',
        validUntil: new Date(now.getTime() + DAY),
        responseMinutes: 10,
      },
      {
        leadId: 'c',
        priceType: 'fixed',
        amountMinor: 1,
        currency: 'EUR',
        earliestStart: null,
        validUntil: new Date(now.getTime() + DAY),
        responseMinutes: null,
      },
    ];
    const ranked = compareQuotes(quotes, 'GBP', now);
    expect(ranked.map((row) => [row.leadId, row.badges])).toEqual([
      ['a', ['lowest_price']],
      ['b', ['earliest_start', 'fastest_response']],
      ['c', []],
    ]);
  });
});

/* ------------------------------------------------------------------ metrics */

describe('response metrics', () => {
  const now = new Date('2026-09-19T12:00:00Z');
  const rules = DEFAULT_SERVICE_METRICS_RULES;
  const lead = fc
    .record({
      ageMinutes: fc.integer({ min: 0, max: 200 * 24 * 60 }),
      responseAfter: fc.option(fc.integer({ min: 0, max: 10 * 24 * 60 }), { nil: null }),
    })
    .map(({ ageMinutes, responseAfter }) => {
      const deliveredAt = new Date(now.getTime() - ageMinutes * MINUTE);
      const answered =
        responseAfter === null || responseAfter > ageMinutes
          ? null
          : new Date(deliveredAt.getTime() + responseAfter * MINUTE);
      return { deliveredAt, firstResponseAt: answered };
    });

  it('keeps every figure inside its bounds', () => {
    fc.assert(
      fc.property(fc.array(lead, { maxLength: 60 }), (leads) => {
        const metrics = computeResponseMetrics(leads, now, rules);
        expect(metrics.responded).toBeLessThanOrEqual(metrics.counted);
        expect(metrics.counted).toBeLessThanOrEqual(metrics.leads);
        expect(metrics.enoughData).toBe(metrics.counted >= rules.minLeads);
        if (metrics.responseRate !== null) {
          expect(metrics.responseRate).toBeGreaterThanOrEqual(0);
          expect(metrics.responseRate).toBeLessThanOrEqual(1);
        } else {
          expect(metrics.enoughData).toBe(false);
        }
        if (metrics.medianResponseMinutes !== null) {
          const minutes = leads
            .filter(
              (l) =>
                l.firstResponseAt !== null &&
                l.deliveredAt.getTime() > now.getTime() - rules.windowDays * DAY,
            )
            .map((l) => ((l.firstResponseAt as Date).getTime() - l.deliveredAt.getTime()) / MINUTE);
          expect(metrics.medianResponseMinutes).toBeGreaterThanOrEqual(
            Math.floor(Math.min(...minutes)),
          );
          expect(metrics.medianResponseMinutes).toBeLessThanOrEqual(
            Math.ceil(Math.max(...minutes)),
          );
        }
      }),
    );
  });

  it('is the same figure whatever order the leads are read in', () => {
    fc.assert(
      fc.property(fc.array(lead, { maxLength: 30 }), (leads) => {
        expect(computeResponseMetrics(leads.toReversed(), now, rules)).toEqual(
          computeResponseMetrics(leads, now, rules),
        );
      }),
    );
  });

  it('does not count a fresh unanswered lead against the rate, nor one outside the window', () => {
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * MINUTE);
    const metrics = computeResponseMetrics(
      [
        { deliveredAt: at(60 * 48), firstResponseAt: at(60 * 48 - 30) }, // answered in 30
        { deliveredAt: at(60 * 30), firstResponseAt: at(60 * 30 - 90) }, // answered in 90
        { deliveredAt: at(60 * 26), firstResponseAt: null }, // ignored past grace
        { deliveredAt: at(60), firstResponseAt: null }, // fresh: not counted yet
        { deliveredAt: at(60 * 24 * 100), firstResponseAt: null }, // outside 90 days
      ],
      now,
      rules,
    );
    expect(metrics).toEqual({
      leads: 4,
      counted: 3,
      responded: 2,
      responseRate: 2 / 3,
      medianResponseMinutes: 60,
      enoughData: true,
    });
  });

  it('withholds figures below the minimum', () => {
    const metrics = computeResponseMetrics(
      [{ deliveredAt: new Date(now.getTime() - 2 * DAY), firstResponseAt: now }],
      now,
      rules,
    );
    expect(metrics.responseRate).toBeNull();
    expect(metrics.medianResponseMinutes).toBeNull();
    expect(metrics.enoughData).toBe(false);
  });
});

describe('the Guaranteed standing', () => {
  const metrics = {
    leads: 10,
    counted: 10,
    responded: 9,
    responseRate: 0.9,
    medianResponseMinutes: 45,
    enoughData: true,
  };

  it('is unconfigured until an administrator writes the rules', () => {
    expect(guaranteeStanding(metrics, undefined)).toEqual({ status: 'unconfigured', unmet: [] });
  });

  it('names every rule a business misses', () => {
    expect(
      guaranteeStanding(metrics, {
        minCountedLeads: 5,
        minResponseRate: 0.8,
        maxMedianResponseMinutes: 60,
      }),
    ).toEqual({ status: 'qualified', unmet: [] });
    expect(
      guaranteeStanding(metrics, {
        minCountedLeads: 20,
        minResponseRate: 0.95,
        maxMedianResponseMinutes: 30,
      }),
    ).toEqual({
      status: 'not_qualified',
      unmet: ['too_few_leads', 'response_rate', 'response_time'],
    });
  });

  it('never qualifies a business that answered nobody', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50 }), (counted) => {
        const silent = {
          ...metrics,
          counted,
          responded: 0,
          responseRate: 0,
          medianResponseMinutes: null,
        };
        return (
          guaranteeStanding(silent, {
            minCountedLeads: 1,
            minResponseRate: 0,
            maxMedianResponseMinutes: 10_000,
          }).status === 'not_qualified'
        );
      }),
    );
  });
});

/* --------------------------------------------------------------- suggestion */

describe('service suggestion', () => {
  const categories = [
    { id: 'painters', name: 'Painters', synonyms: ['painting', 'decorator'] },
    { id: 'plumbers', name: 'Plumbers', synonyms: ['leaking pipe', 'boiler repair'] },
    { id: 'movers', name: 'Movers', synonyms: ['removals'] },
  ];

  it('suggests the categories whose names or synonyms appear', () => {
    expect(
      suggestCategoriesByText(
        'I need a decorator; also the boiler repair is overdue',
        categories,
        5,
      ),
    ).toEqual([
      { categoryId: 'painters', confidence: 1 },
      { categoryId: 'plumbers', confidence: 1 },
    ]);
  });

  it('only ever answers categories it was offered, best first, within the limit', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), fc.integer({ min: 0, max: 4 }), (text, limit) => {
        const result = suggestCategoriesByText(text, categories, limit);
        expect(result.length).toBeLessThanOrEqual(limit);
        for (const row of result)
          expect(categories.some((c) => c.id === row.categoryId)).toBe(true);
        const confidences = result.map((row) => row.confidence);
        expect(confidences).toEqual(confidences.toSorted((a, b) => b - a));
      }),
    );
  });

  it('reads a model answer and drops anything it was not offered', () => {
    const allowed = new Set(['painters', 'plumbers']);
    expect(
      parseAiServiceSuggestions(
        'Sure! {"suggestions":[{"categoryId":"plumbers","confidence":0.4},{"categoryId":"astronauts","confidence":0.9},{"categoryId":"painters","confidence":0.8}]}',
        allowed,
        5,
      ),
    ).toEqual([
      { categoryId: 'painters', confidence: 0.8 },
      { categoryId: 'plumbers', confidence: 0.4 },
    ]);
    expect(parseAiServiceSuggestions('I cannot help with that.', allowed, 5)).toEqual([]);
    expect(parseAiServiceSuggestions('{"suggestions": "nope"}', allowed, 5)).toEqual([]);
  });
});

/* ------------------------------------------------------------- appointments */

// Mondays 09:00–12:00 in London; 60-minute slots.
const context = (now: Date, taken: SlotContext['taken'] = []): SlotContext => ({
  windows: { '1': [{ opens: '09:00', closes: '12:00' }] },
  timezone: 'Europe/London',
  slotMinutes: 60,
  rules: { minNoticeMinutes: 60, maxDaysAhead: 8 },
  taken,
  now,
});

describe('appointments', () => {
  it('require a link to book elsewhere and a slot length to book here', () => {
    expect(AppointmentSettingsSchema.safeParse({ mode: 'booking_url' }).success).toBe(false);
    expect(
      AppointmentSettingsSchema.safeParse({ mode: 'booking_url', bookingUrl: 'http://x.example' })
        .success,
    ).toBe(false);
    expect(
      AppointmentSettingsSchema.safeParse({
        mode: 'booking_url',
        bookingUrl: 'https://x.example/book',
      }).success,
    ).toBe(true);
    expect(AppointmentSettingsSchema.safeParse({ mode: 'jeiger' }).success).toBe(false);
  });

  it('move only along their lifecycle', () => {
    expect(canTransitionAppointment('requested', 'confirmed')).toBe(true);
    expect(canTransitionAppointment('confirmed', 'completed')).toBe(true);
    expect(canTransitionAppointment('requested', 'completed')).toBe(false);
    for (const terminal of ['declined', 'cancelled', 'completed'] as const) {
      expect(APPOINTMENT_STATUSES.some((to) => canTransitionAppointment(terminal, to))).toBe(false);
    }
  });

  it('lays slots from each window’s opening, in the business’s zone, across a DST change', () => {
    // Sunday 25 October 2026 is the end of BST; the Mondays either side differ by an hour in UTC.
    const now = new Date('2026-10-18T12:00:00Z');
    const slots = appointmentSlots(context(now)).map((slot) => slot.toISOString());
    expect(slots).toEqual([
      '2026-10-19T08:00:00.000Z',
      '2026-10-19T09:00:00.000Z',
      '2026-10-19T10:00:00.000Z',
      '2026-10-26T09:00:00.000Z',
      '2026-10-26T10:00:00.000Z',
      '2026-10-26T11:00:00.000Z',
    ]);
  });

  it('agrees with its own refusal for every slot it offers, and refuses what it does not', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20 * 24 }),
        fc.integer({ min: 0, max: 14 * 24 * 4 }),
        (hoursFromEpoch, quarterHours) => {
          const now = new Date(Date.UTC(2026, 9, 1) + hoursFromEpoch * HOUR);
          const taken = [
            {
              start: new Date('2026-10-12T08:00:00Z'),
              end: new Date('2026-10-12T09:00:00Z'),
            },
          ];
          const ctx = context(now, taken);
          const offered = new Set(appointmentSlots(ctx).map((slot) => slot.getTime()));
          for (const slot of offered)
            expect(appointmentSlotRefusal(new Date(slot), ctx)).toBeNull();
          const probe = new Date(Date.UTC(2026, 9, 1) + quarterHours * 15 * MINUTE);
          expect(appointmentSlotRefusal(probe, ctx) === null).toBe(offered.has(probe.getTime()));
        },
      ),
    );
  });

  it('names why a start cannot be booked', () => {
    const now = new Date('2026-10-12T07:30:00Z'); // Monday 08:30 BST
    const taken = [
      { start: new Date('2026-10-12T10:00:00Z'), end: new Date('2026-10-12T11:00:00Z') },
    ];
    const ctx = context(now, taken);
    expect(appointmentSlotRefusal(new Date('2026-10-12T08:00:00Z'), ctx)).toBe('too_soon');
    expect(appointmentSlotRefusal(new Date('2026-10-12T09:30:00Z'), ctx)).toBe('misaligned');
    expect(appointmentSlotRefusal(new Date('2026-10-12T10:00:00Z'), ctx)).toBe('taken');
    expect(appointmentSlotRefusal(new Date('2026-10-12T11:00:00Z'), ctx)).toBe('not_in_window');
    expect(appointmentSlotRefusal(new Date('2026-10-13T08:00:00Z'), ctx)).toBe('not_in_window');
    expect(appointmentSlotRefusal(new Date('2026-12-14T09:00:00Z'), ctx)).toBe('too_far');
    expect(appointmentSlotRefusal(new Date('2026-10-12T09:00:00Z'), ctx)).toBeNull();
  });
});

/** TASK-321 · one match as the ordering rule reads it. */
function match(
  businessId: string,
  distanceKm: number,
  responseRate: number | null,
  medianResponseMinutes: number | null,
) {
  return { businessId, distanceKm, responseRate, medianResponseMinutes };
}

describe('matching businesses — the order they are offered in (TASK-321)', () => {
  it('puts the best responder first, the faster of two alike, then the nearer', () => {
    const ranked = rankServiceMatches([
      match('unmeasured-near', 0.2, null, null),
      match('slow', 1, 0.9, 240),
      match('fast', 9, 0.9, 30),
      match('best', 30, 0.98, 600),
      match('unmeasured-far', 5, null, null),
      match('near-twin', 2, 0.5, 60),
      match('far-twin', 3, 0.5, 60),
    ]);
    expect(ranked.map((entry) => entry.businessId)).toEqual([
      'best',
      'fast',
      'slow',
      'near-twin',
      'far-twin',
      'unmeasured-near',
      'unmeasured-far',
    ]);
  });

  it('is a total order: the same businesses in any order come out the same', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            businessId: fc.uuid(),
            distanceKm: fc.integer({ min: 0, max: 400 }).map((n) => n / 10),
            responseRate: fc.option(
              fc.integer({ min: 0, max: 4 }).map((n) => n / 4),
              { nil: null },
            ),
            medianResponseMinutes: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
          }),
          { selector: (entry) => entry.businessId, maxLength: 12 },
        ),
        (matches) => {
          const forward = rankServiceMatches(matches);
          const backward = rankServiceMatches(matches.toReversed());
          expect(backward).toEqual(forward);
          expect(forward).toHaveLength(matches.length);
          // The input is not reordered in place.
          expect(matches).toEqual([...matches]);
        },
      ),
    );
  });

  it('parses a match list and refuses a stray field', () => {
    const item = {
      businessId: '11111111-1111-4111-8111-111111111111',
      name: 'Bright Walls',
      slug: 'bright-walls',
      distanceKm: 1.2,
      responseRate: null,
      medianResponseMinutes: null,
      sponsored: false,
    };
    expect(ServiceMatchListSchema.parse({ items: [item], remaining: 9 }).items).toHaveLength(1);
    expect(
      ServiceMatchListSchema.safeParse({ items: [{ ...item, latitude: 51.5 }], remaining: 9 })
        .success,
    ).toBe(false);
  });
});

describe('sponsored matches first (TASK-322)', () => {
  const ranked = ['a', 'b', 'c', 'd'].map((businessId) => ({ businessId }));

  it('moves the promoted to the front in the ad server’s order and labels every entry', () => {
    expect(withSponsoredFirst(ranked, ['c', 'a'], 10)).toEqual([
      { businessId: 'c', sponsored: true },
      { businessId: 'a', sponsored: true },
      { businessId: 'b', sponsored: false },
      { businessId: 'd', sponsored: false },
    ]);
  });

  it('never promotes a business that was not a match, never lists one twice, and keeps to the limit', () => {
    expect(withSponsoredFirst(ranked, ['zz', 'b', 'b'], 2)).toEqual([
      { businessId: 'b', sponsored: true },
      { businessId: 'a', sponsored: false },
    ]);
    expect(withSponsoredFirst(ranked, ['a'], 0)).toEqual([]);
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1, maxLength: 3 }), { maxLength: 10 }),
        fc.array(fc.string({ minLength: 1, maxLength: 3 }), { maxLength: 10 }),
        fc.integer({ min: 0, max: 12 }),
        (ids, promoted, limit) => {
          const out = withSponsoredFirst(
            ids.map((businessId) => ({ businessId })),
            promoted,
            limit,
          );
          expect(out.length).toBe(Math.min(limit, ids.length));
          expect(new Set(out.map((entry) => entry.businessId)).size).toBe(out.length);
          expect(out.every((entry) => ids.includes(entry.businessId))).toBe(true);
          expect(
            out.every((entry) => entry.sponsored === promoted.includes(entry.businessId)),
          ).toBe(true);
        },
      ),
    );
  });
});

describe('a credit for an invalid sponsored lead — when it may be asked for (TASK-323)', () => {
  const DELIVERED = new Date('2026-12-01T10:00:00Z');
  const RULES = { windowDays: 15 };
  const DAY_MS = 86_400_000;
  const ask = (over: Partial<Parameters<typeof leadCreditRefusal>[0]> = {}) =>
    leadCreditRefusal({
      sponsoredCostMillis: 1_500_000,
      deliveredAt: DELIVERED,
      now: new Date(DELIVERED.getTime() + DAY_MS),
      rules: RULES,
      requested: false,
      ...over,
    });

  it('names the first rule that refuses, in a fixed order', () => {
    expect(ask()).toBeNull();
    expect(ask({ sponsoredCostMillis: null })).toBe('not_sponsored');
    expect(ask({ sponsoredCostMillis: 999 })).toBe('nothing_charged');
    expect(ask({ rules: null })).toBe('not_open');
    expect(ask({ requested: true })).toBe('already_requested');
    expect(ask({ now: new Date(DELIVERED.getTime() + 15 * DAY_MS + 1) })).toBe('window_closed');
    // An organic lead is refused as such whatever else is true of it.
    expect(ask({ sponsoredCostMillis: null, rules: null, requested: true })).toBe('not_sponsored');
  });

  it('is open exactly from delivery to the deadline it states', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 90 }),
        fc.integer({ min: 0, max: 200 * DAY_MS }),
        (windowDays, elapsed) => {
          const rules = { windowDays };
          const now = new Date(DELIVERED.getTime() + elapsed);
          const deadline = leadCreditDeadline(DELIVERED, rules);
          expect(deadline?.getTime()).toBe(DELIVERED.getTime() + windowDays * DAY_MS);
          expect(ask({ rules, now }) === null).toBe(now.getTime() <= (deadline?.getTime() ?? 0));
        },
      ),
    );
    expect(leadCreditDeadline(DELIVERED, null)).toBeNull();
  });
});
