/**
 * The Pro Network console at its seams (P100f · TASK-100f, `NET-1`).
 *
 * - The navigation names permissions, never roles, and what a role is drawn
 *   follows from the shipped catalogue: a Network Admin sees every section and
 *   a group's organizer, at the network's id, sees the overview alone.
 * - Which forms are drawn for a status is derived from the contracts'
 *   transition table, so a status added there cannot leave a form drawn that
 *   the API refuses.
 * - Every action asks its route's permission at the subject **in the form**
 *   before anything leaves the building, calls the route the API documents,
 *   and words the founding refusals by `can()`'s step.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  NETWORK_STATUSES,
  NETWORK_STATUS_TRANSITIONS,
  PERMISSIONS,
  permissionsForGrants,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const requireGroupPermission = vi.fn();
const requireNetworkPermission = vi.fn();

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
vi.mock('@/lib/server/memberships', () => ({ requireMembership: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({
  requireGroupPermission: (...args: unknown[]) => requireGroupPermission(...args),
}));
vi.mock('@/lib/server/networks', () => ({
  requireNetworkPermission: (...args: unknown[]) => requireNetworkPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const actions = await import('@/actions/network.actions');
const nav = await import('@/lib/network-nav');

const NETWORK = '11111111-2222-4333-8444-555555555555';
const GROUP = '44444444-2222-4333-8444-666666666666';
const INVITATION = '77777777-2222-4333-8444-888888888888';
const ASSIGNMENT = '99999999-2222-4333-8444-aaaaaaaaaaaa';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function sectionsFor(role: string): readonly string[] {
  return nav
    .visibleNetworkNodes(permissionsForGrants([{ role, scopeId: NETWORK }]))
    .map((node) => node.segment);
}

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
  requireGroupPermission.mockReset();
  requireGroupPermission.mockResolvedValue({ ok: true, token: 'token', group: {} });
  requireNetworkPermission.mockReset();
  requireNetworkPermission.mockResolvedValue({ ok: true, token: 'token', network: {} });
});

/* ------------------------------------------------------------- navigation */

