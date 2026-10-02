/**
 * The organization console's routing, feeds, analytics and surveys at their
 * seams (P101h · TASK-101h, `ADS-3`, `ANA-1`, `INT-1`).
 *
 * - Each new node names the key its API routes ask at the organization, read
 *   from the controllers' own decorators.
 * - A gated form is drawn by the `can()` step, every deny reason landing on a
 *   sentence somebody can act on or on "not here".
 * - Webhooks have two owners: a form naming both or neither reaches nobody,
 *   and an organization's feed is authorised at the organization and sent to
 *   its own route, its `@Requires` refusal worded by step.
 * - The routing builder round-trips a saved set (a carried second condition
 *   included), maps a positional refusal back to its box, names only people
 *   the catalogue says handle leads, and its action sends exactly the body the
 *   API takes — or nothing.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  DENY_REASONS,
  LEAD_ROUTING_ACTION_KINDS,
  LEAD_ROUTING_CONDITION_KINDS,
  LEAD_ROUTING_SOURCES,
  permissionsForGrants,
  type LeadRoutingInput,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const rawApiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const requireOrganizationPermission = vi.fn();
const requireMembership = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
  unguarded: async (handler: () => Promise<unknown>) => handler(),
}));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({
  requireMembership: (...args: unknown[]) => requireMembership(...args),
  membership: async () => undefined,
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({ requireGroupPermission: vi.fn() }));
vi.mock('@/lib/server/networks', () => ({ requireNetworkPermission: vi.fn() }));
vi.mock('@/lib/server/organizations', () => ({
  requireOrganizationPermission: (...args: unknown[]) => requireOrganizationPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ApiError: actual.ApiError,
    apiFetch: (...args: unknown[]) => apiFetch(...args),
    rawApiFetch: (...args: unknown[]) => rawApiFetch(...args),
  };
});

const { ApiError } = await import('@/lib/server/api-client');
const developer = await import('@/actions/developer.actions');
const organizations = await import('@/actions/organization.actions');
const nav = await import('@/lib/organization-nav');
const owners = await import('@/lib/webhook-owner');
const routing = await import('@/lib/organization-routing');
const { capabilityStepOf, CAPABILITY_STEPS } = await import('@/lib/organization-capability');
const { GET: exportAnalytics } = await import('@/app/api/analytics/export/route');
const { analyticsExportHref, CONSOLE_DASHBOARDS } = await import('@/lib/analytics-view');

const ORG = '11111111-2222-4333-8444-555555555555';
const BUSINESS = '22222222-2222-4333-8444-777777777777';
const SHOP = '44444444-2222-4333-8444-666666666666';
const GROUP = '99999999-2222-4333-8444-aaaaaaaaaaaa';
const CATEGORY = 'cccccccc-2222-4333-8444-cccccccccccc';
const ENDPOINT = '88888888-8888-4888-8888-888888888888';
const DELIVERY = '99999999-9999-4999-8999-999999999999';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

function denial(reason: string): InstanceType<typeof ApiError> {
  return new ApiError(403, {
    code: 'forbidden',
    message: 'Denied.',
    fieldErrors: [],
    details: { reason },
  });
}

const at = (href: string): Request => new Request(new URL(href, 'https://business.jeiger.test'));
const api = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../api/src/modules', path), 'utf8');
const messages = (locale: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as Record<string, unknown>;

function dig(tree: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      tree,
    );
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  rawApiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
  requireOrganizationPermission.mockReset();
  requireOrganizationPermission.mockResolvedValue({ ok: true, token: 'token', organization: {} });
  requireMembership.mockReset();
  requireMembership.mockResolvedValue({ ok: true, token: 'token', membership: {} });
});

/* ---------------------------------------------------------- the four nodes */

