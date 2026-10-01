/**
 * `NetworkService` and `NetworkGroupsService` (P100a · `NET-1`; ADR-135):
 * founding and the profile's rules, the admin cap and the last admin, an
 * administrator's decisions, who may read a network that is not approved, and
 * the membership state machine's refusals. The cross-group reach itself is
 * `network-visibility.test.ts`.
 */

import { AdminNetworkAdminListSchema, type RoleAssignment } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RoleGrantRejectedError } from '../../../src/modules/config/rbac/rbac.types.js';
import { NetworkGroupsService } from '../../../src/modules/group/networks/network-groups.service.js';
import { NetworkService } from '../../../src/modules/group/networks/network.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  FakeGroupStore,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  groupRow,
} from './support/group-fakes.js';
import { FakeNetworkStore, NETWORK, networkRow } from './support/network-fakes.js';

const FOUNDER = 'aaaaaaaa-2222-4000-8000-000000000001';
const STAFF = 'aaaaaaaa-2222-4000-8000-000000000002';
const STRANGER = 'aaaaaaaa-2222-4000-8000-000000000003';
const GROUP = 'bbbbbbbb-2222-4000-8000-000000000001';
const LOGO = 'cccccccc-2222-4000-8000-000000000001';
const GRANT_1 = 'dddddddd-2222-4000-8000-000000000001';
const GRANT_2 = 'dddddddd-2222-4000-8000-000000000002';

function assignment(id: string, userId: string): RoleAssignment {
  return {
    id,
    userId,
    role: 'network.admin',
    scope: 'network',
    scopeId: NETWORK,
    jobTitle: null,
    locationIds: [],
    modules: [],
    grantedBy: null,
    grantedAt: '2026-09-01T00:00:00.000Z',
  };
}

function build(
  options: {
    config?: Record<string, unknown>;
    admins?: RoleAssignment[];
    can?: boolean;
    sponsorsHeld?: boolean;
    sponsorRows?: readonly unknown[];
  } = {},
) {
  const store = new FakeNetworkStore();
  const groups = new FakeGroupStore();
  const audit = fakeAudit();
  const admins = [...(options.admins ?? [])];
  const rbac = {
    can: vi.fn(async () => options.can ?? false),
    grant: vi.fn(async (input: { userId: string }) => {
      const granted = assignment(`a-${admins.length + 1}`, input.userId);
      admins.push(granted);
      return granted;
    }),
    revoke: vi.fn(async (id: string) => {
      admins.splice(
        admins.findIndex((row) => row.id === id),
        1,
      );
    }),
    assignmentsAt: vi.fn(async () => [...admins]),
    assignmentsFor: vi.fn(async () => [...admins]),
  };
  const media = { mediaIdsFor: vi.fn(async () => [LOGO]) };
  const upgrades = { organizerHolds: vi.fn(async () => options.sponsorsHeld ?? false) };
  const sponsors = { listPublic: vi.fn(async () => options.sponsorRows ?? []) };
  const service = new NetworkService(
    fakeDataSource(),
    store as never,
    groups as never,
    fakeConfig({
      'network.admins_max': 2,
      'sponsor.url_policy': { allowedSchemes: ['https'], blockedHosts: ['blocked.test'] },
      ...options.config,
    }),
    audit as never,
    rbac as never,
    media as never,
    upgrades as never,
    sponsors as never,
  );
  const memberships = new NetworkGroupsService(
    fakeDataSource(),
    store as never,
    groups as never,
    rbac as never,
    audit as never,
  );
  return { service, memberships, store, groups, audit, rbac, admins, media, upgrades, sponsors };
}

