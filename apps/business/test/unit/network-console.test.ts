/**
 * The Pro Network console's broadcasts, sponsors, analytics and developer
 * sections at their seams (P100i · TASK-100i, `NET-1`, `NOT-1`, `ANA-1`,
 * `MON-2`).
 *
 * Each of these reuses a listing's or a group's write with a second owner, so
 * what is pinned here is the **routing**: an action or relay bound to a
 * network asks the key the API asks **at the network** (`permission.group.broadcast`,
 * `permission.group.analytics`, `permission.network.manage`), re-read from
 * `/me/networks`, before anything leaves the building, and calls the network's
 * route — while the same action bound to a group or a listing still asks
 * that owner's key and calls its route. A form or a link naming both owners,
 * or neither, reaches nobody.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const rawApiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const requireGroupPermission = vi.fn();
const requireNetworkPermission = vi.fn();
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
vi.mock('@/lib/server/groups', () => ({
  requireGroupPermission: (...args: unknown[]) => requireGroupPermission(...args),
}));
vi.mock('@/lib/server/networks', () => ({
  requireNetworkPermission: (...args: unknown[]) => requireNetworkPermission(...args),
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

const { sendNetworkBroadcastAction } = await import('@/actions/broadcast.actions');
const sponsors = await import('@/actions/sponsor.actions');
const developer = await import('@/actions/developer.actions');
const { GET: exportMembers } = await import('@/app/api/broadcasts/export/route');
const { GET: exportAnalytics } = await import('@/app/api/analytics/export/route');
const { membersExportHref } = await import('@/lib/broadcast-form');
const { analyticsExportHref } = await import('@/lib/analytics-view');

const NETWORK = '11111111-2222-4333-8444-555555555555';
const GROUP = '44444444-2222-4333-8444-666666666666';
const BUSINESS = '22222222-2222-4333-8444-777777777777';
const SENT = '55555555-5555-4555-8555-555555555555';
const SPONSOR = '66666666-6666-4666-8666-666666666666';
const LOGO = '77777777-7777-4777-8777-777777777777';
const APP = '88888888-8888-4888-8888-888888888888';
const CREDENTIAL = '99999999-9999-4999-8999-999999999999';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const at = (href: string): Request => new Request(new URL(href, 'https://business.jeiger.test'));

beforeEach(() => {
  apiFetch.mockReset();
  rawApiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
  requireGroupPermission.mockReset();
  requireGroupPermission.mockResolvedValue({ ok: true, token: 'token', group: {} });
  requireNetworkPermission.mockReset();
  requireNetworkPermission.mockResolvedValue({ ok: true, token: 'token', network: {} });
  requireMembership.mockReset();
  requireMembership.mockResolvedValue({ ok: true, token: 'token', membership: {} });
});

/* ------------------------------------------------------------- broadcasts */

