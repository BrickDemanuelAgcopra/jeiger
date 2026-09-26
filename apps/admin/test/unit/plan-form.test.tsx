/**
 * The plan builder keeps every field a save replaces (TASK-092e; ADR-125).
 *
 * `PUT /admin/plans/:id` is a full replace, so the builder must send
 * TASK-092f's `quantityRule` and `firstTimeFree` or every save of a per-group,
 * first-time-free plan quietly resets it to flat and paid — both defaults are
 * valid, so nothing refuses. The round trip below renders the real form for
 * such a plan, reads the `FormData` a browser would submit, and holds the
 * input to the plan it started from.
 */

import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_INTERVALS, PlanInputSchema, PlanSchema, type Plan } from '@jeiger/contracts';

import { PlanForm } from '../../src/components/subscriptions/plan-form';
import {
  DEFAULT_PLAN_INTERVAL,
  PLAN_FORM_OUTCOMES,
  planFormOutcomeOf,
  planFormReturnHref,
  planInputFromForm,
} from '../../src/lib/plan-form';

// Radix's checkbox measures itself; jsdom has no ResizeObserver and nothing
// here depends on a size.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

// The form's actions are Server Actions; the round trip never submits.
vi.mock('../../src/actions/subscriptions.actions', () => ({
  createPlanAction: vi.fn(),
  updatePlanAction: vi.fn(),
}));

const PER_GROUP: Plan = PlanSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'organizer_pro',
  audience: 'organizer',
  name: 'Organizer Pro',
  description: 'Per group',
  price: { amount: 1500, currency: 'GBP' },
  interval: 'monthly',
  geoPricing: { FR: { amount: 1700, currency: 'EUR' } },
  trialDays: 0,
  introOffer: null,
  addons: [],
  upgradePath: null,
  graceDays: 3,
  tax: null,
  categoryEligibility: [],
  countryEligibility: ['GB', 'FR'],
  storeProducts: null,
  status: 'active',
  isDefault: false,
  quantityRule: { model: 'per_group', minimumQuantity: 2 },
  firstTimeFree: true,
  updatedBy: null,
  updatedAt: '2026-09-26T00:00:00.000Z',
});

function submitted(plan?: Plan): FormData {
  const { container } = render(<PlanForm plan={plan} csrfField={null} />);
  const element = container.querySelector('form');
  if (element === null) throw new Error('no form');
  return new FormData(element);
}

describe('the plan builder', () => {
  it('keeps a per-group, first-time-free plan per-group and first-time-free on save', () => {
    const input = PlanInputSchema.parse(planInputFromForm(submitted(PER_GROUP)));
    expect(input.quantityRule).toEqual({ model: 'per_group', minimumQuantity: 2 });
    expect(input.firstTimeFree).toBe(true);
    // And everything else it carried.
    expect(input.interval).toBe('monthly');
    expect(input.price).toEqual({ amount: 1500, currency: 'GBP' });
    expect(input.geoPricing).toEqual({ FR: { amount: 1700, currency: 'EUR' } });
    expect(input.countryEligibility).toEqual(['GB', 'FR']);
    expect(input.graceDays).toBe(3);
  });

  it('sends a flat, paid plan as flat and paid', () => {
    const flat = PlanSchema.parse({ ...PER_GROUP, quantityRule: null, firstTimeFree: false });
    const input = PlanInputSchema.parse(planInputFromForm(submitted(flat)));
    expect(input.quantityRule).toBeNull();
    expect(input.firstTimeFree).toBe(false);
  });

  it('starts a new plan on a real interval', () => {
    // `'month'` until TASK-092e: not an interval, so the select fell back to
    // its first option and a new plan started weekly.
    expect(PLAN_INTERVALS).toContain(DEFAULT_PLAN_INTERVAL);
    expect(submitted().get('interval')).toBe('monthly');
  });

  it('passes an unknown price model through for the schema to refuse on its own path', () => {
    const data = submitted(PER_GROUP);
    data.set('quantityModel', 'per_seat');
    const result = PlanInputSchema.safeParse(planInputFromForm(data));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path.slice(0, 1)).toEqual(['quantityRule']);
  });
});

describe('where a create or a save lands', () => {
  it('goes back to the page it came from, with a closed-list outcome', () => {
    expect(
      planFormReturnHref({
        returnTo: 'lifetime',
        audience: 'consumer',
        planId: undefined,
        outcome: 'plan_created',
      }),
    ).toBe('/subscriptions/lifetime-plans?done=plan_created');
    expect(
      planFormReturnHref({
        returnTo: 'plans',
        audience: 'organizer',
        planId: PER_GROUP.id,
        outcome: 'plan_saved',
      }),
    ).toBe(`/subscriptions/plans?audience=organizer&edit=${PER_GROUP.id}&done=plan_saved`);
    // Anything but `lifetime` is the Plans page; a create reopens no editor.
    expect(
      planFormReturnHref({
        returnTo: 'https://evil.example',
        audience: undefined,
        planId: PER_GROUP.id,
        outcome: 'plan_created',
      }),
    ).toBe('/subscriptions/plans?done=plan_created');
  });

  it('reads only a key of the outcome list', () => {
    for (const key of Object.keys(PLAN_FORM_OUTCOMES)) expect(planFormOutcomeOf(key)).toBe(key);
    expect(planFormOutcomeOf('constructor')).toBeUndefined();
    expect(planFormOutcomeOf(undefined)).toBeUndefined();
  });

  it('tells the action which page drew it', () => {
    const { container } = render(
      <PlanForm plan={PER_GROUP} csrfField={null} returnTo="lifetime" />,
    );
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    const data = new FormData(element);
    expect(data.get('returnTo')).toBe('lifetime');
    expect(data.get('returnAudience')).toBe('organizer');
  });
});

describe('a new plan', () => {
  it('starts with empty JSON fields, so an untouched create parses', () => {
    // Until TASK-092e the three nullable JSON fields started as `""`, and
    // every create was refused with "expected object, received string".
    const data = submitted();
    expect(data.get('introOffer')).toBe('');
    expect(data.get('tax')).toBe('');
    expect(data.get('storeProducts')).toBe('');
    data.set('name', 'New');
    const input = PlanInputSchema.parse(planInputFromForm(data));
    expect(input.introOffer).toBeNull();
    expect(input.tax).toBeNull();
    expect(input.storeProducts).toBeNull();
  });
});
