/**
 * The organization console at its seams (P101e · TASK-101e, `ADS-3`).
 *
 * - The navigation names permissions, never roles, and what a role is drawn
 *   follows from the shipped catalogue: an Owner at the organization sees
 *   every section, an Analyst the readable ones, and an account holding grants
 *   only at a location group (`/me/organizations` answers no permissions for
 *   it) the same readable ones.
 * - Every write asks its route's permission at the organization **in the
 *   form** before anything leaves the building, and calls the route the API
 *   documents with exactly the body it takes.
 * - Founding and bulk updates word their `can()` refusals by step, naming no
 *   plan; closing and leaving need a confirmation; a bulk upload never reads a
 *   file larger than any CSV the API would accept.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  ORGANIZATION_IMPORT_MAX_CHARS,
  ORGANIZATION_STATUSES,
  PERMISSIONS,
  permissionsForGrants,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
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
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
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
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const actions = await import('@/actions/organization.actions');
const nav = await import('@/lib/organization-nav');

const ORG = '11111111-2222-4333-8444-555555555555';
const SHOP = '44444444-2222-4333-8444-666666666666';
const SHOP_B = '44444444-2222-4333-8444-777777777777';
const LOCATION = '77777777-2222-4333-8444-888888888888';
const GROUP = '99999999-2222-4333-8444-aaaaaaaaaaaa';
const ASSIGNMENT = 'bbbbbbbb-2222-4333-8444-cccccccccccc';
const UPLOAD = 'dddddddd-2222-4333-8444-eeeeeeeeeeee';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EDIT = 'permission.business.edit';
const TEAM = 'permission.team.manage';

function form(fields: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

function sectionsFor(role: string, modules?: string[]): readonly string[] {
  return nav
    .visibleOrganizationNodes(
      permissionsForGrants([{ role, scopeId: ORG, ...(modules === undefined ? {} : { modules }) }]),
    )
    .map((node) => node.segment);
}

function denial(reason: string): InstanceType<typeof ApiError> {
  return new ApiError(403, {
    code: 'forbidden',
    message: 'Denied.',
    fieldErrors: [],
    details: { reason },
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
  requireOrganizationPermission.mockReset();
  requireOrganizationPermission.mockResolvedValue({ ok: true, token: 'token', organization: {} });
  requireMembership.mockReset();
  requireMembership.mockResolvedValue({ ok: true, token: 'token', membership: {} });
});

/* ------------------------------------------------------------- navigation */