describe('a network broadcast', () => {
  const message = {
    networkId: NETWORK,
    audience: 'members',
    title: 'Season opener',
    body: 'Every group, one evening.',
    idempotencyKey: KEY,
  };

  it('asks the broadcast permission at the form’s network, then sends its members once', async () => {
    apiFetch.mockResolvedValueOnce({
      id: SENT,
      subjectType: 'network',
      subjectId: NETWORK,
      senderUserId: ANA,
      audience: 'members',
      title: message.title,
      body: message.body,
      status: 'queued',
      tracking: { targeted: 0, notified: 0, inboxDelivered: 0, inboxRead: 0, opened: 0 },
      createdAt: '2026-10-01T10:00:00.000Z',
      completedAt: null,
    });

    await expect(sendNetworkBroadcastAction(undefined, form(message))).rejects.toThrow(
      `NEXT_REDIRECT /n/${NETWORK}/broadcasts?sent=${SENT}`,
    );
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.group.broadcast');
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/broadcasts',
        idempotencyKey: KEY,
        body: {
          subjectType: 'network',
          subjectId: NETWORK,
          audience: { kind: 'members' },
          title: message.title,
          body: message.body,
        },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/n/${NETWORK}/broadcasts`);
  });

  it('offers no picked segment, and reads no group id the browser adds', async () => {
    const picked = form({ ...message, audience: 'custom' });
    picked.append('userIds', ANA);
    const refused = await sendNetworkBroadcastAction(undefined, picked);
    expect(refused).toMatchObject({ ok: false, fieldErrors: [{ path: 'audience' }] });

    requireNetworkPermission.mockResolvedValueOnce({ ok: false, reason: 'not_an_admin' });
    const stranger = await sendNetworkBroadcastAction(
      undefined,
      form({ ...message, networkId: '', groupId: GROUP }),
    );
    expect(stranger).toMatchObject({ ok: false, code: 'forbidden' });
    expect(requireNetworkPermission).toHaveBeenLastCalledWith('', 'permission.group.broadcast');
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the member export relay for a network', () => {
  it('asks the broadcast permission at the network and names the network subject', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('user_id,display_name\n', { status: 200 }));
    const response = await exportMembers(at(membersExportHref({ type: 'network', id: NETWORK })));

    expect(response.status).toBe(200);
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.group.broadcast');
    const path = String((rawApiFetch.mock.calls[0]?.[0] as { path: string }).path);
    expect(new URL(path, 'https://api.test').searchParams.get('subjectType')).toBe('network');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="network-${NETWORK}-members.csv"`,
    );
  });

  it('answers a network it does not run, and a link naming both owners, with one 404', async () => {
    requireNetworkPermission.mockResolvedValueOnce({ ok: false, reason: 'not_an_admin' });
    expect((await exportMembers(at(`/api/broadcasts/export?networkId=${NETWORK}`))).status).toBe(
      404,
    );
    const both = await exportMembers(
      at(`/api/broadcasts/export?networkId=${NETWORK}&groupId=${GROUP}`),
    );
    expect(both.status).toBe(404);
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(rawApiFetch).not.toHaveBeenCalled();
  });
});

/* --------------------------------------------------------------- sponsors */

