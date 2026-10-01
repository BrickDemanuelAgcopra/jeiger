/**
 * TASK-100c acceptance — who may read a Pro Network's analytics and export its
 * members (`NET-1`, `ANA-1`; PRD §12 q692).
 *
 * The real `RbacService` (fake grants, P100a's parent hook fed by the real
 * `NetworkScopeParents`), the real `BroadcastService.export` over the real
 * `BroadcastAudienceRegistry` and `NetworkBroadcastAudience`: a Network Admin
 * reads and exports their own network and nothing else; a member group's
 * organizer holds the verbs at their group, which never reaches up to the
 * network; a member holds nothing. The export names no address and makes a
 * spreadsheet formula inert.
 */

import { PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it, vi } from 'vitest';

import { NetworkAnalyticsController } from '../../../src/modules/analytics/analytics.controller.js';
import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import {
  PERMISSION_SCOPE_KEY,
  PERMISSIONS_KEY,
} from '../../../src/modules/config/rbac/roles.guard.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { NetworkBroadcastAudience } from '../../../src/modules/group/networks/network-broadcast-audience.js';
import { NetworkScopeParents } from '../../../src/modules/group/networks/network-contributors.js';
import type { NetworkStore } from '../../../src/modules/group/networks/network.store.js';
import { BroadcastAudienceRegistry } from '../../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import { BroadcastRejectedError } from '../../../src/modules/notification/broadcasts/broadcast-errors.js';
import { BroadcastService } from '../../../src/modules/notification/broadcasts/broadcast.service.js';
import type { BroadcastStore } from '../../../src/modules/notification/broadcasts/broadcast.store.js';
import { FakeKeyValue, fakeUserRoleRepository, grantRow } from '../config/rbac/support/fakes.js';
import { FakeNetworkStore, NETWORK, OTHER_NETWORK, networkRow } from './support/network-fakes.js';

const NETWORK_ADMIN = 'aaaaaaaa-2222-4000-8000-000000000001';
const OTHER_NETWORK_ADMIN = 'aaaaaaaa-2222-4000-8000-000000000002';
const OWNER_A = 'aaaaaaaa-2222-4000-8000-000000000003';
const MEMBER_A = 'aaaaaaaa-2222-4000-8000-000000000004';
const MEMBER_B = 'aaaaaaaa-2222-4000-8000-000000000005';

const GROUP_A = 'bbbbbbbb-2222-4000-8000-00000000000a';
const GROUP_B = 'bbbbbbbb-2222-4000-8000-00000000000b';

const ANALYTICS = 'permission.group.analytics';
const JOINED = new Date('2026-09-01T10:00:00.000Z');

/** The distinct audience reads `NetworkStore` answers in SQL, held in memory. */
class AudienceNetworkStore extends FakeNetworkStore {
  readonly audience = new Map<string, { userId: string; groupCount: number }[]>();

  async audienceCount(networkId: string): Promise<number> {
    return (this.audience.get(networkId) ?? []).length;
  }

  async audiencePage(networkId: string, after: string | null, limit: number): Promise<string[]> {
    return (this.audience.get(networkId) ?? [])
      .map((row) => row.userId)
      .toSorted()
      .filter((userId) => after === null || userId > after)
      .slice(0, limit);
  }

  async audienceAmong(networkId: string, userIds: readonly string[]) {
    return (this.audience.get(networkId) ?? [])
      .filter((row) => userIds.includes(row.userId))
      .map((row) => ({ userId: row.userId, groupCount: row.groupCount, joinedAt: JOINED }));
  }
}

function build(status: 'approved' | 'pending' | 'suspended' = 'approved') {
  const { repository } = fakeUserRoleRepository([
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
  ]);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );

  const store = new AudienceNetworkStore();
  store.seedNetwork(networkRow({ id: NETWORK, status }));
  store.seedNetwork(networkRow({ id: OTHER_NETWORK, slug: 'other', status: 'approved' }));
  store.seedMembership(NETWORK, GROUP_A);
  store.seedMembership(NETWORK, GROUP_B);
  // MEMBER_A is in both groups and is one row; the name is a spreadsheet formula.
  store.audience.set(NETWORK, [
    { userId: MEMBER_A, groupCount: 2 },
    { userId: MEMBER_B, groupCount: 1 },
  ]);
  store.audience.set(OTHER_NETWORK, [{ userId: OWNER_A, groupCount: 1 }]);
  new NetworkScopeParents(parents, store as never).onModuleInit();

  const registry = new BroadcastAudienceRegistry();
  new NetworkBroadcastAudience(registry, store as unknown as NetworkStore, rbac).onModuleInit();
  const broadcasts = new BroadcastService(
    {} as unknown as BroadcastStore,
    registry,
    { isOn: vi.fn(async () => true) } as never,
    {} as never,
    {} as never,
    {} as never,
    {
      displayNamesOf: vi.fn(
        async (ids: readonly string[]) =>
          new Map(
            ids.map((id) => [id, id === MEMBER_A ? '=HYPERLINK("http://x","Ada")' : 'Bo, "B"']),
          ),
      ),
    },
  );
  return { rbac, broadcasts };
}

