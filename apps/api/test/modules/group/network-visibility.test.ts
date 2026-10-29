/**
 * TASK-100a's acceptance — **cross-group visibility** (P100a · `NET-1`;
 * ADR-135).
 *
 * The real `RbacService` (grants from the RBAC suite's fake repository) with
 * the real `RbacScopeParentRegistry`, fed by `NetworkScopeParents` over an
 * in-memory network store; the real `NetworkGroupsService` and
 * `NetworkService.decide` moving the network and its groups; and the real
 * surfaces that ask "may this person run / see this group or event" —
 * `GroupViewerService.relationOf`, `GroupMediaOwnerContributor` and
 * `EventAccess` — **none of which was edited** for networks. That last fact is
 * the design (ADR-135 §1): a network grant reaches a group through the one
 * question every surface already asks.
 */

import type { GroupHiddenSection } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import type { EventRow } from '../../../src/modules/event/entities/event.entity.js';
import { GroupViewerService } from '../../../src/modules/group/group-viewer.service.js';
import { GroupMediaOwnerContributor } from '../../../src/modules/group/media/group-media-owner.contributor.js';
import { NetworkScopeParents } from '../../../src/modules/group/networks/network-contributors.js';
import { NetworkGroupsService } from '../../../src/modules/group/networks/network-groups.service.js';
import { NetworkRejectedError } from '../../../src/modules/group/networks/network.errors.js';
import { NetworkService } from '../../../src/modules/group/networks/network.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  FakeKeyValue,
  fakeUserRoleRepository,
  grantRow,
  type FakeGrantRow,
} from '../config/rbac/support/fakes.js';
import {
  FakeGroupStore,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  groupRow,
  memberRow,
} from './support/group-fakes.js';
import { FakeNetworkStore, NETWORK, OTHER_NETWORK, networkRow } from './support/network-fakes.js';

const NETWORK_ADMIN = 'aaaaaaaa-1111-4000-8000-000000000001';
const OTHER_NETWORK_ADMIN = 'aaaaaaaa-1111-4000-8000-000000000002';
const OWNER_A = 'aaaaaaaa-1111-4000-8000-000000000003';
const OWNER_B = 'aaaaaaaa-1111-4000-8000-000000000004';
const MEMBER_A = 'aaaaaaaa-1111-4000-8000-000000000005';
const STAFF = 'aaaaaaaa-1111-4000-8000-000000000006';

const GROUP_A = 'bbbbbbbb-1111-4000-8000-00000000000a';
const GROUP_B = 'bbbbbbbb-1111-4000-8000-00000000000b';
const GROUP_OUT = 'bbbbbbbb-1111-4000-8000-00000000000c';

/** A private group that keeps its albums to members, §10's fifth hide option. */
const HIDDEN: GroupHiddenSection[] = ['albums'];

const principal = (id: string) => ({ id }) as Principal;

/** A published group-only event, organized by its own group's Primary Organizer. */
function eventIn(groupId: string, id: string, organizerUserId: string): EventRow {
  return {
    id,
    type: 'standard',
    status: 'published',
    groupId,
    organizerUserId,
  } as unknown as EventRow;
}