describe('sponsors, by owner', () => {
  const sponsor = { name: 'Riverside Coffee', logoMediaId: LOGO, url: '', description: '' };
  const saved = {
    id: SPONSOR,
    name: 'Riverside Coffee',
    logoMediaId: LOGO,
    url: null,
    description: null,
    status: 'pending',
    decisionNote: null,
  };

  it('adds a network’s at the network, under the network’s own key', async () => {
    apiFetch.mockResolvedValueOnce(saved);
    const result = await sponsors.addSponsorAction(
      undefined,
      form({ ...sponsor, networkId: NETWORK }),
    );

    expect(result).toMatchObject({ ok: true });
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.network.manage');
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/networks/${NETWORK}/sponsors`,
        body: { name: 'Riverside Coffee', logoMediaId: LOGO, url: null, description: null },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/n/${NETWORK}/sponsors`);
  });

  it('still adds a group’s at the group, under permission.group.edit', async () => {
    apiFetch.mockResolvedValueOnce(saved);
    await sponsors.addSponsorAction(undefined, form({ ...sponsor, groupId: GROUP }));
    expect(requireGroupPermission).toHaveBeenCalledWith(GROUP, 'permission.group.edit');
    expect(requireNetworkPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ path: `/groups/${GROUP}/sponsors` }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GROUP}/branding`);
  });

  it('removes and reorders a network’s on its routes', async () => {
    apiFetch.mockResolvedValue(undefined);
    await sponsors.removeSponsorAction(undefined, form({ networkId: NETWORK, sponsorId: SPONSOR }));
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/networks/${NETWORK}/sponsors/${SPONSOR}`,
      }),
    );

    const order = form({ networkId: NETWORK, sponsorId: SPONSOR, direction: 'up' });
    order.append('sponsorIds', LOGO);
    order.append('sponsorIds', SPONSOR);
    await sponsors.reorderSponsorsAction(undefined, order);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/networks/${NETWORK}/sponsors/order`,
        body: { ids: [SPONSOR, LOGO] },
      }),
    );
  });

  it('reaches nobody from a form naming both owners or neither', async () => {
    const owners: Record<string, string>[] = [{ networkId: NETWORK, groupId: GROUP }, {}];
    for (const owner of owners) {
      const result = await sponsors.addSponsorAction(undefined, form({ ...sponsor, ...owner }));
      expect(result).toMatchObject({ ok: false });
    }
    expect(requireGroupPermission).not.toHaveBeenCalled();
    expect(requireNetworkPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------- analytics */

describe('the analytics export relay for a network', () => {
  const range = { from: '2026-09-02', to: '2026-10-01' };

  it('asks the analytics permission at the network and relays its route', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('date,metric\n', { status: 200 }));
    const response = await exportAnalytics(at(analyticsExportHref('network', NETWORK, range)));

    expect(response.status).toBe(200);
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.group.analytics');
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/networks/${NETWORK}/analytics/export?from=${range.from}&to=${range.to}`,
      }),
    );
  });

  it('answers a network it does not read with the same 404 as a made-up one', async () => {
    requireNetworkPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const response = await exportAnalytics(at(analyticsExportHref('network', NETWORK, range)));
    expect(response.status).toBe(404);
    expect(rawApiFetch).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------- developer */

describe('the developer portal, by owner', () => {
  it('makes a Network Admin the payer at the network, under permission.network.manage', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      developer.becomeApiBillingMember(undefined, form({ networkId: NETWORK })),
    ).rejects.toThrow(`NEXT_REDIRECT /n/${NETWORK}/developer/billing?done=billing`);
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.network.manage');
    expect(requireMembership).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'PUT', path: `/networks/${NETWORK}/developer/billing` }),
    );
  });

  it('still asks a listing’s payer for permission.billing.manage at the business', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      developer.becomeApiBillingMember(undefined, form({ businessId: BUSINESS })),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/developer/billing?done=billing`);
    expect(requireMembership).toHaveBeenCalledWith(BUSINESS, 'permission.billing.manage');
    expect(requireNetworkPermission).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ path: `/businesses/${BUSINESS}/developer/billing` }),
    );
  });

  it('revokes a network’s key on the network’s route', async () => {
    apiFetch.mockResolvedValueOnce(undefined);
    await expect(
      developer.revokeCredential(
        undefined,
        form({ networkId: NETWORK, applicationId: APP, credentialId: CREDENTIAL, kind: 'key' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /n/${NETWORK}/developer/${APP}?done=key_revoked`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        path: `/networks/${NETWORK}/developer/applications/${APP}/keys/${CREDENTIAL}`,
      }),
    );
  });

  it('pays a network’s failed invoice under the network’s key', async () => {
    apiFetch.mockResolvedValueOnce({
      transactionId: SENT,
      status: 'requires_action',
      clientSecret: 'pi_secret',
    });
    const result = await developer.payApiInvoice(
      undefined,
      form({ networkId: NETWORK, invoiceId: APP, idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(requireNetworkPermission).toHaveBeenCalledWith(NETWORK, 'permission.network.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/networks/${NETWORK}/developer/invoices/${APP}/pay`,
        idempotencyKey: KEY,
      }),
    );
  });

  it('reaches nobody from a form naming both owners or neither', async () => {
    const owners: Record<string, string>[] = [{ networkId: NETWORK, businessId: BUSINESS }, {}];
    for (const owner of owners) {
      const result = await developer.revokeCredential(
        undefined,
        form({ ...owner, applicationId: APP, credentialId: CREDENTIAL, kind: 'key' }),
      );
      expect(result).toMatchObject({ ok: false, code: 'not_found' });
    }
    expect(requireMembership).not.toHaveBeenCalled();
    expect(requireNetworkPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