describe('founding (`network.create`)', () => {
  it('creates a pending network, derives its URL, audits it and makes the founder its admin', async () => {
    const { service, audit, rbac } = build();
    const network = await service.create({ name: 'Hikers United' }, FOUNDER);

    expect(network).toEqual(
      expect.objectContaining({ slug: 'hikers-united', status: 'pending', groups: [] }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'network.create', entityType: 'network', before: null }),
      expect.anything(),
    );
    expect(rbac.grant).toHaveBeenCalledWith(
      { userId: FOUNDER, role: 'network.admin', scopeId: network.id },
      FOUNDER,
    );
  });

  it('refuses a chosen URL that is taken or malformed, and suffixes only a derived one', async () => {
    const { service, store } = build();
    store.seedNetwork(networkRow({ id: NETWORK, slug: 'hikers' }));

    await expect(service.create({ name: 'x', slug: 'hikers' }, FOUNDER)).rejects.toMatchObject({
      reason: 'slug_taken',
    });
    await expect(service.create({ name: 'x', slug: 'No Way!' }, FOUNDER)).rejects.toMatchObject({
      reason: 'slug_invalid',
    });
    expect((await service.create({ name: 'Hikers' }, FOUNDER)).slug).toBe('hikers-2');
  });

  it('applies the group’s length, link and domain rules', async () => {
    const { service } = build({
      config: {
        'group.name_max_length': 10,
        'group.max_social_links': 1,
        'group.allowed_domains': { schemes: ['https'], hosts: ['example.test'] },
      },
    });
    await expect(service.create({ name: 'A name far too long' }, FOUNDER)).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(
      service.create(
        {
          name: 'Hikers',
          socialLinks: [
            { label: 'a', url: 'https://example.test/a' },
            { label: 'b', url: 'https://example.test/b' },
          ],
        },
        FOUNDER,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      service.create(
        { name: 'Hikers', socialLinks: [{ label: 'a', url: 'https://evil.test/' }] },
        FOUNDER,
      ),
    ).rejects.toMatchObject({ reason: 'link_refused' });
  });

  it('checks the website against `sponsor.url_policy`', async () => {
    const { service } = build();
    await expect(
      service.create({ name: 'Hikers', websiteUrl: 'https://www.blocked.test/' }, FOUNDER),
    ).rejects.toMatchObject({ reason: 'link_refused' });
    await expect(
      service.create({ name: 'Hikers', websiteUrl: 'https://hikers.example/' }, FOUNDER),
    ).resolves.toMatchObject({ websiteUrl: 'https://hikers.example/' });
  });

  it('keeps the network when the founder grant fails, logging for a Super Admin to repair', async () => {
    const { service, rbac } = build();
    rbac.grant.mockRejectedValueOnce(new RoleGrantRejectedError('already_granted', 'dup'));
    await expect(service.create({ name: 'Hikers' }, FOUNDER)).resolves.toBeDefined();
    rbac.grant.mockRejectedValueOnce(new Error('database down'));
    await expect(service.create({ name: 'Walkers' }, FOUNDER)).resolves.toBeDefined();
  });
});

