/**
 * TASK-100b's acceptance — **cross-group visibility for members** of a network
 * event (P100b · `NET-1`, `EVT-1`; ADR-136).
 *
 * > a member of group A sees a network event of groups A+B; a member of C does
 * > not unless C is public
 *
 * Read as ADR-136 records it: the private-group rule **per participating
 * group**. C here is the network's third group, not in the event; a member of
 * C sees it once one of the event's own groups is public (PRD §12 q914).
 *
 * The real `RbacService` (grants from the RBAC suite's fake repository, the
 * P100a parent hook fed by `NetworkScopeParents`), the real `NetworkEventRules`
 * over the real `NetworkEventsProvider` and `GroupEventsProvider` (in-memory
 * stores), and the real `EventAccess` — the one place every event surface
 * asks "may this person see / change this event".
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import type { EventRow } from '../../../src/modules/event/entities/event.entity.js';
import { NetworkEventRules } from '../../../src/modules/event/network/network-event-rules.js';
import { GroupEventsProvider } from '../../../src/modules/group/group-events.provider.js';
import { NetworkScopeParents } from '../../../src/modules/group/networks/network-contributors.js';
import { NetworkEventsProvider } from '../../../src/modules/group/networks/network-events.provider.js';
import {
  FakeKeyValue,
  fakeUserRoleRepository,
  grantRow,
  type FakeGrantRow,
} from '../config/rbac/support/fakes.js';
import { FakeGroupStore, groupRow, memberRow } from './support/group-fakes.js';
import { FakeNetworkStore, NETWORK, networkRow } from './support/network-fakes.js';

const NETWORK_ADMIN = 'aaaaaaaa-3333-4000-8000-000000000001';
const ORGANIZER = 'aaaaaaaa-3333-4000-8000-000000000002';
const MEMBER_A = 'aaaaaaaa-3333-4000-8000-000000000003';
const MEMBER_B = 'aaaaaaaa-3333-4000-8000-000000000004';
const MEMBER_C = 'aaaaaaaa-3333-4000-8000-000000000005';
const OWNER_A = 'aaaaaaaa-3333-4000-8000-000000000006';
const OWNER_B = 'aaaaaaaa-3333-4000-8000-000000000007';
const STRANGER = 'aaaaaaaa-3333-4000-8000-000000000008';

const GROUP_A = 'bbbbbbbb-3333-4000-8000-00000000000a';
const GROUP_B = 'bbbbbbbb-3333-4000-8000-00000000000b';
const GROUP_C = 'bbbbbbbb-3333-4000-8000-00000000000c';
const GROUP_D = 'bbbbbbbb-3333-4000-8000-00000000000d';

/** A published network event of these groups, the first its home. */
function networkEvent(id: string, groupIds: readonly string[]): EventRow {
  return {
    id,
    type: 'network',
    status: 'published',
    groupId: groupIds[0],
    networkId: NETWORK,
    networkGroupIds: [...groupIds],
    organizerUserId: ORGANIZER,
  } as unknown as EventRow;
}

