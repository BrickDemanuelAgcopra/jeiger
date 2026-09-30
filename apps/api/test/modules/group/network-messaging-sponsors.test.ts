/**
 * P100b's other two parts — the `network` broadcast subject (§27 "cross-group
 * messaging", §32 "network broadcast"; PRD §12 q690) and a network's sponsors
 * (§25 row 5, §27 row 2).
 *
 * The source is held to its half as `broadcast-sources.test.ts` holds the group's
 * and the event's: which subject states can be addressed, whose permission, and
 * that `members` alone is answered. "Each person once" is SQL, so the proof is
 * the integration suite's (`network-events.integration.test.ts`) against the
 * real tables; here the keyset plumbing over the store's distinct page.
 */

import { PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it, vi } from 'vitest';

import {
  PERMISSION_SCOPE_KEY,
  PERMISSIONS_KEY,
} from '../../../src/modules/config/rbac/roles.guard.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { GroupBroadcastAudience } from '../../../src/modules/group/broadcasts/group-broadcast-audience.js';
import { NetworkBroadcastAudience } from '../../../src/modules/group/networks/network-broadcast-audience.js';
import { NetworkSponsorsController } from '../../../src/modules/group/networks/network-sponsors.controller.js';
import type { NetworkStore } from '../../../src/modules/group/networks/network.store.js';
import type { SponsorRow } from '../../../src/modules/group/sponsors/sponsor.entity.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { BroadcastAudienceRegistry } from '../../../src/modules/notification/broadcasts/broadcast-audience.registry.js';

const NETWORK = 'dddddddd-6666-4000-8000-000000000001';
const ALICE = 'aaaaaaaa-6666-4000-8000-000000000001';
const SPONSOR = 'eeeeeeee-6666-4000-8000-000000000001';
const LOGO = 'cccccccc-6666-4000-8000-000000000001';

describe('NetworkBroadcastAudience', () => {
  function build(status: string, allowed = true) {
    const store = {
      findById: vi.fn(async () => ({ status, name: 'Harbour Clubs' })),
      audienceCount: vi.fn(async () => 4),
      audiencePage: vi.fn(async (_id: string, _after: string | null, limit: number) =>
        ['a', 'b', 'c'].slice(0, limit),
      ),
      audienceAmong: vi.fn(async () => [
        { userId: ALICE, groupCount: 2, joinedAt: new Date('2026-02-03T00:00:00.000Z') },
      ]),
    };
    const rbac = { can: vi.fn(async () => allowed) };
    const registry = new BroadcastAudienceRegistry();
    return {
      source: new NetworkBroadcastAudience(
        registry,
        store as unknown as NetworkStore,
        rbac as never,
      ),
      store,
      rbac,
      registry,
    };
  }

  it('registers beside the group, one source per subject', () => {
    const { source, registry } = build('approved');
    new GroupBroadcastAudience(registry, {} as never, {} as never).onModuleInit();
    source.onModuleInit();
    expect(registry.registeredTypes()).toEqual(['group', 'network']);
    expect(registry.sourceFor('network')).toBe(source);
  });

  it('addresses an approved network only, and nothing that is not a uuid', async () => {
    expect(await build('approved').source.describe(NETWORK)).toEqual({ name: 'Harbour Clubs' });
    for (const status of ['pending', 'rejected', 'suspended', 'closed']) {
      // oxlint-disable-next-line no-await-in-loop -- one status at a time
      expect(await build(status).source.describe(NETWORK)).toBeNull();
    }
    const { source, store } = build('approved');
    expect(await source.describe('not-a-network')).toBeNull();
    expect(store.findById).not.toHaveBeenCalled();
  });

  it('asks permission.group.broadcast at the network — the Network Admin’s verb there', async () => {
    const { source, rbac } = build('approved', false);
    expect(await source.mayBroadcast(ALICE, NETWORK)).toBe(false);
    expect(rbac.can).toHaveBeenCalledWith(ALICE, 'permission.group.broadcast', NETWORK);
  });

  it('answers members from the distinct audience reads, and nothing else', async () => {
    const { source, store } = build('approved');
    expect(await source.count(NETWORK, 'members')).toBe(4);
    expect(await source.page(NETWORK, 'members', null, 3)).toEqual({
      userIds: ['a', 'b', 'c'],
      nextCursor: 'c',
    });
    expect(await source.page(NETWORK, 'members', 'c', 5)).toEqual({
      userIds: ['a', 'b', 'c'],
      nextCursor: null,
    });
    expect(store.audiencePage).toHaveBeenLastCalledWith(NETWORK, 'c', 5);
    await expect(source.count(NETWORK, 'attendees')).rejects.toThrow('no "attendees" audience');
  });

  it('checks a custom segment against the same people, and exports groups and first join', async () => {
    const { source } = build('approved');
    expect(await source.among(NETWORK, [ALICE, 'x'])).toEqual(new Set([ALICE]));
    expect(source.exportColumns).toEqual(['group_count', 'joined_at']);
    expect((await source.exportCells(NETWORK, [ALICE])).get(ALICE)).toEqual([
      2,
      '2026-02-03T00:00:00.000Z',
    ]);
  });
});