describe('the profile', () => {
  it('accepts only the network’s own photos as its logo and header', async () => {
    const { service, store } = build();
    store.seedNetwork();
    await expect(
      service.update(NETWORK, { logoMediaId: 'dddddddd-0000-4000-8000-000000000001' }, FOUNDER),
    ).rejects.toMatchObject({
      reason: 'media_not_owned',
    });
    const updated = await service.update(
      NETWORK,
      { logoMediaId: LOGO, headerMediaId: null },
      FOUNDER,
    );
    expect(updated.logoMediaId).toBe(LOGO);
  });

  it('refuses a change to a closed or rejected network', async () => {
    const { service, store } = build();
    store.seedNetwork(networkRow({ status: 'closed' }));
    await expect(service.update(NETWORK, { name: 'New' }, FOUNDER)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
  });

  it('closes once, letting every group and open invitation go', async () => {
    const { service, store } = build();
    store.seedNetwork();
    store.seedMembership(NETWORK, GROUP, 'active');
    store.seedMembership(NETWORK, 'bbbbbbbb-2222-4000-8000-000000000002', 'invited');

    await service.close(NETWORK, FOUNDER);
    expect((await store.findById(NETWORK))?.status).toBe('closed');
    expect(await store.membershipsOf(NETWORK, ['invited', 'active'])).toEqual([]);
    await expect(service.close(NETWORK, FOUNDER)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
  });
});

describe('reading', () => {
  it('shows an approved network to anyone, with only its approved active groups', async () => {
    const { service, store, groups } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP, slug: 'walkers' }));
    groups.seedGroup(
      groupRow({ id: 'bbbbbbbb-2222-4000-8000-000000000009', slug: 'gone', status: 'closed' }),
    );
    store.seedMembership(NETWORK, GROUP, 'active');
    store.seedMembership(NETWORK, 'bbbbbbbb-2222-4000-8000-000000000009', 'active');

    const network = await service.read('hikers', null);
    expect(network.groups.map((group) => group.slug)).toEqual(['walkers']);
  });

  it('carries its approved sponsors only while the founder holds `sponsors` (P100b, q917)', async () => {
    const sponsor = {
      id: 'dddddddd-2222-4000-8000-000000000001',
      scope: 'network',
      scopeId: NETWORK,
      name: 'Trail Co',
      logoMediaId: LOGO,
      url: 'https://trail.test',
      description: null,
      position: 0,
      status: 'approved',
      decisionNote: 'fine',
      createdAt: new Date('2026-09-01T00:00:00Z'),
      updatedAt: new Date('2026-09-02T00:00:00Z'),
    };
    const held = build({ sponsorsHeld: true, sponsorRows: [sponsor] });
    held.store.seedNetwork(networkRow({ ownerUserId: FOUNDER }));
    const network = await held.service.read(NETWORK, null);
    expect(held.upgrades.organizerHolds).toHaveBeenCalledWith(FOUNDER, 'sponsors');
    expect(held.sponsors.listPublic).toHaveBeenCalledWith('network', NETWORK);
    // Never the review state or the administrator's note.
    expect(network.sponsors).toEqual([
      expect.not.objectContaining({ status: expect.anything(), decisionNote: expect.anything() }),
    ]);
    expect(network.sponsors[0]).toMatchObject({ name: 'Trail Co', scope: 'network' });

    const lapsed = build({ sponsorsHeld: false, sponsorRows: [sponsor] });
    lapsed.store.seedNetwork(networkRow({ ownerUserId: FOUNDER }));
    expect((await lapsed.service.read(NETWORK, null)).sponsors).toEqual([]);
    expect(lapsed.sponsors.listPublic).not.toHaveBeenCalled();
  });

  it('hides a pending network from everybody but its admins and Enterprise staff', async () => {
    const { service, store, rbac } = build();
    store.seedNetwork(networkRow({ status: 'pending' }));

    await expect(service.read(NETWORK, null)).rejects.toMatchObject({ reason: 'not_found' });
    await expect(service.read(NETWORK, { id: STRANGER } as Principal)).rejects.toMatchObject({
      reason: 'not_found',
    });
    rbac.can.mockResolvedValue(true);
    await expect(service.read(NETWORK, { id: FOUNDER } as Principal)).resolves.toMatchObject({
      status: 'pending',
    });
  });

  it('lists the caller’s networks with the permissions their role confers there', async () => {
    const { service, store } = build({ admins: [assignment('a-1', FOUNDER)] });
    store.seedNetwork();
    store.seedMembership(NETWORK, GROUP, 'active');
    const mine = await service.mine(FOUNDER);
    expect(mine.items).toEqual([
      expect.objectContaining({ id: NETWORK, activeGroupCount: 1, roles: ['network.admin'] }),
    ]);
    expect(mine.items[0]?.permissions).toContain('permission.network.manage');
  });
});