describe('the navigation', () => {
  it('names only real permissions, and no role anywhere in the code', () => {
    const known = new Set(PERMISSIONS.map((entry) => entry.key));
    expect(
      nav.ORGANIZATION_NAV.flatMap((node) => node.anyOf.filter((key) => !known.has(key))),
    ).toEqual([]);
    const source = readFileSync(
      resolve(import.meta.dirname, '../../src/lib/organization-nav.ts'),
      'utf8',
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
    expect(code).not.toMatch(/business\.(owner|administrator|manager|marketing|analyst)/u);
  });

  it('draws an Owner every section, from the catalogue alone', () => {
    expect(sectionsFor('business.owner')).toEqual(nav.ORGANIZATION_NAV.map((node) => node.segment));
  });

  it('draws an Analyst, and a group-only grant, the readable sections alone', () => {
    // An Analyst also reads the organization's analytics (P101h), the one key it holds here.
    expect(sectionsFor('business.analyst')).toEqual(['', 'locations', 'groups', 'analytics']);
    expect(nav.visibleOrganizationNodes([]).map((node) => node.segment)).toEqual([
      '',
      'locations',
      'groups',
    ]);
  });

  it('narrows by module as the grant does', () => {
    // A Manager narrowed to the listing module edits the profile and bulk updates, and holds no team section.
    const sections = sectionsFor('business.manager', ['listing']);
    expect(sections).toContain('profile');
    expect(sections).toContain('bulk');
    expect(sections).not.toContain('team');
  });

  it('has a page for every section, and every section directory is a node', () => {
    const dir = resolve(import.meta.dirname, '../../src/app/(dashboard)/o/[organizationId]');
    for (const node of nav.ORGANIZATION_NAV) {
      expect(existsSync(join(dir, node.segment, 'page.tsx')), node.segment).toBe(true);
    }
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    expect(dirs).toEqual(
      nav.ORGANIZATION_NAV.map((node) => node.segment)
        .filter((segment) => segment !== '')
        .toSorted(),
    );
  });

  it('builds console paths with the id encoded', () => {
    expect(nav.organizationConsolePath(ORG)).toBe(`/o/${ORG}`);
    expect(nav.organizationConsolePath(ORG, '/team')).toBe(`/o/${ORG}/team`);
    expect(nav.organizationConsolePath('a/b')).toBe('/o/a%2Fb');
  });
});

describe('what each status allows', () => {
  it('links the public brand page for an active organization only, and never to a guessed host', () => {
    const id = '10100000-0000-4000-8000-000000000001';
    expect(
      ORGANIZATION_STATUSES.map((status) =>
        nav.organizationBrandPageUrl('https://site.test', { id, status }),
      ),
    ).toEqual([`https://site.test/brands/${id}`, null, null]);
    expect(nav.organizationBrandPageUrl(undefined, { id, status: 'active' })).toBeNull();
  });

  it('writes only while active, and explains every status in both catalogues', () => {
    expect(ORGANIZATION_STATUSES.filter((status) => nav.organizationWritable(status))).toEqual([
      'active',
    ]);
    for (const locale of ['en', 'es']) {
      const catalogue = JSON.parse(
        readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
      ) as {
        organizations: { statusExplained: Record<string, string>; status: Record<string, string> };
      };
      for (const status of ORGANIZATION_STATUSES) {
        expect(catalogue.organizations.statusExplained[status], `${locale} ${status}`).toBeTruthy();
        expect(catalogue.organizations.status[status], `${locale} ${status}`).toBeTruthy();
      }
    }
  });
});

/* ---------------------------------------------------------------- founding */

describe('createOrganizationAction', () => {
  it('sends only what was filled in, then opens the new console', async () => {
    apiFetch.mockResolvedValueOnce({ id: ORG });
    await expect(
      actions.createOrganizationAction(undefined, form({ name: ' Coffee Co ', description: '' })),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/organizations',
        body: { name: 'Coffee Co' },
      }),
    );
  });

  it('refuses a nameless organization before calling anything', async () => {
    const result = await actions.createOrganizationAction(undefined, form({ name: '' }));
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words the flag and the plan refusals by step, naming no plan', async () => {
    apiFetch.mockRejectedValueOnce(denial('flag'));
    expect(await actions.createOrganizationAction(undefined, form({ name: 'C' }))).toMatchObject({
      ok: false,
      code: 'flag',
      message: 'Enterprise organizations are not available yet.',
    });
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const plan = await actions.createOrganizationAction(undefined, form({ name: 'C' }));
    expect(plan).toMatchObject({ ok: false, code: 'plan' });
    expect(plan?.ok === false && plan.message).toMatch(/plan that grants it/u);
    expect(redirect).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------- the writes */

type Action = (previous: undefined, data: FormData) => Promise<unknown>;

const WRITES: readonly {
  readonly name: string;
  readonly action: Action;
  readonly fields: Record<string, string | readonly string[]>;
  readonly permission: string;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}[] = [
  {
    name: 'profile',
    action: actions.updateOrganizationProfileAction,
    fields: { name: ' Coffee Co ', description: '' },
    permission: EDIT,
    method: 'PATCH',
    path: `/organizations/${ORG}`,
    body: { name: 'Coffee Co', description: null },
  },
  {
    name: 'add a location',
    action: actions.addLocationAction,
    fields: { businessId: SHOP, storeCode: 'LDN-01' },
    permission: TEAM,
    method: 'POST',
    path: `/organizations/${ORG}/locations`,
    body: { businessId: SHOP, storeCode: 'LDN-01' },
  },
  {
    name: 'clear a store code',
    action: actions.setStoreCodeAction,
    fields: { locationId: LOCATION, storeCode: '' },
    permission: EDIT,
    method: 'PATCH',
    path: `/organizations/${ORG}/locations/${LOCATION}`,
    body: { storeCode: null },
  },
  {
    name: 'remove a location',
    action: actions.removeLocationAction,
    fields: { locationId: LOCATION },
    permission: TEAM,
    method: 'DELETE',
    path: `/organizations/${ORG}/locations/${LOCATION}`,
  },
  {
    name: 'create a group',
    action: actions.createLocationGroupAction,
    fields: { name: 'North' },
    permission: TEAM,
    method: 'POST',
    path: `/organizations/${ORG}/location-groups`,
    body: { name: 'North' },
  },
  {
    name: 'rename a group',
    action: actions.renameLocationGroupAction,
    fields: { groupId: GROUP, name: 'South' },
    permission: TEAM,
    method: 'PATCH',
    path: `/organizations/${ORG}/location-groups/${GROUP}`,
    body: { name: 'South' },
  },
  {
    name: 'set a group’s locations',
    action: actions.setLocationGroupMembersAction,
    fields: { groupId: GROUP, businessIds: [SHOP, 'not-an-id', SHOP_B] },
    permission: TEAM,
    method: 'PUT',
    path: `/organizations/${ORG}/location-groups/${GROUP}/members`,
    body: { businessIds: [SHOP, SHOP_B] },
  },
  {
    name: 'delete a group',
    action: actions.deleteLocationGroupAction,
    fields: { groupId: GROUP },
    permission: TEAM,
    method: 'DELETE',
    path: `/organizations/${ORG}/location-groups/${GROUP}`,
  },
  {
    name: 'grant a role at a group, narrowed',
    action: actions.grantOrganizationRoleAction,
    fields: {
      userId: ANA,
      role: 'business.marketing',
      locationGroupId: GROUP,
      modules: ['marketing', 'no_such_module'],
    },
    permission: TEAM,
    method: 'POST',
    path: `/organizations/${ORG}/team`,
    body: {
      userId: ANA,
      role: 'business.marketing',
      locationGroupId: GROUP,
      modules: ['marketing'],
    },
  },
  {
    name: 'grant a role at the organization',
    action: actions.grantOrganizationRoleAction,
    fields: { userId: ANA, role: 'business.owner', locationGroupId: '' },
    permission: TEAM,
    method: 'POST',
    path: `/organizations/${ORG}/team`,
    body: { userId: ANA, role: 'business.owner' },
  },
  {
    name: 'revoke a grant',
    action: actions.revokeOrganizationRoleAction,
    fields: { assignmentId: ASSIGNMENT },
    permission: TEAM,
    method: 'DELETE',
    path: `/organizations/${ORG}/team/${ASSIGNMENT}`,
  },
  {
    name: 'apply an upload',
    action: actions.applyImportAction,
    fields: { importId: UPLOAD },
    permission: EDIT,
    method: 'POST',
    path: `/organizations/${ORG}/imports/${UPLOAD}/apply`,
  },
];

describe('the organization’s writes', () => {
  it.each(WRITES)(
    '$name — asks $permission at the form’s organization, then calls the route',
    async (write) => {
      expect(
        await write.action(undefined, form({ organizationId: ORG, ...write.fields })),
      ).toMatchObject({ ok: true });
      expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, write.permission);
      const call = apiFetch.mock.calls[0]?.[0] as { method: string; path: string; body?: unknown };
      expect(call.method).toBe(write.method);
      expect(call.path).toBe(write.path);
      expect(call.body).toEqual(write.body);
      expect(refresh).toHaveBeenCalled();
    },
  );

  it.each(WRITES)('$name — refused without the permission, calling nothing', async (write) => {
    requireOrganizationPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const result = await write.action(undefined, form({ organizationId: ORG, ...write.fields }));
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('names nobody without the organization in the form', async () => {
    expect(
      await actions.removeLocationAction(undefined, form({ locationId: LOCATION })),
    ).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
  });

  it('refuses a role outside the business ladder before asking anything', async () => {
    const result = await actions.grantOrganizationRoleAction(
      undefined,
      form({ organizationId: ORG, userId: ANA, role: 'network.admin' }),
    );
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
  });

  it('closes only with the box ticked, then leaves the console', async () => {
    expect(
      await actions.closeOrganizationAction(undefined, form({ organizationId: ORG })),
    ).toMatchObject({
      ok: false,
      code: 'validation_failed',
    });
    expect(apiFetch).not.toHaveBeenCalled();
    await expect(
      actions.closeOrganizationAction(undefined, form({ organizationId: ORG, confirm: 'on' })),
    ).rejects.toThrow('NEXT_REDIRECT /');
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, TEAM);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `/organizations/${ORG}` }),
    );
  });
});

