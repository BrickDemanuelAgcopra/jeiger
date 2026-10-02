/**
 * The Developer portal's rules, held to the catalogues and services they
 * restate (P93c).
 *
 * Sweeps rather than examples, because the failure each guards against is
 * drift: a reason added to `PUBLIC_API_REJECT_REASONS` with no sentence, a
 * scope rule that stops agreeing with `planSellsScope`, a route directory no
 * tab names, a role granted the developer or billing half, and — the one a
 * reader of the page would pay for — a signature check that no longer
 * verifies what `api-worker` signs.
 *
 * P100i adds the second owner: a Pro Network's portal is the same tabs less
 * Webhooks, every one asking `permission.network.manage` as every network
 * developer route does, and a network is never offered `leads:read`.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  API_APPLICATION_STATUSES,
  API_BILLING_STATUSES,
  API_CREDENTIAL_STATUSES,
  API_INVOICE_STATUSES,
  API_USAGE_MONTH_STATUSES,
  ApiApplicationInputSchema,
  ApiKeyInputSchema,
  ApiOauthClientInputSchema,
  DENY_REASONS,
  PUBLIC_API_REJECT_REASONS,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPES,
  PUBLIC_API_SCOPE_OF,
  ROLES,
  apiScopesForOwner,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_REJECT_REASONS,
  WEBHOOK_TOPICS,
  WEBHOOK_URL_REFUSALS,
  apiUsageRollup,
  permissionsForGrants,
  planSellsScope,
  type ApiPlanFields,
  type ApiUsageDay,
  type DeveloperRules,
  type PublicApiScope,
} from '@jeiger/contracts';
import { signWebhookPayload } from '@jeiger/contracts/webhook-crypto';

import {
  DEVELOPER_FIELDS as F,
  cidrsOf,
  controlOf,
  parseApplicationForm,
  parseClientForm,
  parseKeyForm,
  parseWebhookForm,
} from '@/lib/developer-form';
import {
  DEVELOPER_BILLING_PERMISSION,
  DEVELOPER_PAYER_PERMISSION,
  DEVELOPER_PERMISSION,
  DEVELOPER_STANDING_PERMISSION,
  DEVELOPER_TABS,
  NETWORK_DEVELOPER_PERMISSION,
  businessDeveloper,
  developerApplicationPath,
  developerPlanDocumentPath,
  developerTabPath,
  networkDeveloper,
  visibleDeveloperTabs,
} from '@/lib/developer-nav';
import { businessWebhooks, webhookDeliveryPath, webhookPath } from '@/lib/webhook-owner';
import {
  DEVELOPER_OUTCOMES,
  DEVELOPER_SURFACE_REFUSALS,
  VERIFY_SNIPPET,
  formatInstant,
  accessKey,
  adjacentMonths,
  allowancePercent,
  applicationStartRefusal,
  canRedeliver,
  credentialStartRefusal,
  deliveryCursorOf,
  ownerResources,
  deliveryStatusOf,
  developerOutcomeOf,
  developerRefusalKey,
  sellableScopes,
  urlRefusalKey,
  usageMonthOf,
  usageRows,
  versionChoices,
} from '@/lib/developer-view';
import { NAV_NODES } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const APP = '55555555-2222-4333-8444-666666666666';
const PLAN = '66666666-2222-4333-8444-777777777777';

type Catalogue = Record<string, unknown>;
const read = (locale: string): { developer: Catalogue } =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as { developer: Catalogue };
const catalogues = { en: read('en'), es: read('es') };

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

function keysOf(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([key, value]) =>
    keysOf(value, prefix === '' ? key : `${prefix}.${key}`),
  );
}

function form(entries: readonly (readonly [string, string])[]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

const RULES: DeveloperRules = {
  access: { allowed: true, reason: null, upgradePath: null },
  supportedVersions: ['1', '2'],
  deprecatedVersions: ['1'],
  applicationsMax: 3,
  credentialsMaxPerApplication: 2,
};

describe('the wording', () => {
  it('has a sentence for every refusal either module can give, in both languages', () => {
    expect(DEVELOPER_SURFACE_REFUSALS).toEqual([
      ...new Set<string>([...PUBLIC_API_REJECT_REASONS, ...WEBHOOK_REJECT_REASONS]),
      'service_unavailable',
    ]);
    for (const [locale, { developer }] of Object.entries(catalogues)) {
      for (const code of DEVELOPER_SURFACE_REFUSALS) {
        expect(at(developer, `refusals.${code}`), `${locale}:${code}`).toBeTypeOf('string');
        expect(developerRefusalKey(code)).toBe(`developer.refusals.${code}`);
      }
      for (const step of DENY_REASONS) {
        expect(at(developer, `access.${step}`), `${locale}:access.${step}`).toBeTypeOf('string');
        expect(accessKey(step, 'business')).toBe(`developer.access.${step}`);
        // A network's access is its founder's plan (ADR-138 §2), worded as such.
        expect(
          at(developer, `networkAccess.${step}`),
          `${locale}:networkAccess.${step}`,
        ).toBeTypeOf('string');
        expect(accessKey(step, 'network')).toBe(`developer.networkAccess.${step}`);
      }
      for (const code of WEBHOOK_URL_REFUSALS) {
        expect(at(developer, `webhooks.urlRefusals.${code}`), `${locale}:${code}`).toBeTypeOf(
          'string',
        );
        expect(urlRefusalKey(code)).toBe(`developer.webhooks.urlRefusals.${code}`);
      }
    }
    // An unknown code keeps the API's own sentence; an unknown step reads as `plan`.
    expect(developerRefusalKey('something_new')).toBeUndefined();
    expect(developerRefusalKey(undefined)).toBeUndefined();
    expect(urlRefusalKey('too_big')).toBeUndefined();
    expect(accessKey('nonsense', 'business')).toBe('developer.access.plan');
    expect(accessKey(undefined, 'network')).toBe('developer.networkAccess.plan');
  });

  it('labels every value of every catalogue it draws, in both languages', () => {
    const sweeps: [string, readonly string[]][] = [
      ['applicationStatuses', API_APPLICATION_STATUSES],
      ['billingStatuses', API_BILLING_STATUSES],
      ['credentialStatuses', API_CREDENTIAL_STATUSES],
      ['endpointStatuses', WEBHOOK_ENDPOINT_STATUSES],
      ['deliveryStatuses', WEBHOOK_DELIVERY_STATUSES],
      ['invoiceStatuses', API_INVOICE_STATUSES],
      ['resources', PUBLIC_API_RESOURCES],
      ['credentials.scopeHints', PUBLIC_API_RESOURCES],
      ['usage.monthStatuses', API_USAGE_MONTH_STATUSES],
      ['done', DEVELOPER_OUTCOMES],
    ];
    for (const [locale, { developer }] of Object.entries(catalogues)) {
      for (const [group, values] of sweeps) {
        for (const value of values) {
          expect(at(developer, `${group}.${value}`), `${locale}:${group}.${value}`).toBeTypeOf(
            'string',
          );
        }
      }
    }
    // A scope hint is read by the scope's resource.
    for (const scope of PUBLIC_API_SCOPES) {
      expect(PUBLIC_API_RESOURCES).toContain(scope.split(':')[0]);
    }
  });

  it('says the same things in both languages', () => {
    expect(keysOf(catalogues.es.developer).toSorted()).toEqual(
      keysOf(catalogues.en.developer).toSorted(),
    );
  });

  it('reads only closed-list outcomes from the URL', () => {
    for (const outcome of DEVELOPER_OUTCOMES) expect(developerOutcomeOf(outcome)).toBe(outcome);
    expect(developerOutcomeOf('<script>')).toBeUndefined();
    expect(developerOutcomeOf(['paid'])).toBeUndefined();
  });
});

describe('the tabs', () => {
  const dir = resolve(import.meta.dirname, '../../src/app/(dashboard)/b/[businessId]/developer');

  it('each has a page, and every directory under developer/ is a tab or an application', () => {
    for (const tab of DEVELOPER_TABS) {
      expect(existsSync(join(dir, tab.segment, 'page.tsx')), tab.segment).toBe(true);
    }
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    expect(dirs).toEqual(
      [
        '[applicationId]',
        ...DEVELOPER_TABS.map((tab) => tab.segment).filter((s) => s !== ''),
      ].toSorted(),
    );
  });

  it('asks the permissions the API’s routes ask, route by route', () => {
    const api = resolve(import.meta.dirname, '../../../api/src/modules');
    const source = (path: string): string => readFileSync(join(api, path), 'utf8');
    const decorators = (text: string): string[] =>
      [...text.matchAll(/@RequiresPermission\((\w+)/gu)].map((match) => match[1] ?? '');

    // Every portal route asks the developer permission…
    const portal = source('monetization/public-api/controllers/developer.controller.ts');
    expect(new Set(decorators(portal))).toEqual(new Set(['DEVELOPER_PERMISSION']));
    const hooks = source('notification/webhooks/business-webhooks.controller.ts');
    expect(new Set(decorators(hooks))).toEqual(new Set(['PERMISSION']));
    expect(hooks).toContain(`const PERMISSION = '${DEVELOPER_PERMISSION}'`);
    // …except the billing half, where the standing is the developer's and the rest billing's.
    const billing = source('monetization/public-api/controllers/developer-billing.controller.ts');
    expect(decorators(billing)).toEqual([
      'DEVELOPER_PERMISSION',
      'BILLING_PERMISSION',
      'BILLING_PERMISSION',
      'BILLING_PERMISSION',
    ]);
    expect(DEVELOPER_BILLING_PERMISSION).toBe('permission.billing.manage');

    const node = NAV_NODES.find((entry) => entry.segment === 'developer');
    expect(node?.permission).toBe(DEVELOPER_PERMISSION);
    expect(node?.built).toBe(true);
    for (const tab of DEVELOPER_TABS) {
      expect(tab.anyOf.business, tab.segment).toEqual(
        tab.segment === 'billing'
          ? [DEVELOPER_PERMISSION, DEVELOPER_BILLING_PERMISSION]
          : [DEVELOPER_PERMISSION],
      );
    }
    expect(DEVELOPER_STANDING_PERMISSION.business).toBe(DEVELOPER_PERMISSION);
    expect(DEVELOPER_PAYER_PERMISSION.business).toBe(DEVELOPER_BILLING_PERMISSION);
  });

  it('asks a network what every network developer route asks, and draws it no webhooks', () => {
    const api = resolve(import.meta.dirname, '../../../api/src/modules');
    const source = (path: string): string => readFileSync(join(api, path), 'utf8');
    const decorators = (text: string): string[] =>
      [...text.matchAll(/@RequiresPermission\((\w+)/gu)].map((match) => match[1] ?? '');
    const controllers = 'monetization/public-api/controllers';
    for (const file of [
      'network-developer.controller.ts',
      'network-developer-billing.controller.ts',
    ]) {
      const text = source(`${controllers}/${file}`);
      expect(new Set(decorators(text)), file).toEqual(new Set(['NETWORK_DEVELOPER_PERMISSION']));
      expect(text, file).not.toContain('webhooks');
    }
    expect(source('monetization/public-api/public-api.constants.ts')).toContain(
      `'${NETWORK_DEVELOPER_PERMISSION}'`,
    );

    for (const tab of DEVELOPER_TABS) {
      expect(tab.anyOf.network, tab.segment).toEqual(
        tab.segment === 'webhooks' ? [] : [NETWORK_DEVELOPER_PERMISSION],
      );
    }
    expect(DEVELOPER_STANDING_PERMISSION.network).toBe(NETWORK_DEVELOPER_PERMISSION);
    expect(DEVELOPER_PAYER_PERMISSION.network).toBe(NETWORK_DEVELOPER_PERMISSION);

    // The Network Admin sees every network tab; a group's organizer, at the network's id, none.
    const admin = permissionsForGrants([{ role: 'network.admin', scopeId: BUSINESS }]);
    expect(visibleDeveloperTabs('network', admin).map((tab) => tab.segment)).toEqual([
      '',
      'plans',
      'billing',
    ]);
    const organizer = permissionsForGrants([
      { role: 'group.primary_organizer', scopeId: BUSINESS },
    ]);
    expect(visibleDeveloperTabs('network', organizer)).toEqual([]);

    // Each network tab has its page, and nothing else lives under the network's developer/.
    const dir = resolve(import.meta.dirname, '../../src/app/(dashboard)/n/[networkId]/developer');
    const segments = visibleDeveloperTabs('network', admin).map((tab) => tab.segment);
    for (const segment of segments) {
      expect(existsSync(join(dir, segment, 'page.tsx')), segment).toBe(true);
    }
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    expect(dirs).toEqual(['[applicationId]', ...segments.filter((s) => s !== '')].toSorted());
    expect(existsSync(join(dir, 'plans', '[slug]', 'route.ts'))).toBe(true);
  });

  it('splits by permission and never by role, as the shipped catalogue grants them', () => {
    const tabsOf = (role: string): string[] =>
      visibleDeveloperTabs('business', permissionsForGrants([{ role, scopeId: BUSINESS }])).map(
        (tab) => tab.segment,
      );
    const all = DEVELOPER_TABS.map((tab) => tab.segment);
    for (const role of ROLES.filter((entry) => entry.scope === 'business')) {
      const held = permissionsForGrants([{ role: role.key, scopeId: BUSINESS }]);
      const expected = held.includes(DEVELOPER_PERMISSION)
        ? all
        : held.includes(DEVELOPER_BILLING_PERMISSION)
          ? ['billing']
          : [];
      expect(tabsOf(role.key), role.key).toEqual(expected);
    }
    // The shapes the e2e walks, named so a catalogue change is seen here first.
    expect(tabsOf('business.owner')).toEqual(all);
    expect(tabsOf('business.administrator')).toEqual(all);
    expect(tabsOf('business.billing_only')).toEqual(['billing']);
    expect(tabsOf('business.manager')).toEqual([]);
    const administrator = permissionsForGrants([
      { role: 'business.administrator', scopeId: BUSINESS },
    ]);
    expect(administrator).not.toContain(DEVELOPER_BILLING_PERMISSION);
  });

  it('builds paths under the listing, and under the network', () => {
    const listing = businessDeveloper(BUSINESS);
    expect(developerTabPath(listing, '')).toBe(`/b/${BUSINESS}/developer`);
    expect(developerTabPath(listing, 'billing')).toBe(`/b/${BUSINESS}/developer/billing`);
    expect(developerApplicationPath(listing, APP)).toBe(`/b/${BUSINESS}/developer/${APP}`);
    const network = networkDeveloper(BUSINESS);
    expect(developerTabPath(network, 'billing')).toBe(`/n/${BUSINESS}/developer/billing`);
    expect(developerApplicationPath(network, APP)).toBe(`/n/${BUSINESS}/developer/${APP}`);
    expect(developerPlanDocumentPath(network, 'base')).toBe(`/n/${BUSINESS}/developer/plans/base`);
    const hooks = businessWebhooks(BUSINESS);
    expect(webhookPath(hooks, APP)).toBe(`/b/${BUSINESS}/developer/webhooks/${APP}`);
    expect(webhookDeliveryPath(hooks, APP, PLAN)).toBe(
      `/b/${BUSINESS}/developer/webhooks/${APP}/deliveries/${PLAN}`,
    );
    expect(developerPlanDocumentPath(listing, 'base')).toBe(`/b/${BUSINESS}/developer/plans/base`);
    expect(existsSync(join(dir, 'plans', '[slug]', 'route.ts'))).toBe(true);
  });
});

describe('what starts something', () => {
  it('refuses an application at can()’s step, with nothing on sale, and at the cap', () => {
    for (const reason of DENY_REASONS) {
      expect(
        applicationStartRefusal(
          { ...RULES, access: { allowed: false, reason, upgradePath: null } },
          0,
          1,
        ),
      ).toEqual({ kind: 'access', reason });
    }
    expect(applicationStartRefusal(RULES, 0, 0)).toEqual({ kind: 'nothing_on_sale' });
    expect(applicationStartRefusal(RULES, 2, 1)).toBeNull();
    expect(applicationStartRefusal(RULES, 3, 1)).toEqual({ kind: 'limit', max: 3 });
  });

  it('refuses a credential at can()’s step, on a suspended application and at the live cap', () => {
    for (const status of API_APPLICATION_STATUSES) {
      for (let live = 0; live <= 3; live += 1) {
        const refusal = credentialStartRefusal(RULES, { status }, live);
        if (status !== 'active') expect(refusal).toEqual({ kind: 'suspended' });
        else if (live >= 2) expect(refusal).toEqual({ kind: 'limit', max: 2 });
        else expect(refusal).toBeNull();
      }
    }
    expect(
      credentialStartRefusal(
        { ...RULES, access: { allowed: false, reason: 'plan', upgradePath: 'pro' } },
        { status: 'active' },
        0,
      ),
    ).toEqual({ kind: 'access', reason: 'plan' });
  });

  it('offers exactly the scopes planSellsScope grants, for every tier shape', () => {
    const subsets = <T>(values: readonly T[]): T[][] =>
      values.reduce<T[][]>((sets, value) => [...sets, ...sets.map((set) => [...set, value])], [[]]);
    for (const scopes of subsets(PUBLIC_API_SCOPES)) {
      for (const resources of subsets(PUBLIC_API_RESOURCES)) {
        const fields: ApiPlanFields = Object.fromEntries(
          resources.map((resource) => [resource, ['id']]),
        );
        const plan = { scopes, fields };
        const expected = PUBLIC_API_SCOPES.filter((scope) => planSellsScope(plan, scope));
        expect(sellableScopes(plan, 'business')).toEqual(expected);
        // A network is offered the same less what it may never hold (leads, ADR-138 §4).
        expect(sellableScopes(plan, 'network')).toEqual(
          expected.filter((scope) => apiScopesForOwner('network').includes(scope)),
        );
        expect(sellableScopes(plan, 'network')).not.toContain('leads:read');
        // A scope is sold only with its resource's fields.
        for (const scope of sellableScopes(plan, 'business')) {
          const resource = PUBLIC_API_RESOURCES.find(
            (entry) => PUBLIC_API_SCOPE_OF[entry] === scope,
          );
          expect(resource !== undefined && resources.includes(resource)).toBe(true);
        }
      }
    }
    expect(sellableScopes(undefined, 'business')).toEqual([]);
    expect(ownerResources('business')).toEqual(PUBLIC_API_RESOURCES);
    expect(ownerResources('network')).toEqual(['places', 'events', 'products']);
  });

  it('offers the served versions newest first, and keeps a pinned one that is no longer served', () => {
    expect(versionChoices(RULES)).toEqual([
      { value: '2', deprecated: false },
      { value: '1', deprecated: true },
    ]);
    expect(versionChoices(RULES, '2')).toHaveLength(2);
    expect(versionChoices(RULES, '0')).toEqual([
      { value: '2', deprecated: false },
      { value: '1', deprecated: true },
      { value: '0', deprecated: true },
    ]);
  });
});

describe('webhooks', () => {
  it('writes an instant in UTC, saying so, in both languages', () => {
    // It threw on every call until P101h (`dateStyle` beside `timeZoneName`), so every page that
    // drew a delivery, an application or a key's last use failed to render.
    expect(formatInstant('2026-10-01T21:05:00.000Z', 'en')).toMatch(/Oct 1, 2026.*09:05\sPM UTC/u);
    expect(formatInstant('2026-10-01T21:05:00.000Z', 'es')).toMatch(/2026.*21:05 UTC/u);
  });

  it('offers Send again exactly where the service would redeliver', () => {
    for (const status of WEBHOOK_DELIVERY_STATUSES) {
      for (const endpoint of WEBHOOK_ENDPOINT_STATUSES) {
        expect(canRedeliver({ status }, { status: endpoint }), `${status}/${endpoint}`).toBe(
          status !== 'pending' && endpoint === 'active',
        );
      }
    }
  });

  it('reads a status and a cursor against closed shapes', () => {
    for (const status of WEBHOOK_DELIVERY_STATUSES) expect(deliveryStatusOf(status)).toBe(status);
    expect(deliveryStatusOf('sent')).toBeUndefined();
    expect(deliveryCursorOf('MjAyNi0wOS0yNg==')).toBe('MjAyNi0wOS0yNg==');
    expect(deliveryCursorOf('a&b=c')).toBeUndefined();
    expect(deliveryCursorOf('x'.repeat(201))).toBeUndefined();
  });

  describe('the signature check the page teaches', () => {
    type Verify = (secret: string, body: string, header: string | null) => boolean;
    // oxlint-disable-next-line typescript/no-implied-eval -- the page's own text, run as written.
    const verify = new Function(
      'createHmac',
      'timingSafeEqual',
      `${VERIFY_SNIPPET}\nreturn verify;`,
    )(createHmac, timingSafeEqual) as Verify;
    const secret = `whsec_${'a'.repeat(43)}`;
    const body = JSON.stringify({ id: APP, topic: WEBHOOK_TOPICS[0], data: { n: 1 } });

    it('accepts what api-worker signs', () => {
      expect(verify(secret, body, signWebhookPayload(secret, body, new Date()))).toBe(true);
    });

    it('refuses another secret, a changed body, a stale stamp and a missing header', () => {
      const header = signWebhookPayload(secret, body, new Date());
      expect(verify(`whsec_${'b'.repeat(43)}`, body, header)).toBe(false);
      expect(verify(secret, `${body} `, header)).toBe(false);
      expect(
        verify(secret, body, signWebhookPayload(secret, body, new Date(Date.now() - 301_000))),
      ).toBe(false);
      expect(verify(secret, body, null)).toBe(false);
      expect(verify(secret, body, 't=1,v1=zz')).toBe(false);
    });
  });
});

describe('usage', () => {
  it('reads a month, else the current UTC month, and pages across a year', () => {
    const now = new Date('2026-01-31T23:30:00Z');
    expect(usageMonthOf('2025-12', now)).toBe('2025-12');
    expect(usageMonthOf('2025-13', now)).toBe('2026-01');
    expect(usageMonthOf(undefined, now)).toBe('2026-01');
    expect(adjacentMonths('2026-01')).toEqual({ previous: '2025-12', next: '2026-02' });
    expect(adjacentMonths('2025-12')).toEqual({ previous: '2025-11', next: '2026-01' });
  });

  it('draws one row per day, newest first, whose totals are the rollup’s', () => {
    const days: ApiUsageDay[] = [
      { day: '2026-09-01', resource: 'places', calls: 4 },
      { day: '2026-09-02', resource: 'places', calls: 1 },
      { day: '2026-09-01', resource: 'leads', calls: 2 },
      { day: '2026-09-02', resource: 'events', calls: 7 },
    ];
    const rows = usageRows(days);
    expect(rows.map((row) => row.day)).toEqual(['2026-09-02', '2026-09-01']);
    expect(rows[1]).toEqual({ day: '2026-09-01', byResource: { places: 4, leads: 2 }, total: 6 });
    expect(rows.reduce((sum, row) => sum + row.total, 0)).toBe(apiUsageRollup(days, 0).calls);
  });

  it('keeps a tier that includes nothing unmeasured rather than infinitely used', () => {
    expect(allowancePercent(50, 0)).toBeNull();
    expect(allowancePercent(50, 200)).toBe(25);
    expect(allowancePercent(250, 200)).toBe(125);
  });
});

describe('the form readers', () => {
  it('reads an application as ApiApplicationInputSchema parses it', () => {
    const parsed = parseApplicationForm(
      form([
        [F.name, '  Stock sync '],
        [F.description, ''],
        [F.apiPlanId, PLAN],
        [F.apiVersion, '2'],
      ]),
    );
    expect(parsed).toEqual({
      ok: true,
      data: { name: 'Stock sync', description: null, apiPlanId: PLAN, apiVersion: '2' },
    });
    if (parsed.ok) expect(ApiApplicationInputSchema.parse(parsed.data)).toEqual(parsed.data);
    const refused = parseApplicationForm(form([[F.apiPlanId, 'nope']]));
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      const controls = refused.failure.fieldErrors.map((error) => controlOf(error.path));
      expect(controls).toEqual(expect.arrayContaining([F.name, F.apiPlanId, F.apiVersion]));
    }
  });

  it('reads a key’s scopes and ranges as ApiKeyInputSchema parses them', () => {
    const scopes: PublicApiScope[] = ['places:read', 'leads:read'];
    const parsed = parseKeyForm(
      form([
        [F.name, 'Server'],
        ...scopes.map((scope) => [F.scopes, scope] as const),
        [F.allowedCidrs, '203.0.113.0/24\n\n2001:db8::/32, 203.0.113.0/24'],
      ]),
    );
    expect(parsed).toEqual({
      ok: true,
      data: { name: 'Server', scopes, allowedCidrs: ['203.0.113.0/24', '2001:db8::/32'] },
    });
    if (parsed.ok) expect(ApiKeyInputSchema.parse(parsed.data)).toEqual(parsed.data);

    const refused = parseKeyForm(
      form([
        [F.name, 'Server'],
        [F.allowedCidrs, 'not-a-range'],
      ]),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      const controls = refused.failure.fieldErrors.map((error) => controlOf(error.path));
      expect(controls).toEqual(expect.arrayContaining([F.scopes, F.allowedCidrs]));
    }
    expect(cidrsOf(' , \n')).toEqual([]);
  });

  it('reads an OAuth client with no ranges at all', () => {
    const parsed = parseClientForm(
      form([
        [F.name, 'CRM'],
        [F.scopes, 'events:read'],
        [F.allowedCidrs, '10.0.0.0/8'],
      ]),
    );
    expect(parsed).toEqual({ ok: true, data: { name: 'CRM', scopes: ['events:read'] } });
    if (parsed.ok) expect(ApiOauthClientInputSchema.parse(parsed.data)).toEqual(parsed.data);
  });

  it('reads a webhook, refusing no topic, an unknown topic and a non-URL on their controls', () => {
    const topic = WEBHOOK_TOPICS[0] ?? '';
    expect(
      parseWebhookForm(
        form([
          [F.url, 'https://hooks.example.com/jeiger'],
          [F.description, ''],
          [F.topics, topic],
          [F.topics, topic],
        ]),
      ),
    ).toEqual({
      ok: true,
      data: { url: 'https://hooks.example.com/jeiger', description: null, topics: [topic] },
    });
    const refused = parseWebhookForm(
      form([
        [F.url, 'hooks.example.com'],
        [F.topics, 'not.a.topic'],
      ]),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.failure.fieldErrors.map((error) => controlOf(error.path))).toEqual(
        expect.arrayContaining([F.url, F.topics]),
      );
    }
    const none = parseWebhookForm(form([[F.url, 'https://hooks.example.com/jeiger']]));
    expect(none.ok).toBe(false);
  });

  it('binds an API path to the control that holds it', () => {
    expect(controlOf('scopes.1')).toBe(F.scopes);
    expect(controlOf('allowedCidrs.0')).toBe(F.allowedCidrs);
    expect(controlOf('topics.3')).toBe(F.topics);
    expect(controlOf('url')).toBe(F.url);
    expect(controlOf('name')).toBe(F.name);
  });
});