describe('the navigation', () => {
  it('names only real permissions, and no role anywhere in the code', () => {
    const known = new Set(PERMISSIONS.map((entry) => entry.key));
    expect(nav.NETWORK_NAV.flatMap((node) => node.anyOf.filter((key) => !known.has(key)))).toEqual(
      [],
    );
    const source = readFileSync(
      resolve(import.meta.dirname, '../../src/lib/network-nav.ts'),
      'utf8',
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
    expect(code).not.toMatch(/network\.admin|group\.(primary|co|assistant|event)_/u);
  });

  it('draws a Network Admin every section, from the catalogue alone', () => {
    expect(sectionsFor('network.admin')).toEqual(nav.NETWORK_NAV.map((node) => node.segment));
  });

  it('draws a group role held at the network’s id no section the network’s own key opens', () => {
    // `/me/networks` lists network roles alone, so this shape never reaches the
    // console; it pins that only the group verbs the API asks at a network
    // (broadcast and its segments, analytics; P100i, P100k) would ever be drawn
    // by a group role.
    expect(sectionsFor('group.primary_organizer')).toEqual([
      '',
      'broadcasts',
      'segments',
      'analytics',
    ]);
    expect(
      nav.NETWORK_NAV.filter((node) => node.anyOf.includes('permission.network.manage')).map(
        (node) => node.segment,
      ),
    ).not.toContain('broadcasts');
  });

  it('has a page for every section, and every section directory is a node', () => {
    const dir = resolve(import.meta.dirname, '../../src/app/(dashboard)/n/[networkId]');
    for (const node of nav.NETWORK_NAV) {
      expect(existsSync(join(dir, node.segment, 'page.tsx')), node.segment).toBe(true);
    }
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
    expect(dirs).toEqual(
      nav.NETWORK_NAV.map((node) => node.segment)
        .filter((s) => s !== '')
        .toSorted(),
    );
  });

  it('builds console paths with the id encoded', () => {
    expect(nav.networkConsolePath(NETWORK)).toBe(`/n/${NETWORK}`);
    expect(nav.networkConsolePath(NETWORK, '/groups')).toBe(`/n/${NETWORK}/groups`);
  });
});

describe('what each status allows', () => {
  it('stops editing exactly at the terminal statuses of the transition table', () => {
    for (const status of NETWORK_STATUSES) {
      const terminal = NETWORK_STATUS_TRANSITIONS[status].length === 0;
      expect(nav.networkEditable(status), status).toBe(!terminal);
    }
  });

  it('gathers groups only while pending or approved, and never where it cannot edit', () => {
    expect(NETWORK_STATUSES.filter((status) => nav.networkGathering(status))).toEqual([
      'pending',
      'approved',
    ]);
    for (const status of NETWORK_STATUSES) {
      if (nav.networkGathering(status)) expect(nav.networkEditable(status)).toBe(true);
    }
  });

  it('explains every status, in both catalogues', () => {
    for (const locale of ['en', 'es']) {
      const catalogue = JSON.parse(
        readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
      ) as {
        networks: { statusExplained: Record<string, string>; status: Record<string, string> };
      };
      for (const status of NETWORK_STATUSES) {
        const [, , key] = nav.networkStatusExplanationKey(status).split('.');
        expect(catalogue.networks.statusExplained[key ?? ''], `${locale} ${status}`).toBeTruthy();
        expect(catalogue.networks.status[status], `${locale} ${status}`).toBeTruthy();
      }
    }
  });
});

/* ---------------------------------------------------------------- founding */

describe('createNetworkAction', () => {
  it('sends only what was filled in, then opens the new console', async () => {
    apiFetch.mockResolvedValueOnce({ id: NETWORK });
    await expect(
      actions.createNetworkAction(
        undefined,
        form({ name: ' Hikers United ', socialLabel0: 'Site', socialUrl0: 'https://hike.example' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /n/${NETWORK}`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/networks',
        body: {
          name: 'Hikers United',
          socialLinks: [{ label: 'Site', url: 'https://hike.example' }],
        },
      }),
    );
  });

  it('refuses a nameless network before calling anything', async () => {
    const result = await actions.createNetworkAction(undefined, form({ name: '' }));
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(result?.ok === false && result.fieldErrors.map((error) => error.path)).toContain('name');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words the flag and the plan refusals by step, naming no plan', async () => {
    const denial = (reason: string): InstanceType<typeof ApiError> =>
      new ApiError(403, {
        code: 'forbidden',
        message: 'Denied.',
        fieldErrors: [],
        details: { reason },
      });

    apiFetch.mockRejectedValueOnce(denial('flag'));
    expect(await actions.createNetworkAction(undefined, form({ name: 'N' }))).toMatchObject({
      ok: false,
      code: 'flag',
      message: 'Pro Networks are not available yet.',
    });

    apiFetch.mockRejectedValueOnce(denial('plan'));
    const plan = await actions.createNetworkAction(undefined, form({ name: 'N' }));
    expect(plan).toMatchObject({ ok: false, code: 'plan' });
    expect(plan?.ok === false && plan.message).toMatch(/plan that grants it/u);
    expect(redirect).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------- the network side */

describe('the network’s writes', () => {
  it('asks permission.network.manage at the form’s network before every write', async () => {
    requireNetworkPermission.mockResolvedValueOnce({ ok: false, reason: 'not_an_admin' });
    const refused = await actions.inviteNetworkGroupAction(
      undefined,
      form({ networkId: NETWORK, group: GROUP }),
    );
    expect(refused).toMatchObject({ ok: false, message: 'You do not administer that network.' });
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.network.manage');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses a form with no network id as not found', async () => {
    expect(
      await actions.removeNetworkAdminAction(undefined, form({ assignmentId: ASSIGNMENT })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(requireNetworkPermission).not.toHaveBeenCalled();
  });

  it('invites a group by id, or by the address of its page', async () => {
    apiFetch.mockResolvedValue({ id: 'membership' });
    await actions.inviteNetworkGroupAction(undefined, form({ networkId: NETWORK, group: GROUP }));
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/networks/${NETWORK}/groups`,
        body: { groupId: GROUP },
      }),
    );

    apiFetch.mockReset();
    apiFetch.mockResolvedValueOnce({ id: GROUP, slug: 'walkers' });
    apiFetch.mockResolvedValueOnce({ id: 'membership' });
    const result = await actions.inviteNetworkGroupAction(
      undefined,
      form({ networkId: NETWORK, group: 'https://jeiger.app/groups/walkers?ref=x' }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ path: '/groups/walkers' });
    expect(apiFetch.mock.calls[1]?.[0]).toMatchObject({ body: { groupId: GROUP } });
    expect(refresh).toHaveBeenCalled();
  });

  it('turns an address that names no group into a refusal, and an empty one into a field error', async () => {
    apiFetch.mockResolvedValueOnce({});
    expect(
      await actions.inviteNetworkGroupAction(
        undefined,
        form({ networkId: NETWORK, group: 'nowhere' }),
      ),
    ).toMatchObject({ ok: false, message: 'No group has that address.' });

    apiFetch.mockReset();
    const empty = await actions.inviteNetworkGroupAction(
      undefined,
      form({ networkId: NETWORK, group: ' ' }),
    );
    expect(empty).toMatchObject({ ok: false, fieldErrors: [{ path: 'group' }] });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('calls each documented route', async () => {
    apiFetch.mockResolvedValue(undefined);
    await actions.removeNetworkGroupAction(undefined, form({ networkId: NETWORK, groupId: GROUP }));
    await actions.addNetworkAdminAction(undefined, form({ networkId: NETWORK, userId: ANA }));
    await actions.removeNetworkAdminAction(
      undefined,
      form({ networkId: NETWORK, assignmentId: ASSIGNMENT }),
    );
    await actions.setNetworkImagesAction(
      undefined,
      form({ networkId: NETWORK, logoMediaId: '', headerMediaId: ANA }),
    );
    expect(
      apiFetch.mock.calls.map(([request]) => [request.method, request.path, request.body]),
    ).toEqual([
      ['DELETE', `/networks/${NETWORK}/groups/${GROUP}`, undefined],
      ['POST', `/networks/${NETWORK}/admins`, { userId: ANA }],
      ['DELETE', `/networks/${NETWORK}/admins/${ASSIGNMENT}`, undefined],
      ['PATCH', `/networks/${NETWORK}`, { logoMediaId: null, headerMediaId: ANA }],
    ]);
  });

  it('clears an emptied description and website rather than leaving them', async () => {
    apiFetch.mockResolvedValue(undefined);
    await actions.updateNetworkProfileAction(
      undefined,
      form({ networkId: NETWORK, name: 'N', slug: 'n', description: '', websiteUrl: '' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'PATCH',
      body: { name: 'N', slug: 'n', description: null, websiteUrl: null, socialLinks: [] },
    });
  });

  it('closes only with the confirmation, then leaves the console', async () => {
    expect(await actions.closeNetworkAction(undefined, form({ networkId: NETWORK }))).toMatchObject(
      { ok: false, fieldErrors: [{ path: 'confirm' }] },
    );
    expect(apiFetch).not.toHaveBeenCalled();

    apiFetch.mockResolvedValueOnce(undefined);
    await expect(
      actions.closeNetworkAction(undefined, form({ networkId: NETWORK, confirm: 'on' })),
    ).rejects.toThrow('NEXT_REDIRECT /');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `/networks/${NETWORK}` }),
    );
  });
});

/* ------------------------------------------------- the group console's side */

describe('the group’s answers', () => {
  it('asks permission.group.transfer at the form’s group — its Primary Organizer’s verb', async () => {
    apiFetch.mockResolvedValue({});
    const hidden = { groupId: GROUP, invitationId: INVITATION };
    await actions.acceptNetworkInvitationAction(undefined, form(hidden));
    await actions.declineNetworkInvitationAction(undefined, form(hidden));
    await actions.leaveNetworkAction(undefined, form({ groupId: GROUP, confirm: 'on' }));

    expect(requireGroupPermission.mock.calls).toEqual([
      [GROUP, 'permission.group.transfer'],
      [GROUP, 'permission.group.transfer'],
      [GROUP, 'permission.group.transfer'],
    ]);
    expect(apiFetch.mock.calls.map(([request]) => [request.method, request.path])).toEqual([
      ['POST', `/groups/${GROUP}/network-invitations/${INVITATION}/accept`],
      ['POST', `/groups/${GROUP}/network-invitations/${INVITATION}/decline`],
      ['POST', `/groups/${GROUP}/network/leave`],
    ]);
  });

  it('refuses a Co-Organizer before anything is sent', async () => {
    requireGroupPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    expect(
      await actions.acceptNetworkInvitationAction(
        undefined,
        form({ groupId: GROUP, invitationId: INVITATION }),
      ),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('leaves only with the confirmation', async () => {
    expect(await actions.leaveNetworkAction(undefined, form({ groupId: GROUP }))).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'confirm' }],
    });
    expect(requireGroupPermission).not.toHaveBeenCalled();
  });
});