describe('Network Admins', () => {
  it('adds up to `network.admins_max`, then refuses', async () => {
    const { service, store } = build({ admins: [assignment('a-1', FOUNDER)] });
    store.seedNetwork();
    await service.addAdmin(NETWORK, STRANGER, FOUNDER);
    await expect(service.addAdmin(NETWORK, STAFF, FOUNDER)).rejects.toMatchObject({
      reason: 'too_many_admins',
      details: { limit: 2 },
    });
  });

  it('refuses somebody who already administers it', async () => {
    const { service, store } = build({ admins: [assignment('a-1', FOUNDER)] });
    store.seedNetwork();
    await expect(service.addAdmin(NETWORK, FOUNDER, FOUNDER)).rejects.toMatchObject({
      reason: 'already_admin',
    });
  });

  it('never removes the last admin, and removes any other', async () => {
    const { service, store, rbac } = build({
      admins: [assignment('a-1', FOUNDER), assignment('a-2', STRANGER)],
    });
    store.seedNetwork();
    await service.removeAdmin(NETWORK, 'a-2', FOUNDER);
    expect(rbac.revoke).toHaveBeenCalledWith('a-2', FOUNDER, NETWORK);
    await expect(service.removeAdmin(NETWORK, 'a-1', FOUNDER)).rejects.toMatchObject({
      reason: 'last_admin',
    });
    await expect(service.removeAdmin(NETWORK, 'a-9', FOUNDER)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('answers the console its admins as ids and grants, never more, and 404s a stranger network (P100g)', async () => {
    const { service, store } = build({
      admins: [assignment(GRANT_1, FOUNDER), { ...assignment(GRANT_2, STAFF), grantedBy: FOUNDER }],
    });
    store.seedNetwork();
    const at = '2026-09-01T00:00:00.000Z';
    expect(await service.adminAdmins(NETWORK)).toEqual({
      items: [
        { assignmentId: GRANT_1, userId: FOUNDER, grantedBy: null, grantedAt: at },
        { assignmentId: GRANT_2, userId: STAFF, grantedBy: FOUNDER, grantedAt: at },
      ],
    });
    expect(AdminNetworkAdminListSchema.safeParse(await service.adminAdmins(NETWORK)).success).toBe(
      true,
    );
    await expect(service.adminAdmins('eeeeeeee-4444-4000-8000-00000000ffff')).rejects.toMatchObject(
      { reason: 'not_found' },
    );
  });

  it('derives the local organizers from each active group’s organizer grants (q908)', async () => {
    const { service, store, groups, rbac } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP, name: 'Walkers' }));
    store.seedMembership(NETWORK, GROUP, 'active');
    rbac.assignmentsAt.mockResolvedValueOnce([
      assignment('x', STRANGER),
      { ...assignment('y', STAFF), role: 'group.co_organizer', scope: 'group', scopeId: GROUP },
    ]);
    const organizers = await service.localOrganizers(NETWORK);
    expect(organizers.items).toEqual([
      { groupId: GROUP, groupName: 'Walkers', userId: STAFF, role: 'group.co_organizer' },
    ]);
  });
});

