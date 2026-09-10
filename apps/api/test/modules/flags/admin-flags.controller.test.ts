/**
 * `AdminFlagsController`'s response shaping.
 *
 * The routes and their Swagger document are covered by
 * `admin-flags.e2e.test.ts`; what cannot be reached through HTTP until P13
 * grants a role is the controller's own logic — merging the code-owned
 * catalogue with the database-owned rows. Two properties of that merge matter
 * to the flag manager: a catalogued flag with no row must still *appear*, at its
 * default and marked as unstored, and the response must carry the catalogue's
 * description, source and `gates` so an administrator can see what switching it
 * off would take away.
 */

import { FLAG_KEYS } from '@jeiger/contracts';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { AdminFlagsController } from '../../../src/modules/flags/admin-flags.controller.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';
import type { FlagRow } from '../../../src/modules/flags/flags.types.js';

const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';

/** The acting administrator, as P13's `JwtAuthGuard` puts it on the request. */
const PRINCIPAL = {
  id: ADMIN,
  userType: 'consumer' as const,
  status: 'active' as const,
  emailVerified: true,
  phoneVerified: true,
  sessionId: '5e551000-0000-4000-8000-00000000000f',
  roles: ['super_admin'],
  impersonatedBy: null,
};

const STORED: FlagRow = {
  key: 'masonry_home_v2',
  state: 'rollout',
  rolloutPct: 10,
  targeting: { countries: ['US'] },
  updatedBy: ADMIN,
  updatedAt: '2026-09-07T00:00:00.000Z',
};

function controllerWith(rows: FlagRow[] = [STORED]): {
  controller: AdminFlagsController;
  writes: unknown[][];
} {
  const writes: unknown[][] = [];
  const service = {
    allRows: async () => new Map(rows.map((row) => [row.key, row])),
    rowFor: async (key: string) => rows.find((row) => row.key === key),
    set: async (...args: unknown[]) => {
      writes.push(['set', ...args]);
      return {};
    },
    remove: async (...args: unknown[]) => {
      writes.push(['remove', ...args]);
      return args[0] === 'masonry_home_v2';
    },
  } as unknown as FlagsService;

  return { controller: new AdminFlagsController(service), writes };
}

describe('list', () => {
  it('returns every catalogued flag, not only the stored ones', async () => {
    // Catalogue-driven: a flag added by a deploy but not yet seeded has to be
    // visible in the manager, or nobody can turn it on.
    const { controller } = controllerWith();
    const listed = await controller.list();

    expect(listed).toHaveLength(FLAG_KEYS.length);
    expect(listed.map((flag) => flag.key).toSorted()).toEqual(
      FLAG_KEYS.map((definition) => definition.key).toSorted(),
    );
  });

  it('shows an unstored flag at its shipped default', async () => {
    const { controller } = controllerWith();
    const flag = (await controller.list()).find((entry) => entry.key === 'date_events');

    expect(flag).toMatchObject({
      state: 'disabled',
      rolloutPct: 0,
      targeting: {},
      stored: false,
      updatedBy: null,
      updatedAt: null,
    });
  });

  it('carries the catalogue entry alongside the row', async () => {
    const { controller } = controllerWith();
    const flag = (await controller.list()).find((entry) => entry.key === 'date_events');

    expect(flag?.description).not.toBe('');
    expect(flag?.source).toContain('PDD §19');
    // What switching it off takes away, so the consequence is on screen.
    expect(flag?.gates).toEqual(['event.create.date']);
  });

  it('renders a stored flag from its row', async () => {
    const { controller } = controllerWith();
    const flag = (await controller.list()).find((entry) => entry.key === 'masonry_home_v2');

    expect(flag).toMatchObject({
      state: 'rollout',
      rolloutPct: 10,
      targeting: { countries: ['US'] },
      stored: true,
      updatedBy: ADMIN,
    });
  });
});

describe('findOne', () => {
  it('returns one flag', async () => {
    const { controller } = controllerWith();
    expect(await controller.findOne({ key: 'masonry_home_v2' })).toMatchObject({
      key: 'masonry_home_v2',
      stored: true,
    });
  });

  it('404s on a key the catalogue does not know', async () => {
    // Unreachable while the DTO validator guards the parameter; kept so the
    // 404 exists if the catalogue and the validator ever disagree.
    const { controller } = controllerWith();
    await expect(
      controller.findOne({ key: 'ai_photo_feedback.US' as never }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('set', () => {
  it('defaults an omitted rollout and targeting rather than requiring them', async () => {
    // "Turn this off" must not be a two-field request whose second field is
    // ignored.
    const { controller, writes } = controllerWith();
    await controller.set(PRINCIPAL, { key: 'date_events' }, { state: 'enabled' });

    // P13: the acting administrator's real id reaches `admin_audit`.
    expect(writes).toEqual([
      ['set', 'date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, PRINCIPAL.id],
    ]);
  });

  it('passes the rule through untouched', async () => {
    const { controller, writes } = controllerWith();
    await controller.set(
      PRINCIPAL,
      { key: 'masonry_home_v2' },
      { state: 'rollout', rolloutPct: 25, targeting: { countries: ['US'] } },
    );

    expect(writes[0]?.[2]).toEqual({
      state: 'rollout',
      rolloutPct: 25,
      targeting: { countries: ['US'] },
    });
  });

  it('answers with the flag as it now stands', async () => {
    const { controller } = controllerWith();
    const response = await controller.set(
      PRINCIPAL,
      { key: 'masonry_home_v2' },
      { state: 'enabled' },
    );

    expect(response.key).toBe('masonry_home_v2');
  });
});

describe('remove', () => {
  it('removes a stored row', async () => {
    const { controller, writes } = controllerWith();
    await expect(controller.remove(PRINCIPAL, { key: 'masonry_home_v2' })).resolves.toBeUndefined();
    expect(writes).toEqual([['remove', 'masonry_home_v2', PRINCIPAL.id]]);
  });

  it('404s when there was nothing to remove', async () => {
    // A silent success would tell an administrator they had reverted a flag
    // that was never overridden in the first place.
    const { controller } = controllerWith();
    await expect(controller.remove(PRINCIPAL, { key: 'date_events' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
