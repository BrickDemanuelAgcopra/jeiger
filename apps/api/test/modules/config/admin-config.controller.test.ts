/**
 * `AdminConfigController`'s response shaping.
 *
 * The routes themselves and their Swagger document are covered by
 * `admin-config.e2e.test.ts`; what that suite cannot reach without a seeded
 * role is the controller's own logic — merging the code-owned catalogue with
 * the database-owned rows. That merge is what the Central
 * Settings screen renders, and it has two properties worth pinning: a key with
 * no default must be *marked* as needing an administrator value rather than
 * shown with a blank one, and the rows for one key must not leak into another.
 */

import { CONFIG_KEYS, CONFIG_KEYS_WITHOUT_DEFAULT } from '@jeiger/contracts';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { AdminConfigController } from '../../../src/modules/config/admin-config.controller.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { ConfigRow } from '../../../src/modules/config/config-store.types.js';

/** The acting administrator. P13 puts a real principal on `request.user`. */
const ADMIN = {
  id: 'ad000000-0000-4000-8000-00000000000a',
  userType: 'consumer' as const,
  status: 'active' as const,
  emailVerified: true,
  phoneVerified: true,
  sessionId: '5e551000-0000-4000-8000-00000000000a',
  roles: ['super_admin'],
  impersonatedBy: null,
};

const ROWS: ConfigRow[] = [
  {
    key: 'rps.best_of',
    scope: 'region:US',
    value: 5,
    updatedBy: 'a2f1c9d4-0000-4000-8000-000000000001',
    updatedAt: '2026-09-07T00:00:00.000Z',
  },
  {
    key: 'rps.best_of',
    scope: 'global',
    value: 3,
    updatedBy: null,
    updatedAt: '2026-09-07T00:00:00.000Z',
  },
  {
    key: 'gift.expiry_days',
    scope: 'global',
    value: 90,
    updatedBy: null,
    updatedAt: '2026-09-07T00:00:00.000Z',
  },
];

function controllerWith(rows: ConfigRow[] = ROWS): {
  controller: AdminConfigController;
  writes: unknown[][];
} {
  const writes: unknown[][] = [];
  const store = {
    allRows: async () => rows,
    rowsFor: async (key: string) => rows.filter((row) => row.key === key),
    set: async (...args: unknown[]) => {
      writes.push(args);
      return { before: undefined };
    },
    remove: async (...args: unknown[]) => {
      writes.push(args);
      return args[1] === 'region:US';
    },
  } as unknown as ConfigStore;

  return { controller: new AdminConfigController(store), writes };
}

describe('GET /admin/config', () => {
  it('returns one entry per catalogued key, whether or not a row exists', async () => {
    const { controller } = controllerWith();
    const listed = await controller.list();

    // The catalogue is the source of which settings exist, so a key nobody has
    // ever overridden still has to appear — otherwise the screen only shows
    // settings someone already changed.
    expect(listed).toHaveLength(CONFIG_KEYS.length);
  });

  it('attaches each key’s own rows and no other key’s', async () => {
    const { controller } = controllerWith();
    const listed = await controller.list();

    const bestOf = listed.find((entry) => entry.key === 'rps.best_of');
    expect(bestOf?.rows.map((row) => row.scope)).toEqual(['region:US', 'global']);
    expect(listed.find((entry) => entry.key === 'gift.expiry_days')?.rows).toHaveLength(1);
    expect(listed.find((entry) => entry.key === 'event.charge_at')?.rows).toEqual([]);
  });

  it('carries the catalogue’s provenance through to the console', async () => {
    const { controller } = controllerWith();
    const bestOf = (await controller.list()).find((entry) => entry.key === 'rps.best_of');

    // Someone changing a product rule should be able to see where its default
    // came from without opening the repository.
    expect(bestOf?.source).toBe('PDD §21');
    expect(bestOf?.description).toBe('Games per match.');
    expect(bestOf?.default).toBe(3);
    expect(bestOf?.requiresAdministratorValue).toBe(false);
  });

  it('marks a key with no default as needing an administrator value', async () => {
    const { controller } = controllerWith();
    const listed = await controller.list();

    for (const key of CONFIG_KEYS_WITHOUT_DEFAULT) {
      const entry = listed.find((candidate) => candidate.key === key);
      expect(entry?.requiresAdministratorValue, key).toBe(true);
      // Absent, not `null`: "there is no default" and "the default is null"
      // are different statements, and `site.logo_url` genuinely defaults to null.
      expect(Object.hasOwn(entry ?? {}, 'default'), key).toBe(false);
    }

    const nullable = listed.find((entry) => entry.key === 'site.logo_url');
    expect(nullable?.requiresAdministratorValue).toBe(false);
    expect(Object.hasOwn(nullable ?? {}, 'default')).toBe(true);
    expect(nullable?.default).toBeNull();
  });
});

describe('GET /admin/config/:key', () => {
  it('returns the catalogue entry with every stored scope', async () => {
    const { controller } = controllerWith();
    const entry = await controller.findOne({ key: 'rps.best_of' });

    expect(entry.key).toBe('rps.best_of');
    expect(entry.rows).toHaveLength(2);
  });
});

describe('PUT /admin/config/:key', () => {
  it('writes the value at the given scope and returns the key’s new state', async () => {
    const { controller, writes } = controllerWith();
    const entry = await controller.set(
      ADMIN,
      { key: 'rps.best_of' },
      { scope: 'region:US', value: 5 },
    );

    // P13: the acting administrator's real id reaches `admin_audit`. It was
    // `null` until roles existed, because `AdminGuard` refused every request.
    expect(writes).toEqual([['rps.best_of', 'region:US', 5, ADMIN.id]]);
    expect(entry.key).toBe('rps.best_of');
  });
});

describe('DELETE /admin/config/:key', () => {
  it('removes the override', async () => {
    const { controller, writes } = controllerWith();
    await expect(
      controller.remove(ADMIN, { key: 'rps.best_of' }, { scope: 'region:US' }),
    ).resolves.toBeUndefined();
    expect(writes).toEqual([['rps.best_of', 'region:US', ADMIN.id]]);
  });

  it('answers 404 when there was no row, rather than a silent success', async () => {
    const { controller } = controllerWith();
    await expect(
      controller.remove(ADMIN, { key: 'rps.best_of' }, { scope: 'region:GB' }),
    ).rejects.toThrow(NotFoundException);
  });
});
