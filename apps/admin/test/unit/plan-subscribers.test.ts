/**
 * Subscriptions ▸ Plans — add-ons by name, and a plan's subscribers (TASK-329 ·
 * `PLAN-4`). The pure half: what a plan may name, what the form sends, what a
 * grant is, and the routes the screens call.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SubscriptionGrantSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  SUBSCRIBER_OUTCOMES,
  addOnChoicesFor,
  grantFromForm,
  planInputFromForm,
  planSubscribersPath,
  subscriberOutcomeOf,
} from '@/lib/plan-form';

const USER = '11111111-1111-4111-8111-111111111111';
const PLAN = '22222222-2222-4222-8222-222222222222';
const SHOP = '55555555-5555-4555-8555-555555555555';

function plan(id: string, extra: object = {}) {
  return {
    id,
    name: id.toUpperCase(),
    status: 'active',
    audience: 'business',
    isDefault: false,
    ...extra,
  };
}

function formOf(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(name, entry);
  }
  return data;
}

describe('the plans a plan may name as add-ons', () => {
  const plans = [
    plan('free', { isDefault: true }),
    plan('pro'),
    plan('branded'),
    plan('draft', { status: 'draft' }),
    plan('premium', { audience: 'consumer' }),
  ];

  it('offers the same audience’s plans, never itself and never the default', () => {
    expect(
      addOnChoicesFor(plans, { id: 'pro', addons: [] }, 'business').map((choice) => choice.id),
    ).toEqual(['branded', 'draft']);
    // A plan not yet on sale is offered, and labelled by the form with its status.
    expect(addOnChoicesFor(plans, undefined, 'business').map((choice) => choice.id)).toEqual([
      'pro',
      'branded',
      'draft',
    ]);
    expect(addOnChoicesFor(plans, undefined, 'organizer')).toEqual([]);
  });

  it('keeps an add-on the list no longer offers, so a save does not drop it silently', () => {
    const choices = addOnChoicesFor(plans, { id: 'pro', addons: ['branded', 'gone'] }, 'business');
    expect(choices.at(-1)).toEqual({ id: 'gone', name: 'gone', status: 'unknown' });
    expect(choices.filter((choice) => choice.id === 'branded')).toHaveLength(1);
  });
});

describe('the add-ons a plan form sends', () => {
  const base = { name: 'Pro', interval: 'monthly', status: 'draft' };

  it('sends the ticked boxes where the picker was drawn, and none when none is ticked', () => {
    expect(
      (
        planInputFromForm(formOf({ ...base, addonsPicked: '1', addon: ['a', 'b', 'a'] })) as {
          addons: string[];
        }
      ).addons,
    ).toEqual(['a', 'b']);
    // The comma box is ignored once the picker is drawn: it is not on the screen.
    expect(
      (
        planInputFromForm(formOf({ ...base, addonsPicked: '1', addons: 'x, y' })) as {
          addons: string[];
        }
      ).addons,
    ).toEqual([]);
  });

  it('still reads the id box on a form without the picker', () => {
    expect(
      (planInputFromForm(formOf({ ...base, addons: 'x, y' })) as { addons: string[] }).addons,
    ).toEqual(['x', 'y']);
  });
});

describe('a grant from the console', () => {
  it('is the account’s own plan with no listing, and one listing’s with one', () => {
    const own = grantFromForm(formOf({ planId: PLAN, userId: USER }));
    expect(own).toEqual({ ok: true, userId: USER, body: { planId: PLAN, status: 'active' } });

    const listing = grantFromForm(
      formOf({ planId: PLAN, userId: ` ${USER} `, businessId: SHOP, endsOn: '2027-01-31' }),
    );
    expect(listing).toEqual({
      ok: true,
      userId: USER,
      body: {
        planId: PLAN,
        status: 'active',
        businessId: SHOP,
        // The whole of its last day.
        endsAt: '2027-01-31T23:59:59.000Z',
      },
    });
    // What it builds is what the API's body schema takes.
    expect(listing.ok && SubscriptionGrantSchema.safeParse(listing.body).success).toBe(true);
    expect(own.ok && SubscriptionGrantSchema.safeParse(own.body).success).toBe(true);
  });

  it('names each box it cannot read, and sends nothing', () => {
    const read = grantFromForm(
      formOf({
        planId: PLAN,
        userId: 'jane@example.com',
        businessId: 'harbor-cafe',
        endsOn: 'soon',
      }),
    );
    expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual([
      'userId',
      'businessId',
      'endsOn',
    ]);
  });
});

describe('the subscribers page', () => {
  it('lives under Plans and reads its outcome through a closed list', () => {
    expect(planSubscribersPath(PLAN)).toBe(`/subscriptions/plans/${PLAN}/subscribers`);
    for (const key of Object.keys(SUBSCRIBER_OUTCOMES)) {
      expect(subscriberOutcomeOf(key)).toBe(
        SUBSCRIBER_OUTCOMES[key as keyof typeof SUBSCRIBER_OUTCOMES],
      );
    }
    expect(subscriberOutcomeOf('toString')).toBeUndefined();
    expect(subscriberOutcomeOf(undefined)).toBeUndefined();
  });

  it('calls routes the API has, each under the permission its half needs', () => {
    const controller = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/entitlement/plans/admin-plans.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toMatch(
      /@Get\('plans\/:id\/subscribers'\)\s+@RequiresPermission\('permission\.plan\.read'\)/u,
    );
    expect(controller).toMatch(
      /@Post\('users\/:userId\/subscriptions'\)\s+@RequiresPermission\('permission\.plan\.edit'\)/u,
    );
    expect(controller).toMatch(
      /@Delete\('subscriptions\/:id'\)\s+@RequiresPermission\('permission\.plan\.edit'\)/u,
    );
  });
});