const actor = (userId: string) => ({ userId, entitlement: { country: 'GB' } });

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BroadcastRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

function metadata(key: string, handler: 'dashboard' | 'export'): unknown {
  const prototype = NetworkAnalyticsController.prototype as unknown as Record<string, object>;
  return Reflect.getMetadata(key, prototype[handler] as object);
}

describe('a Pro Network’s analytics routes', () => {
  it('ask the group analytics verb at the path’s network, and the plan for the export only', () => {
    expect(Reflect.getMetadata(PATH_METADATA, NetworkAnalyticsController)).toBe(
      'networks/:networkId/analytics',
    );
    for (const handler of ['dashboard', 'export'] as const) {
      expect(metadata(PERMISSIONS_KEY, handler), handler).toEqual([ANALYTICS]);
      expect(metadata(PERMISSION_SCOPE_KEY, handler), handler).toBe('networkId');
    }
    expect(metadata(REQUIRES_KEY, 'export')).toBe('analytics.pro');
    expect(metadata(REQUIRES_KEY, 'dashboard')).toBeUndefined();
  });

  it('read the `network` dashboard for the path’s network, never one the query names', async () => {
    const read = {
      dashboard: vi.fn(async () => ({ dashboard: 'network' })),
      csv: vi.fn(async () => 'date\r\n'),
    };
    const controller = new NetworkAnalyticsController(read as never);
    await controller.dashboard({ networkId: NETWORK }, { from: '2026-09-01' });
    expect(read.dashboard).toHaveBeenCalledWith('network', NETWORK, { from: '2026-09-01' });
    await controller.export({ networkId: NETWORK }, {});
    expect(read.csv).toHaveBeenCalledWith('network', NETWORK, {});
  });

  it('open to the network’s admin, and to nobody it does not reach', async () => {
    const { rbac } = build();
    expect(await rbac.can(NETWORK_ADMIN, ANALYTICS, NETWORK)).toBe(true);
    expect(await rbac.can(OTHER_NETWORK_ADMIN, ANALYTICS, NETWORK)).toBe(false);
    expect(await rbac.can(NETWORK_ADMIN, ANALYTICS, OTHER_NETWORK)).toBe(false);
    // A member group's organizer reads the group, and the grant never reaches up.
    expect(await rbac.can(OWNER_A, ANALYTICS, GROUP_A)).toBe(true);
    expect(await rbac.can(OWNER_A, ANALYTICS, NETWORK)).toBe(false);
    expect(await rbac.can(MEMBER_A, ANALYTICS, NETWORK)).toBe(false);
  });
});

describe('a Pro Network’s member export', () => {
  it('lists each person once, with no address, every cell inert', async () => {
    const { broadcasts } = build();
    const file = await broadcasts.export(actor(NETWORK_ADMIN), 'network', NETWORK, 'members');
    expect(file.filename).toBe(`network-${NETWORK}-members.csv`);
    const lines = file.csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('"user_id","display_name","group_count","joined_at"');
    expect(lines).toHaveLength(3);
    expect(lines.filter((line) => line.includes(MEMBER_A))).toHaveLength(1);
    expect(file.csv).not.toMatch(/email|phone|@/iu);
    // A leading `=` is neutralised, and quotes inside a cell are doubled.
    expect(file.csv).toContain(`"'=HYPERLINK(""http://x"",""Ada"")"`);
    expect(file.csv).toContain('"Bo, ""B"""');
    expect(file.csv).toContain(`"${MEMBER_A}","'=HYPERLINK(""http://x"",""Ada"")","2"`);
    expect(file.csv).not.toContain(OWNER_A);
  });

  it('refuses another network’s admin, a member group’s organizer and a member', async () => {
    const { broadcasts } = build();
    for (const userId of [OTHER_NETWORK_ADMIN, OWNER_A, MEMBER_A]) {
      expect(
        // oxlint-disable-next-line no-await-in-loop -- one refusal per person, each named
        await reason(broadcasts.export(actor(userId), 'network', NETWORK, 'members')),
        userId,
      ).toBe('not_permitted');
    }
    expect(
      await reason(broadcasts.export(actor(NETWORK_ADMIN), 'network', OTHER_NETWORK, 'members')),
    ).toBe('not_permitted');
  });

  it('exports nothing from a network that is not approved', async () => {
    for (const status of ['pending', 'suspended'] as const) {
      const { broadcasts } = build(status);
      expect(
        // oxlint-disable-next-line no-await-in-loop -- one network state at a time
        await reason(broadcasts.export(actor(NETWORK_ADMIN), 'network', NETWORK, 'members')),
        status,
      ).toBe('not_found');
    }
  });

  it('has no event audiences to export', async () => {
    const { broadcasts } = build();
    expect(await reason(broadcasts.export(actor(NETWORK_ADMIN), 'network', NETWORK, 'going'))).toBe(
      'bad_audience',
    );
  });
});
