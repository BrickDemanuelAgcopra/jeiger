/**
 * The Pro Networks controllers hand each request to the right service method
 * with the caller's id, and translate a refusal (P100a · `NET-1`). The gates
 * themselves are the `@Requires` sweep's and `admin-routes.e2e`'s.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminNetworksController } from '../../../src/modules/group/networks/admin-networks.controller.js';
import { NetworkRejectedError } from '../../../src/modules/group/networks/network.errors.js';
import {
  GroupNetworkController,
  MeNetworksController,
  NetworksController,
} from '../../../src/modules/group/networks/networks.controller.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const ME = { id: 'aaaaaaaa-4444-4000-8000-000000000001' } as Principal;
const NETWORK = 'eeeeeeee-4444-4000-8000-000000000001';
const GROUP = 'bbbbbbbb-4444-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-4444-4000-8000-000000000002';

function services() {
  const networks = {
    create: vi.fn(async () => 'created'),
    read: vi.fn(async () => 'read'),
    update: vi.fn(async () => 'updated'),
    close: vi.fn(async () => undefined),
    admins: vi.fn(async () => []),
    addAdmin: vi.fn(async () => 'grant'),
    removeAdmin: vi.fn(async () => undefined),
    localOrganizers: vi.fn(async () => ({ items: [] })),
    mine: vi.fn(async () => ({ items: [] })),
    adminList: vi.fn(async () => ({ items: [], nextCursor: null })),
    adminRead: vi.fn(async () => 'admin-read'),
    adminAdmins: vi.fn(async () => ({ items: [] })),
    require: vi.fn(async () => ({ id: NETWORK })),
    decide: vi.fn(async () => 'decided'),
  };
  const memberships = {
    forNetwork: vi.fn(async () => ({ items: [] })),
    invite: vi.fn(async () => 'invited'),
    remove: vi.fn(async () => undefined),
    invitationsFor: vi.fn(async () => ({ items: [] })),
    networkOf: vi.fn(async () => ({ membership: null })),
    accept: vi.fn(async () => 'accepted'),
    decline: vi.fn(async () => 'declined'),
    leave: vi.fn(async () => undefined),
  };
  return { networks, memberships };
}

describe('NetworksController', () => {
  it('delegates every route with the caller', async () => {
    const { networks, memberships } = services();
    const controller = new NetworksController(networks as never, memberships as never);

    expect(await controller.create(ME, { name: 'Hikers' })).toBe('created');
    expect(networks.create).toHaveBeenCalledWith({ name: 'Hikers' }, ME.id);
    expect(await controller.read({ user: ME } as never, { idOrSlug: 'hikers' })).toBe('read');
    expect(networks.read).toHaveBeenCalledWith('hikers', ME);
    expect(await controller.read({} as never, { idOrSlug: 'hikers' })).toBe('read');
    expect(networks.read).toHaveBeenLastCalledWith('hikers', null);
    expect(await controller.update(ME, { networkId: NETWORK }, { name: 'X' })).toBe('updated');
    await controller.close(ME, { networkId: NETWORK });
    expect(networks.close).toHaveBeenCalledWith(NETWORK, ME.id);

    await controller.groups({ networkId: NETWORK });
    expect(await controller.invite(ME, { networkId: NETWORK }, { groupId: GROUP })).toBe('invited');
    expect(memberships.invite).toHaveBeenCalledWith(NETWORK, GROUP, ME.id);
    await controller.remove(ME, { networkId: NETWORK, groupId: GROUP });
    expect(memberships.remove).toHaveBeenCalledWith(NETWORK, GROUP, ME.id);

    await controller.admins({ networkId: NETWORK });
    expect(await controller.addAdmin(ME, { networkId: NETWORK }, { userId: OTHER })).toBe('grant');
    await controller.removeAdmin(ME, { networkId: NETWORK, assignmentId: OTHER });
    expect(networks.removeAdmin).toHaveBeenCalledWith(NETWORK, OTHER, ME.id);
    await controller.organizers({ networkId: NETWORK });
    expect(networks.localOrganizers).toHaveBeenCalledWith(NETWORK);
  });

  it('turns a refusal into its status', async () => {
    const { networks, memberships } = services();
    networks.read.mockRejectedValueOnce(new NetworkRejectedError('not_found', 'No such network.'));
    const controller = new NetworksController(networks as never, memberships as never);
    await expect(controller.read({} as never, { idOrSlug: 'x' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('the group side, me and the admin console', () => {
  it('delegates the Primary Organizer’s answers and the leave', async () => {
    const { memberships } = services();
    const controller = new GroupNetworkController(memberships as never);
    await controller.invitations({ groupId: GROUP });
    expect(await controller.network({ groupId: GROUP })).toEqual({ membership: null });
    expect(memberships.networkOf).toHaveBeenCalledWith(GROUP);
    expect(await controller.accept(ME, { groupId: GROUP, invitationId: OTHER })).toBe('accepted');
    expect(memberships.accept).toHaveBeenCalledWith(GROUP, OTHER, ME.id);
    expect(await controller.decline(ME, { groupId: GROUP, invitationId: OTHER })).toBe('declined');
    await controller.leave(ME, { groupId: GROUP });
    expect(memberships.leave).toHaveBeenCalledWith(GROUP, ME.id);
  });

  it('answers the caller’s networks', async () => {
    const { networks } = services();
    await new MeNetworksController(networks as never).mine(ME);
    expect(networks.mine).toHaveBeenCalledWith(ME.id);
  });

  it('lists with the default page, reads and decides', async () => {
    const { networks } = services();
    const controller = new AdminNetworksController(networks as never, {} as never);
    await controller.list({});
    expect(networks.adminList).toHaveBeenCalledWith(undefined, undefined, 25);
    await controller.list({ status: 'pending', cursor: 'c', limit: 5 });
    expect(networks.adminList).toHaveBeenLastCalledWith('pending', 'c', 5);
    expect(await controller.read({ networkId: NETWORK })).toBe('admin-read');
    expect(await controller.decide(ME, { networkId: NETWORK }, { decision: 'approve' })).toBe(
      'decided',
    );
    expect(networks.decide).toHaveBeenCalledWith(NETWORK, 'approve', undefined, ME.id);
  });

  it('reads a network’s groups only once the network exists, and its admins (P100g)', async () => {
    const { networks, memberships } = services();
    const controller = new AdminNetworksController(networks as never, memberships as never);
    expect(await controller.groups({ networkId: NETWORK })).toEqual({ items: [] });
    expect(networks.require).toHaveBeenCalledWith(NETWORK);
    expect(memberships.forNetwork).toHaveBeenCalledWith(NETWORK);

    networks.require.mockRejectedValueOnce(
      new NetworkRejectedError('not_found', 'No such network.'),
    );
    memberships.forNetwork.mockClear();
    await expect(controller.groups({ networkId: NETWORK })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(memberships.forNetwork).not.toHaveBeenCalled();

    expect(await controller.admins({ networkId: NETWORK })).toEqual({ items: [] });
    expect(networks.adminAdmins).toHaveBeenCalledWith(NETWORK);
  });
});