/* -------------------------------------------------------------- sponsors */

function sponsorRow(): SponsorRow {
  return {
    id: SPONSOR,
    scope: 'network',
    scopeId: NETWORK,
    name: 'Trail Co',
    logoMediaId: LOGO,
    url: null,
    description: null,
    position: 0,
    status: 'pending',
    decisionNote: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
  } as SponsorRow;
}

/** The `@Controller`-relative metadata a handler declares. */
function metadata(key: string, handler: string): unknown {
  const prototype = NetworkSponsorsController.prototype as unknown as Record<string, object>;
  return Reflect.getMetadata(key, prototype[handler] as object);
}

describe('NetworkSponsorsController', () => {
  it('writes every sponsor at the `network` scope of the path’s network', async () => {
    const sponsors = {
      listForOwner: vi.fn(async () => [sponsorRow()]),
      create: vi.fn(async () => sponsorRow()),
      reorder: vi.fn(async () => undefined),
      assertBelongsTo: vi.fn(async () => undefined),
      update: vi.fn(async () => sponsorRow()),
      decide: vi.fn(async () => sponsorRow()),
    };
    const controller = new NetworkSponsorsController(sponsors as never);
    const admin = { id: ALICE } as Principal;

    expect((await controller.list(NETWORK)).items[0]).toMatchObject({ scope: 'network' });
    await controller.add(NETWORK, admin, { name: 'Trail Co', logoMediaId: LOGO } as never);
    await controller.reorder(NETWORK, { ids: [SPONSOR] } as never);
    await controller.update(NETWORK, SPONSOR, { name: 'T', logoMediaId: LOGO } as never);
    await controller.remove(NETWORK, SPONSOR, admin);

    expect(sponsors.listForOwner).toHaveBeenCalledWith('network', NETWORK);
    expect(sponsors.create).toHaveBeenCalledWith(
      'network',
      NETWORK,
      { name: 'Trail Co', logoMediaId: LOGO, url: null, description: null },
      ALICE,
    );
    expect(sponsors.reorder).toHaveBeenCalledWith('network', NETWORK, [SPONSOR]);
    // A child route checks the child belongs to the path's network (P82's rule).
    expect(sponsors.assertBelongsTo.mock.calls).toEqual([
      [SPONSOR, 'network', NETWORK],
      [SPONSOR, 'network', NETWORK],
    ]);
    expect(sponsors.decide).toHaveBeenCalledWith(SPONSOR, 'removed', null, ALICE);
  });

  it('declares `order` before `:sponsorId` (the P54 rule)', () => {
    const handlers = Object.getOwnPropertyNames(NetworkSponsorsController.prototype);
    expect(handlers.indexOf('reorder')).toBeLessThan(handlers.indexOf('update'));
    expect(metadata(PATH_METADATA, 'reorder')).toBe('order');
    expect(metadata(PATH_METADATA, 'update')).toBe(':sponsorId');
  });

  it('asks the Network Admin’s verb on every route, and the plan on adding and editing only', () => {
    for (const handler of ['list', 'add', 'reorder', 'update', 'remove']) {
      expect(metadata(PERMISSIONS_KEY, handler), handler).toEqual(['permission.network.manage']);
      expect(metadata(PERMISSION_SCOPE_KEY, handler), handler).toBe('networkId');
    }
    expect(metadata(REQUIRES_KEY, 'add')).toBe('sponsors');
    expect(metadata(REQUIRES_KEY, 'update')).toBe('sponsors');
    for (const handler of ['list', 'reorder', 'remove']) {
      expect(metadata(REQUIRES_KEY, handler), handler).toBeUndefined();
    }
  });
});
