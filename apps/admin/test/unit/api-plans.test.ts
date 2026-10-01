/**
 * Monetization ▸ API Plans & Metering and Integrations ▸ APIs/Keys/OAuth — the
 * decisions a test can hold still (P91d · TASK-091d; ADR-118).
 *
 * 1. **the node** is a built child of Monetization (built at P92e) and asks the read
 *    permission its routes ask;
 * 2. **the tier form is the API's body**, parsed by the API's schema — and a
 *    ticked scope with no field ticked still sells its resource, because
 *    `ApiPlanFieldsSchema` reads an absent resource as "not sold";
 * 3. **a status button exists exactly for a move the service allows**, swept
 *    over every status against the one transition table both now import;
 * 4. **a query value is checked**, never trusted.
 */

import { describe, expect, it } from 'vitest';
import {
  API_PLAN_STATUSES,
  API_PLAN_TRANSITIONS,
  PUBLIC_API_FIELDS,
  PUBLIC_API_RESOURCES,
} from '@jeiger/contracts';

import {
  API_CONSOLE_OUTCOMES,
  API_PLANS_PATH,
  apiConsoleOutcomeOf,
  applicationPath,
  monthParam,
  planStatusControls,
  planStatusOutcome,
  readApiPlanForm,
  apiOwnerFilter,
  apiOwnerOf,
} from '../../src/lib/api-plans';
import { navNodeAt, navSectionOf } from '../../src/lib/nav';

function tierForm(overrides: Record<string, string | readonly string[]> = {}): FormData {
  const values: Record<string, string | readonly string[]> = {
    slug: 'base',
    name: 'Base',
    description: '',
    includedCallsPerMonth: '10000',
    rateLimitPerMinute: '60',
    priceMinor: '2500',
    currency: 'gbp',
    scopes: ['places:read'],
    'fields.places': ['name', 'phone'],
    ...overrides,
  };
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) {
    for (const entry of typeof value === 'string' ? [value] : value) form.append(name, entry);
  }
  return form;
}

describe('the API Plans & Metering node', () => {
  it('is built by this task, inside Monetization (built around it at P92e)', () => {
    const node = navNodeAt(API_PLANS_PATH);
    expect(node?.label).toBe('API Plans & Metering');
    expect(node?.built).toBe(true);
    expect(node?.task).toBe('TASK-091d');
    expect(node?.permission).toBe('permission.api.read');
    const section = navSectionOf(API_PLANS_PATH);
    expect(section?.label).toBe('Monetization');
    expect(section?.built).toBe(true);
  });
});

describe('readApiPlanForm', () => {
  it('reads a whole tier and upper-cases the currency', () => {
    const read = readApiPlanForm(tierForm());
    expect(read).toEqual({
      ok: true,
      input: {
        slug: 'base',
        name: 'Base',
        description: null,
        includedCallsPerMonth: 10_000,
        rateLimitPerMinute: 60,
        scopes: ['places:read'],
        fields: { places: ['name', 'phone'] },
        priceMinor: 2500,
        currency: 'GBP',
      },
    });
  });

  it('keeps a ticked scope’s resource with no field ticked — its records answer their id', () => {
    const read = readApiPlanForm(
      tierForm({ scopes: ['places:read', 'events:read'], 'fields.places': [] }),
    );
    expect(read.ok && read.input.fields).toEqual({ places: [], events: [] });
  });

  it('keeps ticked fields whose scope is not sold, and leaves an untouched resource out', () => {
    const read = readApiPlanForm(tierForm({ scopes: [], 'fields.events': ['title'] }));
    expect(read.ok && read.input.fields).toEqual({ places: ['name', 'phone'], events: ['title'] });
  });

  it('refuses a field the catalogue cannot expose, at the path the API would name', () => {
    const read = readApiPlanForm(tierForm({ 'fields.places': ['name', 'owner_email'] }));
    expect(read.ok).toBe(false);
    expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual(['fields.places.1']);
  });

  it.each(['', '1e3', '12.5', '-3', 'ten'])(
    'refuses a price of %j rather than reading 0',
    (value) => {
      const read = readApiPlanForm(tierForm({ priceMinor: value }));
      expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toContain('priceMinor');
    },
  );

  it('drops a scope the catalogue does not have instead of sending it', () => {
    const read = readApiPlanForm(tierForm({ scopes: ['places:read', 'users:write'] }));
    expect(read.ok && read.input.scopes).toEqual(['places:read']);
  });

  it('offers every catalogued field, and only those, for each resource', () => {
    for (const resource of PUBLIC_API_RESOURCES) {
      const read = readApiPlanForm(
        tierForm({
          scopes: [],
          'fields.places': [],
          [`fields.${resource}`]: PUBLIC_API_FIELDS[resource],
        }),
      );
      expect(read.ok, resource).toBe(true);
    }
  });
});

describe('planStatusControls', () => {
  it.each(API_PLAN_STATUSES)('offers exactly the moves the service allows from %s', (status) => {
    const offered = planStatusControls(status).map((control) => control.to);
    expect(offered).toEqual([...API_PLAN_TRANSITIONS[status]]);
    // A draft never returns once it has been on sale.
    expect(offered).not.toContain('draft');
  });

  it('reports an outcome for every move it offers', () => {
    for (const status of API_PLAN_STATUSES) {
      for (const control of planStatusControls(status)) {
        const outcome = planStatusOutcome(control.to);
        expect(outcome, `${status} → ${control.to}`).toBeDefined();
        if (outcome !== undefined) expect(API_CONSOLE_OUTCOMES[outcome]).toBeTruthy();
      }
    }
  });
});

describe('query values', () => {
  it('reads a month only in the API’s shape', () => {
    expect(monthParam('2026-09')).toBe('2026-09');
    expect(monthParam('2026-13')).toBeUndefined();
    expect(monthParam('2026-9')).toBeUndefined();
    expect(monthParam(['2026-09'])).toBeUndefined();
  });

  it('reads an outcome only from the closed list', () => {
    for (const key of Object.keys(API_CONSOLE_OUTCOMES)) expect(apiConsoleOutcomeOf(key)).toBe(key);
    expect(apiConsoleOutcomeOf('constructor')).toBeUndefined();
  });

  it('escapes an application id into its path', () => {
    expect(applicationPath('a/b')).toBe('/integrations/apis-keys-oauth/a%2Fb');
  });
});

describe('an application’s owner (P100h)', () => {
  const ID = '00000000-0000-4000-8000-000000000001';

  it('names a business or a network, and filters its invoices by the same owner', () => {
    const business = { ownerType: 'business' as const, businessId: ID, networkId: null };
    const network = { ownerType: 'network' as const, businessId: null, networkId: ID };
    expect(apiOwnerOf(business)).toEqual({ label: 'Business', id: ID });
    expect(apiOwnerOf(network)).toEqual({ label: 'Network', id: ID });
    expect(apiOwnerFilter(business)).toEqual({ businessId: ID });
    expect(apiOwnerFilter(network)).toEqual({ networkId: ID });
  });
});