function build() {
  const grants: FakeGrantRow[] = [
    grantRow({
      id: 'g-1',
      user_id: NETWORK_ADMIN,
      role: 'network.admin',
      scope: 'network',
      scope_id: NETWORK,
    }),
    grantRow({
      id: 'g-2',
      user_id: OTHER_NETWORK_ADMIN,
      role: 'network.admin',
      scope: 'network',
      scope_id: OTHER_NETWORK,
    }),
    grantRow({
      id: 'g-3',
      user_id: OWNER_A,
      role: 'group.primary_organizer',
      scope: 'group',
      scope_id: GROUP_A,
    }),
    grantRow({
      id: 'g-4',
      user_id: OWNER_B,
      role: 'group.primary_organizer',
      scope: 'group',
      scope_id: GROUP_B,
    }),
  ];
  const { repository } = fakeUserRoleRepository(grants);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );

  const networks = new FakeNetworkStore();
  networks.seedNetwork(networkRow({ id: NETWORK, status: 'pending' }));
  networks.seedNetwork(networkRow({ id: OTHER_NETWORK, slug: 'other', status: 'approved' }));
  new NetworkScopeParents(parents, networks as never).onModuleInit();

  const groups = new FakeGroupStore();
  for (const [id, slug, owner] of [
    [GROUP_A, 'group-a', OWNER_A],
    [GROUP_B, 'group-b', OWNER_B],
    [GROUP_OUT, 'group-out', OWNER_B],
  ] as const) {
    groups.seedGroup(
      groupRow({
        id,
        slug,
        visibility: 'private',
        hiddenSections: HIDDEN,
        primaryOrganizerId: owner,
      }),
    );
  }
  groups.seedMember(memberRow({ id: 'm-a', groupId: GROUP_A, userId: MEMBER_A, status: 'active' }));

  const memberships = new NetworkGroupsService(
    fakeDataSource(),
    networks as never,
    groups as never,
    rbac,
    fakeAudit() as never,
  );
  const decisions = new NetworkService(
    fakeDataSource(),
    networks as never,
    groups as never,
    fakeConfig(),
    fakeAudit() as never,
    rbac,
    { mediaIdsFor: vi.fn(async () => []) } as never,
    { organizerHolds: vi.fn(async () => false) } as never,
    { listPublic: vi.fn(async () => []) } as never,
  );

  const viewer = new GroupViewerService({} as never, groups as never, rbac);
  const media = new GroupMediaOwnerContributor(
    { register: vi.fn() } as never,
    rbac,
    groups as never,
  );
  const events = new Map<string, EventRow>([
    ['e-a', eventIn(GROUP_A, 'e-a', OWNER_A)],
    ['e-b', eventIn(GROUP_B, 'e-b', OWNER_B)],
    ['e-out', eventIn(GROUP_OUT, 'e-out', OWNER_B)],
  ]);
  const access = new EventAccess(
    {
      findById: async (id: string) => events.get(id),
      isHost: async () => false,
      participantsFor: async () => [],
    } as never,
    rbac,
    {
      contextFor: async (groupId: string) => {
        const row = await groups.findById(groupId);
        return row === undefined
          ? undefined
          : { status: row.status, visibility: row.visibility, name: row.name, slug: row.slug };
      },
      isActiveMember: async (groupId: string, userId: string) =>
        (await groups.member(groupId, userId))?.status === 'active',
    } as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );

  /** Bring A and B into the network the way people would, and approve it. */
  async function joinAndApprove(): Promise<void> {
    const a = await memberships.invite(NETWORK, GROUP_A, NETWORK_ADMIN);
    const b = await memberships.invite(NETWORK, GROUP_B, NETWORK_ADMIN);
    await memberships.accept(GROUP_A, a.id, OWNER_A);
    await memberships.accept(GROUP_B, b.id, OWNER_B);
    await decisions.decide(NETWORK, 'approve', undefined, STAFF);
  }

  /** Every "may run" and "may see" answer for one person at one group. */
  async function reachOf(userId: string, groupId: string, eventId: string) {
    const event = events.get(eventId) as EventRow;
    return {
      relation: await viewer.relationOf(principal(userId), groupId),
      editGroup: await rbac.can(userId, 'permission.group.edit', groupId),
      manageMedia: await media.canManage(principal(userId), groupId),
      seeAlbums: await media.isVisible(principal(userId), groupId),
      editEvent: await access.canEdit(userId, event),
      seeEvent: await access.canView(userId, event),
    };
  }

  const NONE = {
    relation: 'outsider',
    editGroup: false,
    manageMedia: false,
    seeAlbums: false,
    editEvent: false,
    seeEvent: false,
  };
  const ALL = {
    relation: 'organizer',
    editGroup: true,
    manageMedia: true,
    seeAlbums: true,
    editEvent: true,
    seeEvent: true,
  };

  return { rbac, networks, memberships, decisions, joinAndApprove, reachOf, NONE, ALL };
}

let world: ReturnType<typeof build>;
beforeEach(() => {
  world = build();
});

