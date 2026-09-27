/**
 * The Stripe payload accessors (P26 · PDD §13): permissive readers that turn a
 * missing or oddly-typed field into `null`, `0` or `[]` rather than a throw,
 * so a surprising payload ends as a `failed` row an operator reads instead of
 * a handler Stripe retries for ever. `objectOf` is the one that throws.
 */

import { describe, expect, it } from 'vitest';

import {
  bool,
  currencyOf,
  idOf,
  invoiceCredit,
  invoiceSubscriptionId,
  invoiceTax,
  metadata,
  nested,
  num,
  objectOf,
  seconds,
  str,
  strings,
  subscriptionPeriod,
} from '../../../src/modules/commerce/webhooks/stripe-events.js';

describe('objectOf', () => {
  it('answers data.object and throws for anything that is not a Stripe event', () => {
    expect(objectOf({ data: { object: { id: 'x' } } })).toEqual({ id: 'x' });
    expect(() => objectOf(null)).toThrow('Stripe event has no data.object');
    expect(() => objectOf({ data: { object: null } })).toThrow();
    expect(() => objectOf({ data: { object: 'text' } })).toThrow();
    expect(() => objectOf({})).toThrow();
  });
});

describe('scalar readers', () => {
  const source = {
    text: 'abc',
    empty: '',
    count: 3,
    nan: Number.NaN,
    yes: true,
    one: 1,
    at: 1_800_000_000,
  };

  it('reads a non-empty string, a finite number and a literal true', () => {
    expect(str(source, 'text')).toBe('abc');
    expect(str(source, 'empty')).toBeNull();
    expect(str(source, 'count')).toBeNull();
    expect(num(source, 'count')).toBe(3);
    expect(num(source, 'nan')).toBeNull();
    expect(num(source, 'text')).toBeNull();
    expect(bool(source, 'yes')).toBe(true);
    expect(bool(source, 'one')).toBe(false);
  });

  it('reads Unix seconds as a Date, and nothing as null', () => {
    expect(seconds(source, 'at')).toEqual(new Date(1_800_000_000_000));
    expect(seconds(source, 'missing')).toBeNull();
  });
});

describe('idOf, nested, metadata and strings', () => {
  it('reads an id whether the field is a string or an expanded object', () => {
    expect(idOf({ customer: 'cus_1' }, 'customer')).toBe('cus_1');
    expect(idOf({ customer: { id: 'cus_2' } }, 'customer')).toBe('cus_2');
    expect(idOf({ customer: { object: 'customer' } }, 'customer')).toBeNull();
    expect(idOf({ customer: '' }, 'customer')).toBeNull();
    expect(idOf({ customer: null }, 'customer')).toBeNull();
    expect(idOf({ customer: 7 }, 'customer')).toBeNull();
  });

  it('answers an empty object for a nested field that is not one', () => {
    expect(nested({ a: { b: 1 } }, 'a')).toEqual({ b: 1 });
    expect(nested({ a: null }, 'a')).toEqual({});
    expect(nested({ a: 'x' }, 'a')).toEqual({});
  });

  it('reads JEIGER’s own metadata', () => {
    expect(metadata({ metadata: { jeiger_user_id: 'u1' } }, 'jeiger_user_id')).toBe('u1');
    expect(metadata({}, 'jeiger_user_id')).toBeNull();
  });

  it('keeps the strings of an array and answers [] for anything else', () => {
    expect(strings({ list: ['a', 1, 'b', null] }, 'list')).toEqual(['a', 'b']);
    expect(strings({ list: 'a' }, 'list')).toEqual([]);
  });

  it('upper-cases a currency and falls back when there is none', () => {
    expect(currencyOf({ currency: 'gbp' })).toBe('GBP');
    expect(currencyOf({})).toBe('USD');
    expect(currencyOf({}, 'eur')).toBe('EUR');
  });
});

describe('invoice readers', () => {
  it('finds the subscription under parent.subscription_details first, then at the top level', () => {
    expect(
      invoiceSubscriptionId({
        parent: { subscription_details: { subscription: 'sub_new' } },
        subscription: 'sub_old',
      }),
    ).toBe('sub_new');
    expect(
      invoiceSubscriptionId({
        parent: { subscription_details: { subscription: { id: 'sub_obj' } } },
      }),
    ).toBe('sub_obj');
    expect(invoiceSubscriptionId({ subscription: 'sub_old' })).toBe('sub_old');
    expect(invoiceSubscriptionId({})).toBeNull();
  });

  it('sums the taxes, ignoring entries with no amount', () => {
    expect(invoiceTax({ total_taxes: [{ amount: 120 }, { amount: 30 }, {}] })).toBe(150);
    expect(invoiceTax({ total_taxes: null })).toBe(0);
    expect(invoiceTax({})).toBe(0);
  });

  it('counts the balance an invoice drew on, never a negative one', () => {
    expect(invoiceCredit({ starting_balance: -500, ending_balance: -800 })).toBe(300);
    expect(invoiceCredit({ starting_balance: -500, ending_balance: 0 })).toBe(0);
    expect(invoiceCredit({})).toBe(0);
  });
});

describe('subscriptionPeriod', () => {
  it('reads the period off the first item, and falls back to the subscription', () => {
    expect(
      subscriptionPeriod({
        items: { data: [{ current_period_start: 100, current_period_end: 200 }] },
        current_period_start: 1,
        current_period_end: 2,
      }),
    ).toEqual({ start: new Date(100_000), end: new Date(200_000) });
    expect(
      subscriptionPeriod({
        items: { data: [{}] },
        current_period_start: 1,
        current_period_end: 2,
      }),
    ).toEqual({ start: new Date(1_000), end: new Date(2_000) });
    expect(
      subscriptionPeriod({ items: { data: [] }, current_period_start: 5, current_period_end: 6 }),
    ).toEqual({ start: new Date(5_000), end: new Date(6_000) });
    expect(subscriptionPeriod({})).toEqual({ start: null, end: null });
  });
});
