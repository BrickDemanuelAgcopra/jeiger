/**
 * The network half's registrations and its error mapping (P100a · `NET-1`):
 * the media owner (`network`), the data-rights contributor, the scope-parent
 * registration and `translateNetworkError`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import {
  NetworkDataRightsContributor,
  NetworkMediaOwnerContributor,
  NetworkScopeParents,
} from '../../../src/modules/group/networks/network-contributors.js';
import {
  NetworkRejectedError,
  translateNetworkError,
} from '../../../src/modules/group/networks/network.errors.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { fakeDataSource } from './support/group-fakes.js';
import { FakeNetworkStore, NETWORK, networkRow } from './support/network-fakes.js';

const ADMIN = { id: 'aaaaaaaa-3333-4000-8000-000000000001' } as Principal;
const GROUP = 'bbbbbbbb-3333-4000-8000-000000000001';

function build(may: boolean) {
  const store = new FakeNetworkStore();
  const rbac = { can: vi.fn(async () => may) };
  const registry = { register: vi.fn() };
  const contributor = new NetworkMediaOwnerContributor(
    registry as never,
    rbac as never,
    store as never,
  );
  contributor.onModuleInit();
  return { store, rbac, registry, contributor };
}

describe('NetworkMediaOwnerContributor', () => {
  it('claims `network`, and lets its admins manage a live network’s photos', async () => {
    const { store, rbac, registry, contributor } = build(true);
    expect(registry.register).toHaveBeenCalledWith(contributor);
    store.seedNetwork(networkRow({ status: 'pending' }));
    expect(await contributor.canManage(ADMIN, NETWORK)).toBe(true);
    expect(rbac.can).toHaveBeenCalledWith(ADMIN.id, 'permission.network.manage', NETWORK);
  });

  it('refuses a closed or unknown network, and a non-admin', async () => {
    const { store, contributor } = build(true);
    expect(await contributor.canManage(ADMIN, NETWORK)).toBe(false);
    store.seedNetwork(networkRow({ status: 'closed' }));
    expect(await contributor.canManage(ADMIN, NETWORK)).toBe(false);
    const refused = build(false);
    refused.store.seedNetwork();
    expect(await refused.contributor.canManage(ADMIN, NETWORK)).toBe(false);
  });

  it('shows an approved network’s photos to anyone, and a pending one’s to its admins only', async () => {
    const { store, contributor } = build(false);
    store.seedNetwork();
    expect(await contributor.isVisible(null, NETWORK)).toBe(true);
    store.seedNetwork(networkRow({ status: 'pending' }));
    expect(await contributor.isVisible(null, NETWORK)).toBe(false);
    expect(await contributor.isVisible(ADMIN, NETWORK)).toBe(false);
    expect(
      await build(true).contributor.isVisible(ADMIN, 'eeeeeeee-9999-4000-8000-000000000001'),
    ).toBe(false);
  });
});

describe('NetworkDataRightsContributor', () => {
  it('retains the networks an account founded and forgets the account on them', async () => {
    const store = new FakeNetworkStore();
    store.seedNetwork(networkRow({ ownerUserId: ADMIN.id, createdBy: ADMIN.id }));
    const registry = { register: vi.fn() };
    new NetworkDataRightsContributor(
      fakeDataSource(),
      store as never,
      registry as never,
    ).onModuleInit();
    const registered = registry.register.mock.calls[0]?.[0] as
      | {
          name: string;
          erase: (userId: string) => Promise<unknown>;
          exportFor: (userId: string) => Promise<unknown>;
        }
      | undefined;
    if (registered === undefined) throw new Error('nothing registered');
    const { erase, exportFor, name } = registered;

    expect(name).toBe('network');
    expect(await exportFor(ADMIN.id)).toEqual({
      founded: [expect.objectContaining({ networkId: NETWORK, slug: 'hikers' })],
    });
    expect(await erase(ADMIN.id)).toEqual({ removed: {}, retained: { networks: 1 } });
    expect((await store.findById(NETWORK))?.ownerUserId).toBeNull();
    // Idempotent: nothing names the account any more.
    expect(await erase(ADMIN.id)).toEqual({ removed: {}, retained: { networks: 0 } });
  });
});

describe('NetworkScopeParents', () => {
  it('registers the approved networks a group is active in as its parents', async () => {
    const store = new FakeNetworkStore();
    store.seedNetwork();
    store.seedMembership(NETWORK, GROUP, 'active');
    const registry = new RbacScopeParentRegistry();
    new NetworkScopeParents(registry, store as never).onModuleInit();
    expect(registry.registeredNames()).toEqual(['network']);
    expect(await registry.parentsOf(GROUP)).toEqual([NETWORK]);
    expect(await registry.parentsOf('bbbbbbbb-3333-4000-8000-000000000009')).toEqual([]);
  });

  it('replaces a contributor registered twice, and throws when one throws', async () => {
    const registry = new RbacScopeParentRegistry();
    registry.register({ name: 'x', parentsOf: async () => ['a'] });
    registry.register({ name: 'x', parentsOf: async () => ['b', 'b'] });
    expect(await registry.parentsOf('s')).toEqual(['b']);
    registry.register({
      name: 'y',
      parentsOf: async () => {
        throw new Error('down');
      },
    });
    await expect(registry.parentsOf('s')).rejects.toThrow('down');
  });
});

const refusal = async (reason: ConstructorParameters<typeof NetworkRejectedError>[0]) =>
  translateNetworkError(async () => {
    throw new NetworkRejectedError(reason, 'no', { limit: 2 });
  });

describe('translateNetworkError', () => {
  it('maps each reason to its status, carrying the details', async () => {
    await expect(refusal('not_found')).rejects.toBeInstanceOf(NotFoundException);
    await expect(refusal('too_many_admins')).rejects.toBeInstanceOf(ConflictException);
    await expect(refusal('in_other_network')).rejects.toBeInstanceOf(ConflictException);
    await expect(refusal('not_group_owner')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refusal('link_refused')).rejects.toBeInstanceOf(BadRequestException);
    const conflict = await refusal('too_many_admins').catch((error: ConflictException) => error);
    expect(conflict.getResponse()).toMatchObject({ reason: 'too_many_admins', limit: 2 });
  });

  it('passes anything else through, and a success unchanged', async () => {
    await expect(translateNetworkError(async () => 7)).resolves.toBe(7);
    await expect(
      translateNetworkError(async () => {
        throw new Error('other');
      }),
    ).rejects.toThrow('other');
  });
});