/* ----------------------------------------------------------- bulk updates */

describe('bulk updates', () => {
  it('uploads the chosen file for a dry run — a file wins over the box — and opens the upload', async () => {
    apiFetch.mockResolvedValueOnce({ id: UPLOAD });
    const data = form({ organizationId: ORG, csv: 'pasted' });
    data.set(
      'file',
      new File(['location,phone\nLDN-01,+442079460000\n'], 'stores.csv', { type: 'text/csv' }),
    );
    await expect(actions.dryRunImportAction(undefined, data)).rejects.toThrow(
      `NEXT_REDIRECT /o/${ORG}/bulk/${UPLOAD}`,
    );
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, EDIT);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/imports`,
        body: { csv: 'location,phone\nLDN-01,+442079460000\n' },
      }),
    );
  });

  it('never reads a file larger than any CSV the API accepts, and never sends an empty one', async () => {
    const data = form({ organizationId: ORG });
    const huge = new File(['x'], 'big.csv');
    Object.defineProperty(huge, 'size', { value: ORGANIZATION_IMPORT_MAX_CHARS * 4 + 1 });
    const text = vi.spyOn(huge, 'text');
    data.set('file', huge);
    expect(await actions.dryRunImportAction(undefined, data)).toMatchObject({
      ok: false,
      code: 'validation_failed',
    });
    expect(text).not.toHaveBeenCalled();
    expect(
      await actions.dryRunImportAction(undefined, form({ organizationId: ORG, csv: '' })),
    ).toMatchObject({
      ok: false,
      code: 'validation_failed',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words a bulk refusal by step', async () => {
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const result = await actions.applyImportAction(
      undefined,
      form({ organizationId: ORG, importId: UPLOAD }),
    );
    expect(result).toMatchObject({ ok: false, code: 'plan' });
  });

  it('discards an upload and returns to the list', async () => {
    await expect(
      actions.discardImportAction(undefined, form({ organizationId: ORG, importId: UPLOAD })),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/bulk`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/organizations/${ORG}/imports/${UPLOAD}`,
      }),
    );
  });
});

/* ------------------------------------------------------- the listing's side */

describe('leaving, from the listing', () => {
  it('asks team.manage at the listing, never at an organization, and needs the box ticked', async () => {
    expect(
      await actions.leaveOrganizationAction(undefined, form({ businessId: SHOP })),
    ).toMatchObject({
      ok: false,
      code: 'validation_failed',
    });
    expect(
      await actions.leaveOrganizationAction(undefined, form({ businessId: SHOP, confirm: 'on' })),
    ).toMatchObject({ ok: true });
    expect(requireMembership).toHaveBeenCalledWith(SHOP, TEAM);
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'POST', path: `/businesses/${SHOP}/organization/leave` }),
    );
  });
});