const EVENT_AB = networkEvent('eeeeeeee-3333-4000-8000-000000000001', [GROUP_A, GROUP_B]);
/** A and D, D public. */
const EVENT_AD = networkEvent('eeeeeeee-3333-4000-8000-000000000002', [GROUP_A, GROUP_D]);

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
      user_id: OWNER_A,
      role: 'group.primary_organizer',
      scope: 'group',
      scope_id: GROUP_A,
    }),
    grantRow({
      id: 'g-3',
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
  networks.seedNetwork(networkRow({ id: NETWORK, status: 'approved' }));
  new NetworkScopeParents(parents, networks as never).onModuleInit();

  const groups = new FakeGroupStore();
  for (const [id, slug, visibility] of [
    [GROUP_A, 'group-a', 'private'],
    [GROUP_B, 'group-b', 'private'],
    [GROUP_C, 'group-c', 'private'],
    [GROUP_D, 'group-d', 'public'],
  ] as const) {
    groups.seedGroup(groupRow({ id, slug, visibility }));
    networks.seedMembership(NETWORK, id, 'active');
  }
  for (const [groupId, userId] of [
    [GROUP_A, MEMBER_A],
    [GROUP_B, MEMBER_B],
    [GROUP_C, MEMBER_C],
  ] as const) {
    groups.seedMember(memberRow({ id: `m-${userId}`, groupId, userId, status: 'active' }));
  }

  const groupPort = new GroupEventsProvider(groups as never);
  const rules = new NetworkEventRules(
    rbac,
    new NetworkEventsProvider(networks as never),
    groupPort,
  );
  const access = new EventAccess(
    { isHost: async () => false, participantsFor: async () => [] } as never,
    rbac,
    groupPort,
    rules,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  return { access, rules, networks, groups };
}

let world: ReturnType<typeof build>;

beforeEach(() => {
  world = build();
});

/** Who of these may see the event. */
async function seers(event: EventRow, people: readonly (string | null)[]) {
  const answers = await Promise.all(
    people.map(async (person) => [person, await world.access.canView(person, event)] as const),
  );
  return answers.filter(([, sees]) => sees).map(([person]) => person);
}

const EVERYONE = [null, STRANGER, MEMBER_A, MEMBER_B, MEMBER_C, OWNER_A, OWNER_B, NETWORK_ADMIN];

describe('a network event of two private groups (A+B)', () => {
  it('is seen by the members of A and of B, and not by a member of C or anybody else', async () => {
    expect(await seers(EVENT_AB, EVERYONE)).toEqual([
      MEMBER_A,
      MEMBER_B,
      OWNER_A,
      OWNER_B,
      NETWORK_ADMIN,
    ]);
  });

  it('lets a participating group’s organizer see it but not change it — it is the network’s', async () => {
    expect(await world.access.canView(OWNER_A, EVENT_AB)).toBe(true);
    expect(await world.access.canEdit(OWNER_A, EVENT_AB)).toBe(false);
    expect(await world.access.canEdit(NETWORK_ADMIN, EVENT_AB)).toBe(true);
    expect(await world.access.canEdit(ORGANIZER, EVENT_AB)).toBe(true);
    expect(await world.access.canEdit(MEMBER_A, EVENT_AB)).toBe(false);
  });

  it('drops a group’s people when that group is no longer approved, keeping the other’s', async () => {
    const b = await world.groups.findById(GROUP_B);
    world.groups.seedGroup({ ...b!, status: 'suspended' });
    expect(await seers(EVENT_AB, [MEMBER_A, MEMBER_B, OWNER_B])).toEqual([MEMBER_A]);
  });

  it('is nobody’s but its organizer’s while the network is suspended, and back on reinstatement', async () => {
    const network = world.networks.networkRows.get(NETWORK)!;
    world.networks.seedNetwork({ ...network, status: 'suspended' });
    expect(await seers(EVENT_AB, EVERYONE)).toEqual([]);
    expect(await world.access.canEdit(NETWORK_ADMIN, EVENT_AB)).toBe(false);
    expect(await world.access.canView(ORGANIZER, EVENT_AB)).toBe(true);

    world.networks.seedNetwork({ ...network, status: 'approved' });
    expect(await seers(EVENT_AB, [MEMBER_A, MEMBER_C])).toEqual([MEMBER_A]);
  });
});

describe('a network event with a public group among its groups (A+D)', () => {
  it('is seen by anybody — a member of C and a signed-out visitor included', async () => {
    expect(await seers(EVENT_AD, EVERYONE)).toEqual(EVERYONE);
  });

  it('falls back to the private groups’ people when the public group is suspended', async () => {
    const d = await world.groups.findById(GROUP_D);
    world.groups.seedGroup({ ...d!, status: 'suspended' });
    expect(await seers(EVENT_AD, [null, MEMBER_C, MEMBER_A])).toEqual([MEMBER_A]);
  });
});

describe('the index and the lists agree with the page', () => {
  it('answers each event’s audience in one batch', async () => {
    const audiences = await world.rules.audiencesOf([
      EVENT_AB,
      EVENT_AD,
      { id: 'plain', groupId: GROUP_A, networkId: null, networkGroupIds: null } as never,
    ]);
    expect([...audiences]).toEqual([
      [EVENT_AB.id, 'members'],
      [EVENT_AD.id, 'everyone'],
    ]);
  });
});