describe('a Network Admin at the network’s private groups', () => {
  it('reaches nothing before the groups join', async () => {
    await world.decisions.decide(NETWORK, 'approve', undefined, STAFF);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
  });

  it('reaches every group once they joined and the network is approved', async () => {
    await world.joinAndApprove();
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.ALL);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_B, 'e-b')).toEqual(world.ALL);
  });

  it('reaches nothing while the network is still pending', async () => {
    const a = await world.memberships.invite(NETWORK, GROUP_A, NETWORK_ADMIN);
    await world.memberships.accept(GROUP_A, a.id, OWNER_A);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
  });

  it('never reaches a group outside the network', async () => {
    await world.joinAndApprove();
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_OUT, 'e-out')).toEqual(world.NONE);
  });

  it('reaches nothing while an invitation is unanswered', async () => {
    await world.memberships.invite(NETWORK, GROUP_A, NETWORK_ADMIN);
    await world.decisions.decide(NETWORK, 'approve', undefined, STAFF);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
  });

  it('loses the reach when the group leaves, and when the network removes it', async () => {
    await world.joinAndApprove();
    await world.memberships.leave(GROUP_A, OWNER_A);
    await world.memberships.remove(NETWORK, GROUP_B, NETWORK_ADMIN);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_B, 'e-b')).toEqual(world.NONE);
  });

  it('loses it while suspended and gets it back when reinstated — no grant touched', async () => {
    await world.joinAndApprove();
    await world.decisions.decide(NETWORK, 'suspend', 'Spam', STAFF);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
    await world.decisions.decide(NETWORK, 'reinstate', undefined, STAFF);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.ALL);
  });

  it('loses it when the network closes', async () => {
    await world.joinAndApprove();
    await world.decisions.close(NETWORK, NETWORK_ADMIN);
    expect(await world.reachOf(NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
  });

  it('is never the Primary Organizer: it cannot accept for a group, transfer it or assign roles', async () => {
    await world.joinAndApprove();
    expect(await world.rbac.can(NETWORK_ADMIN, 'permission.group.transfer', GROUP_A)).toBe(false);
    expect(await world.rbac.can(NETWORK_ADMIN, 'permission.group.roles', GROUP_A)).toBe(false);
  });
});

describe('everybody else', () => {
  it('another network’s admin reaches none of this network’s groups', async () => {
    await world.joinAndApprove();
    expect(await world.reachOf(OTHER_NETWORK_ADMIN, GROUP_A, 'e-a')).toEqual(world.NONE);
  });

  it('a member of group A sees A’s private sections, and nothing of B through the network', async () => {
    await world.joinAndApprove();
    expect(await world.reachOf(MEMBER_A, GROUP_A, 'e-a')).toEqual({
      ...world.NONE,
      relation: 'member',
      seeAlbums: true,
      seeEvent: true,
    });
    expect(await world.reachOf(MEMBER_A, GROUP_B, 'e-b')).toEqual(world.NONE);
  });

  it('group A’s Primary Organizer gains nothing at group B by sharing a network', async () => {
    await world.joinAndApprove();
    expect(await world.reachOf(OWNER_A, GROUP_B, 'e-b')).toEqual(world.NONE);
  });
});

describe('who says yes (q907)', () => {
  it('a network admin cannot accept its own invitation on a group’s behalf — only the Primary Organizer can', async () => {
    const invitation = await world.memberships.invite(NETWORK, GROUP_A, NETWORK_ADMIN);
    expect(invitation.status).toBe('invited');
    // The route asks `permission.group.transfer` at the group; the admin does not hold it.
    expect(await world.rbac.can(NETWORK_ADMIN, 'permission.group.transfer', GROUP_A)).toBe(false);
    expect(await world.rbac.can(OWNER_A, 'permission.group.transfer', GROUP_A)).toBe(true);
  });

  it('an invitation from the group’s own Primary Organizer joins at once', async () => {
    const membership = await world.memberships.invite(NETWORK, GROUP_A, OWNER_A);
    expect(membership.status).toBe('active');
  });

  it('a group is in one network at a time (q906)', async () => {
    await world.joinAndApprove();
    await expect(
      world.memberships.invite(OTHER_NETWORK, GROUP_A, OTHER_NETWORK_ADMIN),
    ).rejects.toEqual(expect.objectContaining({ reason: 'in_other_network' }));
    expect(NetworkRejectedError).toBeDefined();
  });
});