describe('the four sections', () => {
  const node = (segment: string) => nav.ORGANIZATION_NAV.find((entry) => entry.segment === segment);

  it('name the key each one’s routes ask at the organization', () => {
    expect(node('routing')?.anyOf).toEqual([nav.ORGANIZATION_TEAM]);
    expect(node('feeds')?.anyOf).toEqual([nav.ORGANIZATION_FEEDS]);
    expect(node('analytics')?.anyOf).toEqual([nav.ORGANIZATION_ANALYTICS]);
    expect(node('surveys')?.anyOf).toEqual([nav.ORGANIZATION_SURVEYS]);

    const routes = api('business/organizations/routing/lead-routing.controller.ts');
    expect([...routes.matchAll(/@RequiresPermission\((\w+)/gu)].map((m) => m[1])).toEqual([
      'ORGANIZATION_TEAM',
      'ORGANIZATION_TEAM',
      'ORGANIZATION_TEAM',
    ]);
    expect(api('business/organizations/organization.constants.ts')).toContain(
      `ORGANIZATION_TEAM = '${nav.ORGANIZATION_TEAM}'`,
    );
    const feeds = api('notification/webhooks/organization-webhooks.controller.ts');
    expect(feeds).toContain(`const PERMISSION = '${nav.ORGANIZATION_FEEDS}'`);
    expect(feeds).toContain("@Requires('enterprise.feeds')");
    expect(api('analytics/analytics.controller.ts')).toContain(
      `@RequiresPermission('${nav.ORGANIZATION_ANALYTICS}', { scopeParam: 'organizationId' })`,
    );
    expect(api('restaurant/surveys/survey.controller.ts')).toContain(
      "@RequiresPermission(RESERVATION_PERMISSION, { scopeParam: 'organizationId' })",
    );
    expect(api('restaurant/restaurant-capabilities.service.ts')).toContain(
      `RESERVATION_PERMISSION = '${nav.ORGANIZATION_SURVEYS}'`,
    );
  });

  it('are drawn to an Owner and to an Analyst only where the catalogue says', () => {
    const sections = (role: string): string[] =>
      nav
        .visibleOrganizationNodes(permissionsForGrants([{ role, scopeId: ORG }]))
        .map((entry) => entry.segment);
    for (const segment of ['routing', 'feeds', 'analytics', 'surveys']) {
      expect(sections('business.owner')).toContain(segment);
    }
    const analyst = sections('business.analyst');
    expect(analyst).toContain('analytics');
    expect(analyst).not.toContain('routing');
    expect(analyst).not.toContain('feeds');
  });

  it('draw the organization dashboard and export it as its own subject', () => {
    expect(CONSOLE_DASHBOARDS).toContain('organization');
    const url = new URL(
      analyticsExportHref('organization', ORG, { from: '2026-09-02', to: '2026-10-01' }),
      'https://business.jeiger.test',
    );
    expect(url.searchParams.get('subject')).toBe('organization');
  });
});

/* ------------------------------------------------------------ can() steps */

describe('a gated form, by step', () => {
  it('lands every deny reason on a sentence somebody can act on, or on "not here"', () => {
    expect(capabilityStepOf({ allowed: true })).toBe('open');
    const steps = DENY_REASONS.map((reason) => [
      reason,
      capabilityStepOf({ allowed: false, reason }),
    ]);
    expect(Object.fromEntries(steps)).toEqual({
      flag: 'flag',
      plan: 'plan',
      quota: 'plan',
      geo: 'closed',
      mode: 'closed',
      role: 'closed',
    });
  });

  it('reads a second switch the service asks as the flag', () => {
    expect(capabilityStepOf({ allowed: true }, false)).toBe('flag');
  });

  it('words every step but open in both languages, for feeds and for routing', () => {
    for (const locale of ['en', 'es']) {
      for (const step of CAPABILITY_STEPS.filter((entry) => entry !== 'open')) {
        for (const section of ['feeds', 'routing']) {
          expect(
            dig(messages(locale), `organizations.${section}.steps.${step}`),
            `${locale} ${section} ${step}`,
          ).toBeTypeOf('string');
        }
      }
    }
  });
});

/* -------------------------------------------------------------- webhooks */

describe('webhooks, by owner', () => {
  it('reads exactly one owner from a form, never both or neither', () => {
    expect(owners.webhookOwnerOf(form({ organizationId: ORG }))).toEqual({
      type: 'organization',
      id: ORG,
    });
    expect(owners.webhookOwnerOf(form({ businessId: BUSINESS }))).toEqual({
      type: 'business',
      id: BUSINESS,
    });
    expect(owners.webhookOwnerOf(form({ organizationId: ORG, businessId: BUSINESS }))).toBe(
      undefined,
    );
    expect(owners.webhookOwnerOf(form({}))).toBe(undefined);
  });

  it('builds each owner’s pages and API base', () => {
    const feeds = owners.organizationFeeds(ORG);
    expect(owners.webhooksPath(feeds)).toBe(`/o/${ORG}/feeds`);
    expect(owners.webhookDeliveryPath(feeds, ENDPOINT, DELIVERY)).toBe(
      `/o/${ORG}/feeds/${ENDPOINT}/deliveries/${DELIVERY}`,
    );
    expect(owners.webhookApiBase(feeds)).toBe(`/organizations/${ORG}/developer`);
    expect(owners.webhookApiBase(owners.businessWebhooks(BUSINESS))).toBe(
      `/businesses/${BUSINESS}/developer`,
    );
    expect(owners.webhookOwnerHidden(feeds)).toEqual({ organizationId: ORG });
  });

  it('has a feeds page for each webhook page a listing has', () => {
    const app = resolve(import.meta.dirname, '../../src/app/(dashboard)');
    for (const page of [
      'page.tsx',
      '[endpointId]/page.tsx',
      '[endpointId]/deliveries/[deliveryId]/page.tsx',
    ]) {
      expect(() => readFileSync(resolve(app, 'o/[organizationId]/feeds', page))).not.toThrow();
      expect(() =>
        readFileSync(resolve(app, 'b/[businessId]/developer/webhooks', page)),
      ).not.toThrow();
    }
  });

  it('registers an organization’s feed at the organization, on its own route', async () => {
    apiFetch.mockResolvedValueOnce({
      endpoint: { url: 'https://crm.example.com/hook' },
      secret: 'whsec_shown_once',
    });
    await developer.registerWebhook(
      undefined,
      form({
        organizationId: ORG,
        url: 'https://crm.example.com/hook',
        topics: ['business.updated'],
      }),
    );
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.developer.manage');
    expect(requireMembership).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'POST', path: `/organizations/${ORG}/developer/webhooks` }),
    );
  });

  it('words a feed’s flag and plan refusals by step, naming no plan', async () => {
    const fields = {
      organizationId: ORG,
      url: 'https://crm.example.com/hook',
      topics: ['business.updated'],
    };
    apiFetch.mockRejectedValueOnce(denial('flag'));
    expect(await developer.registerWebhook(undefined, form(fields))).toMatchObject({
      ok: false,
      code: 'flag',
      message: 'Data feeds are not available yet.',
    });
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const plan = await developer.registerWebhook(undefined, form(fields));
    expect(plan).toMatchObject({ ok: false, code: 'plan' });
    expect(plan.ok === false && plan.message).toMatch(/plan that grants them/u);
  });

  it('keeps a listing’s refusal the module’s own, and its guard the membership', async () => {
    apiFetch.mockRejectedValueOnce(denial('flag'));
    const result = await developer.registerWebhook(
      undefined,
      form({
        businessId: BUSINESS,
        url: 'https://crm.example.com/hook',
        topics: ['business.updated'],
      }),
    );
    expect(requireMembership).toHaveBeenCalledWith(BUSINESS, 'permission.developer.manage');
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, code: 'flag', message: 'Denied.' });
  });

  it('edits, rotates, deletes and redelivers an organization’s feed on its routes', async () => {
    const base = `/organizations/${ORG}/developer/webhooks/${ENDPOINT}`;
    await expect(
      developer.updateWebhook(
        undefined,
        form({ organizationId: ORG, endpointId: ENDPOINT, intent: 'status', status: 'disabled' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/feeds/${ENDPOINT}?done=webhook_saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'PATCH', path: base, body: { status: 'disabled' } }),
    );

    await developer.rotateWebhookSecret(
      undefined,
      form({ organizationId: ORG, endpointId: ENDPOINT }),
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'POST', path: `${base}/rotate-secret` }),
    );

    await expect(
      developer.deleteWebhook(undefined, form({ organizationId: ORG, endpointId: ENDPOINT })),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/feeds?done=webhook_deleted`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'DELETE', path: base }),
    );

    await expect(
      developer.redeliverWebhook(
        undefined,
        form({ organizationId: ORG, endpointId: ENDPOINT, deliveryId: DELIVERY }),
      ),
    ).rejects.toThrow(
      `NEXT_REDIRECT /o/${ORG}/feeds/${ENDPOINT}/deliveries/${DELIVERY}?done=redelivered`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${base}/deliveries/${DELIVERY}/redeliver` }),
    );
    expect(requireOrganizationPermission).toHaveBeenCalledTimes(4);
    expect(requireMembership).not.toHaveBeenCalled();
    for (const call of requireOrganizationPermission.mock.calls) {
      expect(call).toEqual([ORG, 'permission.developer.manage']);
    }
  });

  it('reaches nobody from a form naming both owners or neither', async () => {
    const both: Record<string, string>[] = [{ organizationId: ORG, businessId: BUSINESS }, {}];
    for (const owner of both) {
      const result = await developer.deleteWebhook(
        undefined,
        form({ ...owner, endpointId: ENDPOINT }),
      );
      expect(result).toMatchObject({ ok: false, code: 'not_found' });
    }
    expect(requireMembership).not.toHaveBeenCalled();
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------ the builder */

const SAVED: LeadRoutingInput = {
  rules: [
    {
      name: 'Soho quotes',
      when: [
        { kind: 'location', businessIds: [SHOP] },
        { kind: 'category', categoryIds: [CATEGORY] },
        { kind: 'distance', maxKm: 12.5 },
      ],
      action: { kind: 'member', userId: ANA },
    },
    {
      name: 'Groups take turns',
      when: [
        { kind: 'location_group', groupIds: [GROUP] },
        // A second condition of one kind — only the API could have written it; it is carried.
        { kind: 'location', businessIds: [SHOP] },
        { kind: 'location', businessIds: [BUSINESS] },
      ],
      action: { kind: 'round_robin', userIds: [ANA, BEA] },
    },
  ],
  fallback: { kind: 'location_team' },
};

describe('the routing builder', () => {
  it('round-trips a saved set, in the kinds’ order, a carried condition included', () => {
    const draft = routing.draftOf(SAVED);
    expect(draft.rules[1]?.extra).toEqual([{ kind: 'location', businessIds: [BUSINESS] }]);
    const sent = routing.routingInputOf(draft);
    expect(routing.routingShapeProblems(sent)).toEqual([]);
    expect(sent.rules[0]).toEqual(SAVED.rules[0]);
    // Rule 2 is re-ordered by kind: location before location_group, the carried one last.
    expect(sent.rules[1]?.when).toEqual([
      { kind: 'location', businessIds: [SHOP] },
      { kind: 'location_group', groupIds: [GROUP] },
      { kind: 'location', businessIds: [BUSINESS] },
    ]);
    expect(sent.fallback).toEqual({ kind: 'location_team' });
    expect(routing.routingInputOf(routing.draftOf(sent))).toEqual(sent);
  });

  it('asks the wire’s kinds in the contracts’ order', () => {
    expect(LEAD_ROUTING_CONDITION_KINDS).toEqual([
      'location',
      'location_group',
      'category',
      'distance',
    ]);
  });

  it('refuses an unfinished rule before anything is sent, at its box', () => {
    const draft = routing.draftOf(SAVED);
    const broken = {
      ...draft,
      rules: [
        {
          ...draft.rules[0]!,
          name: ' ',
          conditions: { ...draft.rules[0]!.conditions, location: [], distance: '' },
        },
      ],
    };
    const sent = routing.routingInputOf(broken);
    const errors = routing.routingErrorsByKey(routing.routingShapeProblems(sent), sent);
    expect(Object.keys(errors).toSorted()).toEqual(
      ['rules.0.distance', 'rules.0.location', 'rules.0.name'].toSorted(),
    );
  });

  it('maps a positional refusal back to the box that holds it', () => {
    const sent = routing.routingInputOf(routing.draftOf(SAVED));
    expect(routing.routingErrorKeyOf('rules.1.when.1.groupIds.0', sent)).toBe(
      'rules.1.location_group',
    );
    expect(routing.routingErrorKeyOf('rules.1.when.0.businessIds.0', sent)).toBe(
      'rules.1.location',
    );
    // The carried second `location` is not a box: it lands on the rule.
    expect(routing.routingErrorKeyOf('rules.1.when.2.businessIds.0', sent)).toBe('rules.1');
    expect(routing.routingErrorKeyOf('rules.0.action.userId', sent)).toBe('rules.0.action');
    expect(routing.routingErrorKeyOf('fallback.userIds.1', sent)).toBe('fallback');
    expect(routing.routingErrorKeyOf('rules', sent)).toBe('rules');
  });

  it('reads the service’s problems by path, the shape other modules answer by field', () => {
    expect(
      routing.routingRefusalProblems({
        fieldErrors: [
          { path: 'fallback.userId', code: 'not_a_team_member', message: 'Not somebody.' },
          { field: 'rules', message: 'At most 50 rules.' },
          { nothing: true },
        ],
      }),
    ).toEqual([
      { path: 'fallback.userId', message: 'Not somebody.' },
      { path: 'rules', message: 'At most 50 rules.' },
    ]);
  });

  it('names only people whose grant confers the inbox, once each', () => {
    const grant = (userId: string, role: string, modules: string[] = []) => ({
      id: userId,
      userId,
      role,
      locationGroupId: null,
      modules: modules as never[],
      grantedAt: '2026-10-01T00:00:00.000Z',
    });
    const handlers = routing.leadHandlersOf([
      grant(ANA, 'business.owner'),
      grant(ANA, 'business.manager'),
      grant(BEA, 'business.analyst'),
    ]);
    expect(handlers).toEqual([ANA]);
    for (const userId of handlers) {
      expect(
        permissionsForGrants([{ role: 'business.owner', scopeId: null }]).includes(
          routing.LEAD_HANDLER_PERMISSION,
        ),
        userId,
      ).toBe(true);
    }
    expect(api('business/organizations/routing/lead-routing.service.ts')).toContain(
      `LEAD_HANDLER_PERMISSION = '${routing.LEAD_HANDLER_PERMISSION}'`,
    );
  });

  it('reads the log’s cursor against the API’s keyset shape', () => {
    expect(routing.routeCursorOf(`1790000000000.${SHOP}`)).toBe(`1790000000000.${SHOP}`);
    expect(routing.routeCursorOf('x')).toBe(undefined);
    expect(routing.routeCursorOf([`1.${SHOP}`])).toBe(undefined);
  });

  it('words every source, action and condition in both languages', () => {
    for (const locale of ['en', 'es']) {
      const copy = messages(locale);
      for (const source of LEAD_ROUTING_SOURCES) {
        expect(dig(copy, `organizations.routing.sources.${source}`), source).toBeTypeOf('string');
      }
      for (const kind of LEAD_ROUTING_ACTION_KINDS) {
        expect(dig(copy, `organizations.routing.actions.${kind}`), kind).toBeTypeOf('string');
      }
      for (const kind of LEAD_ROUTING_CONDITION_KINDS) {
        expect(dig(copy, `organizations.routing.conditions.${kind}`), kind).toBeTypeOf('string');
      }
    }
  });
});

describe('saveLeadRoutingAction', () => {
  const fields = (body: unknown) => ({ organizationId: ORG, routing: JSON.stringify(body) });

  it('puts the whole set at the organization under permission.team.manage', async () => {
    apiFetch.mockResolvedValueOnce({
      organizationId: ORG,
      ...SAVED,
      updatedAt: '2026-10-01T10:00:00.000Z',
    });
    const result = await organizations.saveLeadRoutingAction(undefined, form(fields(SAVED)));
    expect(result).toMatchObject({ ok: true });
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.team.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/organizations/${ORG}/lead-routing`,
        body: SAVED,
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('sends nothing for a set that is not JSON, or that the schema refuses', async () => {
    const notJson = await organizations.saveLeadRoutingAction(
      undefined,
      form({ organizationId: ORG, routing: '{' }),
    );
    expect(notJson).toMatchObject({ ok: false, code: 'invalid' });
    const noFallback = await organizations.saveLeadRoutingAction(
      undefined,
      form(fields({ rules: [] })),
    );
    expect(noFallback).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words the flag and plan refusals by step, naming no plan', async () => {
    apiFetch.mockRejectedValueOnce(denial('flag'));
    expect(await organizations.saveLeadRoutingAction(undefined, form(fields(SAVED)))).toMatchObject(
      {
        ok: false,
        code: 'flag',
        message: 'Lead routing is not available yet.',
      },
    );
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const plan = await organizations.saveLeadRoutingAction(undefined, form(fields(SAVED)));
    expect(plan).toMatchObject({ ok: false, code: 'plan' });
    expect(plan.ok === false && plan.message).toMatch(/plan that grants it/u);
  });

  it('keeps each of the service’s problems at its path', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'The rule set cannot be saved.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          fieldErrors: [
            {
              path: 'rules.0.when.0.businessIds.0',
              code: 'not_a_location',
              message: 'Not an active location of this organization.',
            },
          ],
        },
      }),
    );
    const result = await organizations.saveLeadRoutingAction(undefined, form(fields(SAVED)));
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid',
      fieldErrors: [
        {
          path: 'rules.0.when.0.businessIds.0',
          code: 'invalid',
          message: 'Not an active location of this organization.',
        },
      ],
    });
  });

  it('refuses without the permission and calls nothing', async () => {
    requireOrganizationPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const result = await organizations.saveLeadRoutingAction(undefined, form(fields(SAVED)));
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------ the export relay */

describe('the analytics export relay for an organization', () => {
  const range = { from: '2026-09-02', to: '2026-10-01' };

  it('asks permission.business.analytics at the organization and relays its route', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('date,metric\n', { status: 200 }));
    const response = await exportAnalytics(at(analyticsExportHref('organization', ORG, range)));
    expect(response.status).toBe(200);
    expect(requireOrganizationPermission).toHaveBeenCalledWith(
      ORG,
      'permission.business.analytics',
    );
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/organizations/${ORG}/analytics/export?from=${range.from}&to=${range.to}`,
      }),
    );
  });

  it('answers an organization it does not read with the same 404 as a made-up one', async () => {
    requireOrganizationPermission.mockResolvedValueOnce({ ok: false, reason: 'not_a_member' });
    const response = await exportAnalytics(at(analyticsExportHref('organization', ORG, range)));
    expect(response.status).toBe(404);
    expect(rawApiFetch).not.toHaveBeenCalled();
  });
});