describe('an administrator’s decision', () => {
  it('approves a pending network, recording who and why, in the audit', async () => {
    const { service, store, audit } = build();
    store.seedNetwork(networkRow({ status: 'pending' }));
    const decided = await service.decide(NETWORK, 'approve', 'Looks right', STAFF);
    expect(decided).toMatchObject({
      status: 'approved',
      decidedBy: STAFF,
      decisionNote: 'Looks right',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'network.decide', actorId: STAFF }),
      expect.anything(),
    );
  });

  it('refuses every decision its source status does not allow', async () => {
    const { service, store } = build();
    store.seedNetwork(networkRow({ status: 'approved' }));
    for (const decision of ['approve', 'reject', 'reinstate'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one network, decided in order.
      await expect(service.decide(NETWORK, decision, undefined, STAFF)).rejects.toMatchObject({
        reason: 'illegal_transition',
      });
    }
    store.seedNetwork(networkRow({ status: 'closed' }));
    await expect(service.decide(NETWORK, 'reinstate', undefined, STAFF)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
  });

  it('pages the queue with each network’s active group count', async () => {
    const { service, store } = build();
    store.seedNetwork(networkRow({ status: 'pending' }));
    store.seedMembership(NETWORK, GROUP, 'active');
    const page = await service.adminList('pending', undefined, 25);
    expect(page.items).toEqual([expect.objectContaining({ id: NETWORK, activeGroupCount: 1 })]);
    await expect(service.adminList(undefined, 'garbage', 25)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });
});

describe('groups in a network', () => {
  it('invites only an approved group, into a network still gathering', async () => {
    const { memberships, store, groups } = build();
    store.seedNetwork(networkRow({ status: 'suspended' }));
    groups.seedGroup(groupRow({ id: GROUP }));
    await expect(memberships.invite(NETWORK, GROUP, FOUNDER)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
    groups.seedGroup(groupRow({ id: GROUP, status: 'pending' }));
    store.seedNetwork(networkRow({ status: 'approved' }));
    await expect(memberships.invite(NETWORK, GROUP, FOUNDER)).rejects.toMatchObject({
      reason: 'group_not_joinable',
    });
    await expect(
      memberships.invite(NETWORK, 'bbbbbbbb-2222-4000-8000-00000000000f', FOUNDER),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses a second invitation, and an answer to an answered one', async () => {
    const { memberships, store, groups } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP }));
    const invitation = await memberships.invite(NETWORK, GROUP, FOUNDER);
    await expect(memberships.invite(NETWORK, GROUP, FOUNDER)).rejects.toMatchObject({
      reason: 'already_invited',
    });
    await memberships.decline(GROUP, invitation.id, STRANGER);
    await expect(memberships.accept(GROUP, invitation.id, STRANGER)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
  });

  it('scopes an invitation to its group: another group’s id is not found', async () => {
    const { memberships, store, groups } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP }));
    const invitation = await memberships.invite(NETWORK, GROUP, FOUNDER);
    await expect(
      memberships.accept('bbbbbbbb-2222-4000-8000-000000000002', invitation.id, STRANGER),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('turns the one-network index’s violation into the same refusal', async () => {
    const { memberships, store, groups } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP }));
    const invitation = await memberships.invite(NETWORK, GROUP, FOUNDER);
    // Another network took the group between the check and the write.
    vi.spyOn(store, 'activeMembershipOfGroup').mockResolvedValue(undefined);
    store.seedNetwork(networkRow({ id: 'eeeeeeee-0000-4000-8000-000000000003', slug: 'x' }));
    store.seedMembership('eeeeeeee-0000-4000-8000-000000000003', GROUP, 'active');
    await expect(memberships.accept(GROUP, invitation.id, STRANGER)).rejects.toMatchObject({
      reason: 'in_other_network',
    });
  });

  it('lists a network’s groups and a group’s invitations', async () => {
    const { memberships, store, groups } = build();
    store.seedNetwork();
    groups.seedGroup(groupRow({ id: GROUP, name: 'Walkers' }));
    await memberships.invite(NETWORK, GROUP, FOUNDER);
    expect((await memberships.forNetwork(NETWORK)).items).toEqual([
      expect.objectContaining({ groupName: 'Walkers', status: 'invited', joinedAt: null }),
    ]);
    expect((await memberships.invitationsFor(GROUP)).items).toEqual([
      expect.objectContaining({ networkName: 'Hikers United', status: 'invited' }),
    ]);
  });

  it('answers the network a group is in now, and none otherwise (P100f)', async () => {
    const { memberships, store } = build();
    expect(await memberships.networkOf(GROUP)).toEqual({ membership: null });

    store.seedNetwork();
    store.seedMembership(NETWORK, GROUP, 'invited');
    expect(await memberships.networkOf(GROUP)).toEqual({ membership: null });

    store.seedNetwork(networkRow({ id: 'eeeeeeee-0000-4000-8000-000000000004', slug: 'y' }));
    store.seedMembership('eeeeeeee-0000-4000-8000-000000000004', GROUP, 'active');
    expect(await memberships.networkOf(GROUP)).toEqual({
      membership: expect.objectContaining({
        networkId: 'eeeeeeee-0000-4000-8000-000000000004',
        networkSlug: 'y',
        groupId: GROUP,
        status: 'active',
      }),
    });
  });

  it('refuses to leave a network the group is not in', async () => {
    const { memberships } = build();
    await expect(memberships.leave(GROUP, STRANGER)).rejects.toMatchObject({ reason: 'not_found' });
  });
});
