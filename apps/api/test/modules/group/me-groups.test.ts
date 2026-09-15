/**
 * `GET /me/groups` — the organizer console's source (P51 · `GRP-3`).
 *
 * The three decisions it makes that nothing else makes for it: permissions are
 * resolved **at each group** rather than flattened; an unscoped internal grant
 * is not "every group"; and a deleted group, or a grant outliving its group, is
 * not a console entry.
 */

import { describe, expect, it } from 'vitest';
import type { RoleGrant } from '@jeiger/contracts';

import { MeGroupsController } from '../../../src/modules/group/me-groups.controller.js';
import { FakeGroupStore, GROUP, groupRow, OTHER_GROUP } from './support/group-fakes.js';

const USER = 'aaaaaaaa-0000-4000-8000-00000000000a';

const build = (store: FakeGroupStore, grants: readonly RoleGrant[]) =>
  new MeGroupsController({ grantsOf: async () => grants } as never, store as never);

describe('GET /me/groups', () => {
  it('resolves permissions at each group, not across them', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: GROUP, name: 'Bakers' }));
    store.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'anglers', name: 'Anglers' }));

    const { items } = await build(store, [
      { role: 'group.primary_organizer', scopeId: GROUP },
      { role: 'group.event_host', scopeId: OTHER_GROUP },
    ]).mine({ id: USER } as never);

    // Alphabetical, which is how a picker is read.
    expect(items.map((item) => item.name)).toEqual(['Anglers', 'Bakers']);
    const [anglers, bakers] = items;
    expect(bakers?.permissions).toContain('permission.membership.manage');
    expect(anglers?.permissions).toEqual(['permission.event.host']);
    expect(anglers?.roles).toEqual(['group.event_host']);
  });

  it('never reads an unscoped internal grant, or a business grant, as a group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();

    const { items } = await build(store, [
      { role: 'super_admin', scopeId: null },
      { role: 'business.owner', scopeId: GROUP },
    ]).mine({ id: USER } as never);

    expect(items).toEqual([]);
  });

  it('leaves out a deleted group and a grant whose group is gone', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'deleted' }));

    const { items } = await build(store, [
      { role: 'group.co_organizer', scopeId: GROUP },
      { role: 'group.co_organizer', scopeId: OTHER_GROUP },
    ]).mine({ id: USER } as never);

    expect(items).toEqual([]);
  });

  it('keeps a pending group, which is the one an organizer is waiting on', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));

    const { items } = await build(store, [
      { role: 'group.primary_organizer', scopeId: GROUP },
    ]).mine({ id: USER } as never);

    expect(items[0]?.status).toBe('pending');
  });
});
